const express = require('express');
const { getDatabase } = require('../db');
const { createScheduleQueries, createScheduledRunQueries, createRunQueries, createProjectQueries, createProfileQueries } = require('../db/queries');
const { logger } = require('../logger');
const { broadcast } = require('../core/websocket');
const { v4: uuidv4 } = require('uuid');

function isValidTimeOfDay(str) {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(str);
}

function isValidDays(days) {
  if (!Array.isArray(days) || days.length === 0) return false;
  if (days.length > 7) return false;
  const set = new Set(days);
  if (set.size !== days.length) return false;
  for (const d of days) {
    if (!Number.isInteger(d) || d < 0 || d > 6) return false;
  }
  return true;
}

function toScheduledRunContract(run) {
  if (!run) return null;
  return {
    id: run.id,
    schedule_id: run.schedule_id,
    planned_start_at: run.planned_start_at,
    status: run.status,
    actual_run_id: run.actual_run_id,
    attempt_count: run.attempt_count,
    last_error: run.last_error,
    last_error_at: run.last_error_at,
    next_retry_at: run.next_retry_at,
  };
}
function broadcastSchedule(schedule) {
  try { broadcast({ type: 'schedule_update', schedule }); } catch (_e) { /* ignore */ }
}
function broadcastScheduledRun(run) {
  const c = toScheduledRunContract(run);
  if (!c) return;
  try { broadcast({ type: 'scheduled_run_update', scheduled_run: c }); } catch (_e) { /* ignore */ }
}

// Создаёт следующий будущий слот расписания, если его нет и расписание активно.
function ensureNextFutureSlot(db, scheduleId) {
  const srq = createScheduledRunQueries(db);
  const sq = createScheduleQueries(db);
  if (srq.hasFutureSlot(scheduleId)) return;
  const schedule = sq.getByIdRaw(scheduleId);
  if (!schedule || !schedule.is_active) return;
  const { computeNextSlot } = require('../scheduler');
  const enriched = sq.getById(scheduleId);
  const next = computeNextSlot(new Date(), enriched.time_of_day, enriched.days_of_week);
  if (!next) return;
  const created = srq.createFutureSlot(scheduleId, next.toISOString());
  if (created) broadcastScheduledRun(created);
}

// Общая логика выполнения missed-слота: используется и HTTP-эндпоинтом
// execute, и inline-кнопкой Telegram (единый источник истины, без Self-HTTP).
// Возвращает { ok, runId, scheduledRun } либо { error, status, code?, scheduledRun? }.
function executeMissedRun(db, scheduleId, scheduledRunId) {
  const srq = createScheduledRunQueries(db);
  const sq = createScheduleQueries(db);
  const scheduled = srq.getById(scheduledRunId);
  if (!scheduled || scheduled.schedule_id !== scheduleId) {
    return { error: 'Scheduled run not found', status: 404 };
  }
  if (scheduled.status !== 'missed') {
    return { error: 'Only missed runs can be executed', status: 409, code: 'INVALID_STATUS', scheduledRun: scheduled };
  }

  const schedule = sq.getByIdRaw(scheduleId);
  if (!schedule) return { error: 'Schedule not found', status: 404 };

  // Claim missed -> processing (without retry count change)
  const claimed = srq.executeMissedToProcessing(scheduledRunId);
  if (!claimed) {
    return { error: 'Cannot execute', status: 409, code: 'INVALID_STATUS', scheduledRun: srq.getById(scheduledRunId) };
  }
  broadcastScheduledRun(claimed);

  try {
    const result = srq.createRunFromTemplateAtomically(scheduledRunId, schedule.template_run_id);
    broadcastScheduledRun(result.scheduledRun);
    // launch after commit
    const { launchRun } = require('../executor/launcher');
    launchRun(result.runId, { db }).catch(err => logger.error({ err: err.message, runId: result.runId }, 'Failed to launch missed run'));
    ensureNextFutureSlot(db, scheduleId);
    return { ok: true, scheduledRun: result.scheduledRun, runId: result.runId };
  } catch (err) {
    const msg = err.message || String(err);
    const updated = srq.revertToMissed(scheduledRunId, msg);
    broadcastScheduledRun(updated);
    if (msg.includes('template has no valid tasks') || msg.includes('not found')) {
      return { error: msg, status: 409, code: 'INVALID_TEMPLATE', scheduledRun: updated };
    }
    return { error: msg, status: 500, scheduledRun: updated };
  }
}

// Общая логика отклонения missed-слота (HTTP-эндпоинт dismiss и кнопка Telegram).
// Возвращает { ok, scheduledRun } либо { error, status, code?, scheduledRun? }.
function dismissMissedRun(db, scheduleId, scheduledRunId) {
  const srq = createScheduledRunQueries(db);
  const scheduled = srq.getById(scheduledRunId);
  if (!scheduled || scheduled.schedule_id !== scheduleId) {
    return { error: 'Scheduled run not found', status: 404 };
  }
  if (scheduled.status !== 'missed') {
    return { error: 'Only missed runs can be dismissed', status: 409, code: 'INVALID_STATUS', scheduledRun: scheduled };
  }
  const dismissed = srq.dismiss(scheduledRunId);
  if (!dismissed) {
    return { error: 'Cannot dismiss', status: 409, scheduledRun: srq.getById(scheduledRunId) };
  }
  broadcastScheduledRun(dismissed);
  return { ok: true, scheduledRun: dismissed };
}

// Общая логика ручного запуска расписания: HTTP-эндпоинт trigger-now и
// inline-кнопка Telegram «Запустить» (единый источник истины, без self-HTTP).
// Возвращает { ok, runId, scheduleId } либо { error, status, code? }.
function triggerScheduleNow(db, scheduleId) {
  const sq = createScheduleQueries(db);
  const runQ = createRunQueries(db);
  const schedule = sq.getByIdRaw(scheduleId);
  if (!schedule) return { error: 'Schedule not found', status: 404 };
  if (!schedule.is_active) return { error: 'Schedule is inactive', status: 409, code: 'SCHEDULE_INACTIVE' };
  if (!runQ.getById(schedule.template_run_id)) return { error: 'Template run not found', status: 404 };
  try {
    const { runId } = runQ.createRunFromTemplate(schedule.template_run_id);
    // launch after commit
    const { launchRun } = require('../executor/launcher');
    launchRun(runId, { db }).catch(err => logger.error({ err: err.message }, 'Failed to launch triggered run'));
    logger.info({ scheduleId: schedule.id, runId }, 'Schedule triggered manually');
    return { ok: true, runId, scheduleId: schedule.id };
  } catch (e) {
    logger.error({ err: e.message }, 'Failed to trigger schedule');
    if (e.message.includes('template has no valid tasks')) {
      return { error: 'Template has no valid tasks', status: 409, code: 'INVALID_TEMPLATE' };
    }
    return { error: 'Internal server error', status: 500 };
  }
}

function sendScheduledRunError(res, result) {
  const body = { error: result.error };
  if (result.code) body.code = result.code;
  if (result.scheduledRun) body.scheduled_run = result.scheduledRun;
  return res.status(result.status).json(body);
}

function validateScheduleCreate(body) {
  const { name, time_of_day, days_of_week, is_active, parallel_limit, pairs, template_run_id } = body;
  if (!name || typeof name !== 'string' || name.trim().length === 0) return 'name is required';
  if (!time_of_day || !isValidTimeOfDay(time_of_day)) return 'time_of_day must be HH:MM 00:00-23:59';
  if (!isValidDays(days_of_week)) return 'days_of_week must be non-empty unique array 0..6';
  if (parallel_limit !== undefined && (!Number.isInteger(parallel_limit) || parallel_limit < 1 || parallel_limit > 20)) return 'parallel_limit must be 1..20';
  const hasPairs = Array.isArray(pairs) && pairs.length > 0;
  const hasTemplate = typeof template_run_id === 'string' && template_run_id.length > 0;
  if ((hasPairs && hasTemplate) || (!hasPairs && !hasTemplate)) return 'exactly one of pairs or template_run_id must be provided';
  if (hasPairs) {
    const pairsErr = getPairsStructureError(pairs);
    if (pairsErr) return pairsErr;
  }
  return null;
}

function getPairsStructureError(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) return 'pairs must be non-empty array';
  const seen = new Set();
  for (const p of pairs) {
    if (!p || !p.project_name || !p.profile_id) return 'pairs must contain project_name and profile_id';
    const key = `${p.project_name}::${p.profile_id}`;
    if (seen.has(key)) return 'pairs must be unique';
    seen.add(key);
  }
  return null;
}

function validatePairsRefs(projQ, profQ, pairs) {
  const validated = [];
  for (const p of pairs) {
    const proj = projQ.getByName(p.project_name);
    if (!proj || !proj.is_active) return { error: `project not found or inactive: ${p.project_name}` };
    const prof = profQ.getById(p.profile_id);
    if (!prof) return { error: `profile not found: ${p.profile_id}` };
    validated.push({ project_name: p.project_name, profile_id: p.profile_id });
  }
  return { validated };
}

function createRouter() {
  const router = express.Router();

  // GET /api/schedules/missed must be before /:id
  router.get('/missed', (req, res) => {
    const db = getDatabase();
    const srq = createScheduledRunQueries(db);
    const items = srq.getMissed();
    res.json({ items });
  });

  router.get('/', (req, res) => {
    const db = getDatabase();
    const sq = createScheduleQueries(db);
    const items = sq.getAll();
    res.json({ items });
  });

  router.post('/', (req, res) => {
    const db = getDatabase();
    const err = validateScheduleCreate(req.body);
    if (err) return res.status(400).json({ error: err });

    const { name, time_of_day, days_of_week, is_active = true, parallel_limit, pairs, template_run_id } = req.body;

    const sq = createScheduleQueries(db);
    const srq = createScheduledRunQueries(db);
    const runQ = createRunQueries(db);
    const projQ = createProjectQueries(db);
    const profQ = createProfileQueries(db);

    // Validate pairs existence if provided (same rules as PUT)
    let validatedPairs = null;
    if (pairs) {
      const refs = validatePairsRefs(projQ, profQ, pairs);
      if (refs.error) return res.status(400).json({ error: refs.error });
      validatedPairs = refs.validated;
    } else if (template_run_id) {
      const tmpl = runQ.getById(template_run_id);
      if (!tmpl) return res.status(400).json({ error: 'template_run not found' });
      if (tmpl.status !== 'template') return res.status(400).json({ error: 'template_run_id must be template run' });
    }

    try {
      let schedule;
      if (validatedPairs) {
        const result = sq.createWithTemplate({
          name: name.trim(),
          time_of_day,
          days_of_week,
          is_active: !!is_active,
          // дефолт default_schedule_parallel_limit применяется в createWithTemplate
          parallel_limit: parallel_limit,
        }, validatedPairs);
        schedule = sq.getById(result.schedule.id);
      } else {
        // create from existing template
        const id = uuidv4();
        const raw = sq.create({ id, name: name.trim(), template_run_id, time_of_day, days_of_week, is_active: !!is_active });
        if (parallel_limit !== undefined) {
          runQ.updateParallelLimit(template_run_id, parallel_limit);
        }
        schedule = sq.getById(id);
      }

      // Create future slot
      const { computeNextSlot } = require('../scheduler');
      const next = computeNextSlot(new Date(), schedule.time_of_day, schedule.days_of_week);
      if (next && schedule.is_active) {
        const iso = next.toISOString();
        const created = srq.createFutureSlot(schedule.id, iso);
        if (created) broadcastScheduledRun(created);
      }

      const enriched = sq.getById(schedule.id);
      broadcastSchedule(enriched);
      logger.info({ scheduleId: schedule.id }, 'Schedule created');
      res.status(201).json(enriched);
    } catch (e) {
      logger.error({ err: e.message }, 'Failed to create schedule');
      if (e.message.includes('UNIQUE')) return res.status(409).json({ error: 'Schedule conflict' });
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.put('/:id', (req, res) => {
    const db = getDatabase();
    const sq = createScheduleQueries(db);
    const srq = createScheduledRunQueries(db);
    const existing = sq.getByIdRaw(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Schedule not found' });

    // Replacement mode: body contains pairs — replace template-run tasks only.
    // Does not change name/time/days/active/limit and does not touch future slots.
    if (req.body.pairs !== undefined) {
      const structErr = getPairsStructureError(req.body.pairs);
      if (structErr) return res.status(400).json({ error: structErr });
      const projQ = createProjectQueries(db);
      const profQ = createProfileQueries(db);
      const refs = validatePairsRefs(projQ, profQ, req.body.pairs);
      if (refs.error) return res.status(400).json({ error: refs.error });
      if (srq.hasProcessing(req.params.id)) {
        return res.status(409).json({ error: 'Schedule has processing run', code: 'PROCESSING' });
      }
      try {
        const updated = sq.replaceTemplateTasks(req.params.id, refs.validated);
        broadcastSchedule(updated);
        logger.info({ scheduleId: req.params.id }, 'Schedule tasks replaced');
        return res.json(updated);
      } catch (e) {
        logger.error({ err: e.message }, 'Failed to replace schedule tasks');
        return res.status(500).json({ error: 'Internal server error' });
      }
    }

    const { name, time_of_day, days_of_week, is_active, parallel_limit } = req.body;
    if (time_of_day !== undefined && !isValidTimeOfDay(time_of_day)) return res.status(400).json({ error: 'time_of_day must be HH:MM' });
    if (days_of_week !== undefined && !isValidDays(days_of_week)) return res.status(400).json({ error: 'days_of_week invalid' });
    if (parallel_limit !== undefined && (!Number.isInteger(parallel_limit) || parallel_limit < 1 || parallel_limit > 20)) return res.status(400).json({ error: 'parallel_limit must be 1..20' });
    if (name !== undefined && (typeof name !== 'string' || name.trim().length === 0)) return res.status(400).json({ error: 'name invalid' });

    const needsReschedule = (time_of_day !== undefined && time_of_day !== existing.time_of_day) || (days_of_week !== undefined && JSON.stringify(days_of_week) !== existing.days_of_week);
    const newActive = is_active !== undefined ? !!is_active : !!existing.is_active;

    try {
      const tx = db.transaction(() => {
        sq.update(req.params.id, { name, time_of_day, days_of_week, is_active, parallel_limit });
        if (needsReschedule && newActive) {
          srq.deleteFutureSlots(req.params.id);
        } else if (!newActive) {
          srq.deleteFutureSlots(req.params.id);
        }
      });
      tx();

      // Recreate future slot if active
      if (newActive) {
        const schedule = sq.getById(req.params.id);
        const { computeNextSlot } = require('../scheduler');
        const futureExists = srq.hasFutureSlot(req.params.id);
        if (!futureExists) {
          const next = computeNextSlot(new Date(), schedule.time_of_day, schedule.days_of_week);
          if (next) {
            const iso = next.toISOString();
            const created = srq.createFutureSlot(schedule.id, iso);
            if (created) broadcastScheduledRun(created);
          }
        }
      }

      const updated = sq.getById(req.params.id);
      broadcastSchedule(updated);
      // Broadcast removal of future slot if deactivated
      if (!newActive) {
        // we already deleted, but need to inform GUI to remove? broadcast schedule update is enough
      }
      res.json(updated);
    } catch (e) {
      logger.error({ err: e.message }, 'Failed to update schedule');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.delete('/:id', (req, res) => {
    const db = getDatabase();
    const sq = createScheduleQueries(db);
    const srq = createScheduledRunQueries(db);
    const existing = sq.getByIdRaw(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Schedule not found' });
    if (srq.hasProcessing(req.params.id)) return res.status(409).json({ error: 'Schedule has processing run', code: 'PROCESSING' });

    try {
      const deleted = sq.delete(req.params.id);
      broadcast({ type: 'schedule_update', schedule: { id: req.params.id, _deleted: true } });
      logger.info({ scheduleId: req.params.id }, 'Schedule deleted');
      res.json({ status: 'deleted' });
    } catch (e) {
      logger.error({ err: e.message }, 'Failed to delete schedule');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/:id/trigger-now', (req, res) => {
    const db = getDatabase();
    const result = triggerScheduleNow(db, req.params.id);
    if (!result.ok) {
      const body = { error: result.error };
      if (result.code) body.code = result.code;
      return res.status(result.status).json(body);
    }
    res.status(201).json({ run_id: result.runId, schedule_id: result.scheduleId });
  });

  router.post('/:schedule_id/runs/:scheduled_run_id/execute', (req, res) => {
    const db = getDatabase();
    const result = executeMissedRun(db, req.params.schedule_id, req.params.scheduled_run_id);
    if (!result.ok) return sendScheduledRunError(res, result);
    res.json({ scheduled_run: result.scheduledRun, run_id: result.runId });
  });

  router.post('/:schedule_id/runs/:scheduled_run_id/dismiss', (req, res) => {
    const db = getDatabase();
    const result = dismissMissedRun(db, req.params.schedule_id, req.params.scheduled_run_id);
    if (!result.ok) return sendScheduledRunError(res, result);
    res.json({ scheduled_run: result.scheduledRun });
  });

  return router;
}

module.exports = { createSchedulesRouter: createRouter, getPairsStructureError, validatePairsRefs, validateScheduleCreate, isValidTimeOfDay, isValidDays, executeMissedRun, dismissMissedRun, triggerScheduleNow };
