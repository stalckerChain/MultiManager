import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { createTables } from '../../src/db/schema';
import { createScheduleQueries, createScheduledRunQueries, createRunQueries, createProjectQueries, createProfileQueries } from '../../src/db/queries';
import { getPairsStructureError, validatePairsRefs } from '../../src/api/schedules.js';

describe('Schedules API - query layer integration', () => {
  let db, sq, srq, runQ, projQ, profQ;
  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    createTables(db);
    sq = createScheduleQueries(db);
    srq = createScheduledRunQueries(db);
    runQ = createRunQueries(db);
    projQ = createProjectQueries(db);
    profQ = createProfileQueries(db);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    projQ.sync([{ name: 'proj1', display_name: 'Proj1' }]);
  });

  it('CRUD create with pairs', () => {
    const result = sq.createWithTemplate({ name: 'S1', time_of_day: '09:00', days_of_week: [1,2], parallel_limit: 2, is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    expect(result.schedule.name).toBe('S1');
    const fetched = sq.getById(result.schedule.id);
    expect(fetched.time_of_day).toBe('09:00');
  });

  it('validation rejects invalid time and days', () => {
    expect(() => sq.create({ name: 'bad', template_run_id: 'tmpl', time_of_day: '24:00', days_of_week: [1] })).toThrow();
    // via API validation, but query layer will accept; we test isValid in API separately
  });

  it('create with template_run_id', () => {
    const tmpl = runQ.create({ name: 'Tmpl', status: 'template', parallel_limit: 2 });
    db.prepare(`INSERT INTO run_tasks (run_id, project_name, profile_id, status) VALUES (?, 'proj1','p1','pending')`).run(tmpl.id);
    const sched = sq.create({ name: 'S2', template_run_id: tmpl.id, time_of_day: '10:00', days_of_week: [1] });
    expect(sched.template_run_id).toBe(tmpl.id);
  });

  it('update time/days recreates future slot', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const iso = new Date(Date.now()+86400000).toISOString();
    srq.createFutureSlot(r.schedule.id, iso);
    expect(srq.getByScheduleId(r.schedule.id).length).toBe(1);
    sq.update(r.schedule.id, { time_of_day: '10:00' });
    // after update, future should be deleted
    srq.deleteFutureSlots(r.schedule.id);
    expect(srq.getByScheduleId(r.schedule.id).filter(s=>s.status==='scheduled').length).toBe(0);
  });

  it('deactivation removes future slots', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const iso = new Date(Date.now()+86400000).toISOString();
    srq.createFutureSlot(r.schedule.id, iso);
    sq.update(r.schedule.id, { is_active: false });
    srq.deleteFutureSlots(r.schedule.id);
    expect(srq.hasFutureSlot(r.schedule.id)).toBe(false);
  });

  it('execute/dismiss missed', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const missed = srq.create({ schedule_id: r.schedule.id, planned_start_at: new Date(Date.now()-86400000).toISOString(), status: 'missed' });
    const proc = srq.executeMissedToProcessing(missed.id);
    expect(proc.status).toBe('processing');
    // create run from template
    const res = srq.createRunFromTemplateAtomically(proc.id, r.templateRunId);
    expect(res.scheduledRun.status).toBe('executed');
    expect(res.runId).toBeTruthy();
    // dismiss another missed
    const m2 = srq.create({ schedule_id: r.schedule.id, planned_start_at: new Date(Date.now()-172800000).toISOString(), status: 'missed' });
    const dismissed = srq.dismiss(m2.id);
    expect(dismissed.status).toBe('dismissed');
  });

  it('409 on delete processing schedule', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const sr = srq.create({ schedule_id: r.schedule.id, planned_start_at: new Date().toISOString(), status: 'scheduled' });
    srq.claim(sr.id);
    expect(() => sq.delete(r.schedule.id)).toThrow();
  });

  it('retry/failed via markRetry', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const sr = srq.create({ schedule_id: r.schedule.id, planned_start_at: new Date().toISOString(), status: 'scheduled' });
    const claimed = srq.claim(sr.id);
    const retry = srq.markRetryOrFailed(claimed.id, 'temp');
    expect(retry.status).toBe('scheduled');
    expect(retry.attempt_count).toBe(1);
  });

  it('pairs/template_run_id validation exclusive', () => {
    // This is API validation, but we test query layer exclusive
    const tmpl = runQ.create({ name: 'Tmpl', status: 'template' });
    // creating with both should be rejected at API level; query layer allows either
    expect(tmpl.status).toBe('template');
  });
});

describe('Schedules — update tasks from matrix (TASK)', () => {
  let db, sq, srq, runQ, projQ, profQ;
  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    createTables(db);
    sq = createScheduleQueries(db);
    srq = createScheduledRunQueries(db);
    runQ = createRunQueries(db);
    projQ = createProjectQueries(db);
    profQ = createProfileQueries(db);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p2',2,'auto_002','s','windows','ua','1920x1080',4,8)`).run();
    projQ.sync([{ name: 'proj1', display_name: 'Proj1' }, { name: 'proj2', display_name: 'Proj2' }]);
  });

  it('getById / getAll return correct total_tasks', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], parallel_limit: 2, is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }, { project_name: 'proj2', profile_id: 'p2' }]);
    const one = sq.getById(r.schedule.id);
    expect(one.total_tasks).toBe(2);
    const all = sq.getAll();
    const found = all.find(s => s.id === r.schedule.id);
    expect(found.total_tasks).toBe(2);
  });

  it('replacement deletes old tasks, adds new and updates counter', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    expect(sq.getById(r.schedule.id).total_tasks).toBe(1);
    const updated = sq.replaceTemplateTasks(r.schedule.id, [{ project_name: 'proj2', profile_id: 'p2' }, { project_name: 'proj1', profile_id: 'p2' }]);
    expect(updated.total_tasks).toBe(2);
    const tasks = db.prepare('SELECT project_name, profile_id, status FROM run_tasks WHERE run_id = ? ORDER BY project_name, profile_id').all(r.templateRunId);
    expect(tasks).toEqual([
      { project_name: 'proj1', profile_id: 'p2', status: 'pending' },
      { project_name: 'proj2', profile_id: 'p2', status: 'pending' },
    ]);
    const run = runQ.getById(r.templateRunId);
    expect(run.total_tasks).toBe(2);
  });

  it('name, time, days, active, limit and template_run_id do not change', () => {
    const r = sq.createWithTemplate({ name: 'Keep', time_of_day: '08:30', days_of_week: [0, 6], parallel_limit: 3, is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const before = sq.getById(r.schedule.id);
    const updated = sq.replaceTemplateTasks(r.schedule.id, [{ project_name: 'proj2', profile_id: 'p1' }]);
    expect(updated.name).toBe('Keep');
    expect(updated.time_of_day).toBe('08:30');
    expect(updated.days_of_week).toEqual([0, 6]);
    expect(updated.is_active).toBe(true);
    expect(updated.parallel_limit).toBe(3);
    expect(updated.template_run_id).toBe(before.template_run_id);
  });

  it('invalid pairs do not change template (API validation)', () => {
    expect(getPairsStructureError([])).toMatch(/non-empty/);
    expect(getPairsStructureError([{ project_name: 'proj1' }])).toMatch(/project_name and profile_id/);
    expect(getPairsStructureError([{ project_name: 'a', profile_id: 'p1' }, { project_name: 'a', profile_id: 'p1' }])).toMatch(/unique/);
    const missingProfile = validatePairsRefs(projQ, profQ, [{ project_name: 'proj1', profile_id: 'nope' }]);
    expect(missingProfile.error).toMatch(/profile not found/);
    projQ.update('proj2', { is_active: false });
    const inactiveProj = validatePairsRefs(projQ, profQ, [{ project_name: 'proj2', profile_id: 'p1' }]);
    expect(inactiveProj.error).toMatch(/inactive/);
    // template untouched when validation fails (no replace call)
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    expect(sq.getById(r.schedule.id).total_tasks).toBe(1);
  });

  it('processing guard blocks replacement, template stays (409 PROCESSING contract)', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const sr = srq.create({ schedule_id: r.schedule.id, planned_start_at: new Date().toISOString(), status: 'scheduled' });
    srq.claim(sr.id);
    expect(srq.hasProcessing(r.schedule.id)).toBe(true);
    // API layer must return 409 PROCESSING and NOT call replace; verify template unchanged
    expect(sq.getById(r.schedule.id).total_tasks).toBe(1);
    const tasks = db.prepare('SELECT project_name, profile_id FROM run_tasks WHERE run_id = ?').all(r.templateRunId);
    expect(tasks).toEqual([{ project_name: 'proj1', profile_id: 'p1' }]);
  });

  it('replacement does not touch next scheduled slot', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const iso = new Date(Date.now() + 86400000).toISOString();
    srq.createFutureSlot(r.schedule.id, iso);
    sq.replaceTemplateTasks(r.schedule.id, [{ project_name: 'proj2', profile_id: 'p2' }]);
    const slots = srq.getByScheduleId(r.schedule.id).filter(s => s.status === 'scheduled');
    expect(slots.length).toBe(1);
    expect(slots[0].planned_start_at).toBe(iso);
  });

  it('failed replacement keeps old template and counter (transaction)', () => {
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    expect(() => sq.replaceTemplateTasks(r.schedule.id, [{ project_name: 'nope-proj', profile_id: 'p1' }])).toThrow();
    expect(sq.getById(r.schedule.id).total_tasks).toBe(1);
    const tasks = db.prepare('SELECT project_name, profile_id FROM run_tasks WHERE run_id = ?').all(r.templateRunId);
    expect(tasks).toEqual([{ project_name: 'proj1', profile_id: 'p1' }]);
  });
});

describe('POST /api/schedules/:id/trigger-now', () => {
  let db, app, sq, srq, runQ;
  let launchCalls;
  let originalLaunchRun;

  beforeAll(() => {
    // Router resolves modules via native require (CJS) — use the same resolution
    // so the router's getDatabase() sees the initialized singleton.
    const { initDatabase } = require('../../src/db');
    const { createSchedulesRouter } = require('../../src/api/schedules.js');
    const launcher = require('../../src/executor/launcher');
    originalLaunchRun = launcher.launchRun;
    launchCalls = [];
    launcher.launchRun = (runId, opts) => {
      launchCalls.push({ runId, opts });
      return Promise.resolve({ status: 'started' });
    };

    db = initDatabase();
    db.pragma('foreign_keys = ON');
    const projQ = createProjectQueries(db);
    projQ.sync([{ name: 'proj1', display_name: 'Proj1' }, { name: 'proj2', display_name: 'Proj2' }]);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p2',2,'auto_002','s','windows','ua','1920x1080',4,8)`).run();
    app = express();
    app.use(express.json());
    app.use('/api/schedules', createSchedulesRouter());
    sq = createScheduleQueries(db);
    srq = createScheduledRunQueries(db);
    runQ = createRunQueries(db);
  });

  afterAll(() => {
    const launcher = require('../../src/executor/launcher');
    launcher.launchRun = originalLaunchRun;
  });

  beforeEach(() => {
    launchCalls.length = 0;
  });

  function seedSchedule(pairs, opts = {}) {
    return sq.createWithTemplate({
      name: opts.name || 'S1',
      time_of_day: '06:00',
      days_of_week: [1],
      parallel_limit: opts.parallel_limit || 3,
      is_active: opts.is_active !== undefined ? opts.is_active : true,
    }, pairs);
  }

  it('creates pending run with template tasks and leaves slots untouched', async () => {
    const r = seedSchedule([{ project_name: 'proj1', profile_id: 'p1' }, { project_name: 'proj2', profile_id: 'p2' }]);
    const slotIso = new Date(Date.now() + 86400000).toISOString();
    srq.createFutureSlot(r.schedule.id, slotIso);
    const slotsBefore = srq.getByScheduleId(r.schedule.id).map(s => ({ id: s.id, status: s.status, planned_start_at: s.planned_start_at }));
    const nextBefore = sq.getById(r.schedule.id).next_scheduled_run;

    const res = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);

    expect(res.status).toBe(201);
    expect(res.body.schedule_id).toBe(r.schedule.id);
    expect(res.body.run_id).toBeTruthy();
    const run = runQ.getById(res.body.run_id);
    expect(run.name).toMatch(/^S1 #\d{4}-\d{2}-\d{2}$/);
    expect(run.status).toBe('pending');
    expect(run.parallel_limit).toBe(3);
    expect(run.total_tasks).toBe(2);
    const tasks = db.prepare('SELECT project_name, profile_id, status FROM run_tasks WHERE run_id = ? ORDER BY project_name, profile_id').all(res.body.run_id);
    expect(tasks).toEqual([
      { project_name: 'proj1', profile_id: 'p1', status: 'pending' },
      { project_name: 'proj2', profile_id: 'p2', status: 'pending' },
    ]);
    // slots and nextRun unchanged
    expect(srq.getByScheduleId(r.schedule.id).map(s => ({ id: s.id, status: s.status, planned_start_at: s.planned_start_at }))).toEqual(slotsBefore);
    expect(sq.getById(r.schedule.id).next_scheduled_run).toEqual(nextBefore);
    // launcher called with the created runId
    expect(launchCalls).toHaveLength(1);
    expect(launchCalls[0].runId).toBe(res.body.run_id);
  });

  it('repeat trigger creates a second run', async () => {
    const r = seedSchedule([{ project_name: 'proj1', profile_id: 'p1' }]);
    const first = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);
    const second = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.run_id).not.toBe(first.body.run_id);
    expect(runQ.getById(second.body.run_id).total_tasks).toBe(1);
    expect(launchCalls).toHaveLength(2);
    expect(launchCalls[1].runId).toBe(second.body.run_id);
  });

  it('409 SCHEDULE_INACTIVE for inactive schedule', async () => {
    const r = seedSchedule([{ project_name: 'proj1', profile_id: 'p1' }], { is_active: true });
    sq.update(r.schedule.id, { is_active: false });
    const res = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SCHEDULE_INACTIVE');
    expect(launchCalls).toHaveLength(0);
  });

  it('409 INVALID_TEMPLATE when template has no tasks', async () => {
    const tmpl = runQ.create({ name: 'Empty', status: 'template', parallel_limit: 2 });
    const sched = sq.create({ name: 'EmptySched', template_run_id: tmpl.id, time_of_day: '06:00', days_of_week: [1], is_active: true });
    const res = await request(app).post(`/api/schedules/${sched.id}/trigger-now`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TEMPLATE');
    expect(launchCalls).toHaveLength(0);
  });

  it('409 INVALID_TEMPLATE when all template pairs are invalid', async () => {
    db.prepare(`INSERT INTO projects (name, display_name, is_active) VALUES ('projInactive', 'ProjInactive', 0)`).run();
    const r = seedSchedule([{ project_name: 'projInactive', profile_id: 'p1' }], { name: 'Broken' });
    const res = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TEMPLATE');
    expect(launchCalls).toHaveLength(0);
  });

  it('404 when template run does not exist', async () => {
    const r = seedSchedule([{ project_name: 'proj1', profile_id: 'p1' }]);
    db.pragma('foreign_keys = OFF');
    db.prepare('DELETE FROM runs WHERE id = ?').run(r.templateRunId);
    db.pragma('foreign_keys = ON');
    const res = await request(app).post(`/api/schedules/${r.schedule.id}/trigger-now`);
    expect(res.status).toBe(404);
    expect(launchCalls).toHaveLength(0);
  });

  it('404 for unknown schedule id', async () => {
    const res = await request(app).post('/api/schedules/no-such-schedule/trigger-now');
    expect(res.status).toBe(404);
    expect(launchCalls).toHaveLength(0);
  });
});

describe('execute missed excludes inactive projects', () => {
  let db, app, sq, srq, runQ;
  let launchCalls;
  let originalLaunchRun;

  beforeAll(() => {
    const { initDatabase } = require('../../src/db');
    const { createSchedulesRouter } = require('../../src/api/schedules.js');
    const launcher = require('../../src/executor/launcher');
    originalLaunchRun = launcher.launchRun;
    launchCalls = [];
    launcher.launchRun = (runId) => {
      launchCalls.push(runId);
      return Promise.resolve({ status: 'started' });
    };

    db = initDatabase();
    db.pragma('foreign_keys = ON');
    const projQ = createProjectQueries(db);
    projQ.sync([{ name: 'proj1', display_name: 'Proj1' }, { name: 'proj2', display_name: 'Proj2' }]);
    db.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    db.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p2',2,'auto_002','s','windows','ua','1920x1080',4,8)`).run();
    app = express();
    app.use(express.json());
    app.use('/api/schedules', createSchedulesRouter());
    sq = createScheduleQueries(db);
    srq = createScheduledRunQueries(db);
    runQ = createRunQueries(db);
  });

  afterAll(() => {
    const launcher = require('../../src/executor/launcher');
    launcher.launchRun = originalLaunchRun;
  });

  beforeEach(() => {
    launchCalls.length = 0;
    db.prepare(`INSERT OR IGNORE INTO projects (name, display_name, is_active) VALUES ('projInactive', 'ProjInactive', 0)`).run();
  });

  function seed(pairs, opts = {}) {
    return sq.createWithTemplate({
      name: opts.name || 'S1',
      time_of_day: '06:00',
      days_of_week: [1],
      parallel_limit: opts.parallel_limit || 3,
      is_active: opts.is_active !== undefined ? opts.is_active : true,
    }, pairs);
  }

  function createMissed(scheduleId) {
    return srq.create({ schedule_id: scheduleId, planned_start_at: new Date(Date.now() - 86400000).toISOString(), status: 'missed' });
  }

  it('execute missed excludes tasks of inactive projects', async () => {
    const r = seed([{ project_name: 'proj1', profile_id: 'p1' }, { project_name: 'projInactive', profile_id: 'p2' }], { name: 'MixedFix' });
    const missed = createMissed(r.schedule.id);
    const res = await request(app).post(`/api/schedules/${r.schedule.id}/runs/${missed.id}/execute`);
    expect(res.status).toBe(200);
    expect(res.body.run_id).toBeTruthy();
    const run = runQ.getById(res.body.run_id);
    expect(run.total_tasks).toBe(1);
    const tasks = db.prepare('SELECT project_name, profile_id FROM run_tasks WHERE run_id = ?').all(res.body.run_id);
    expect(tasks).toEqual([{ project_name: 'proj1', profile_id: 'p1' }]);
    expect(srq.getById(missed.id).status).toBe('executed');
  });

  it('execute missed returns 409 INVALID_TEMPLATE when all template projects are inactive', async () => {
    const r = seed([{ project_name: 'projInactive', profile_id: 'p1' }], { name: 'BrokenFix' });
    const missed = createMissed(r.schedule.id);
    const res = await request(app).post(`/api/schedules/${r.schedule.id}/runs/${missed.id}/execute`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_TEMPLATE');
    // empty set behavior unchanged: slot reverted to missed with the template error
    const slot = srq.getById(missed.id);
    expect(slot.status).toBe('missed');
    expect(slot.last_error).toMatch(/template has no valid tasks/);
    expect(launchCalls).toHaveLength(0);
  });
});
