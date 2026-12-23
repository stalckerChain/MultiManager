const express = require('express');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { getDatabase } = require('../db');
const { createRunQueries, createRunTaskQueries, createMatrixQueries, createSystemConfigQueries, createProfileQueries, createProjectQueries, readIntConfig } = require('../db/queries');
const { RunExecutor } = require('../executor');
const { stopProfile } = require('./browser');
const { getPairsStructureError, validatePairsRefs } = require('./schedules');
const { getRunLogsDir, sanitizeLogName } = require('../logger');
const { validate, runCreateSchema } = require('./validate');
const { logger } = require('../logger');
// keep signature for logging redaction test: (taskId, status, exitCode, logPath, attempts, errorMessage)

// Общая логика retry/duplicate: HTTP-роуты и inline-кнопки Telegram
// (единый источник истины, без self-HTTP). Возвращает { ok, run,
// tasks_created } либо { error, status } — тексты ошибок совпадают с
// HTTP-контрактом. Дефолт лимита нового run — default_retry_parallel_limit.
function cloneRun(sourceRunId, mode, opts = {}) {
  const runQueries = opts.runQueries || createRunQueries(opts.db);
  const runTaskQueries = opts.runTaskQueries || createRunTaskQueries(opts.db);

  const sourceRun = runQueries.getById(sourceRunId);
  if (!sourceRun) {
    return { error: 'Run not found', status: 404 };
  }

  let pairs;
  try {
    if (mode === 'retry') {
      pairs = runTaskQueries.getRetryPairs(sourceRunId);
    } else {
      pairs = runTaskQueries.getAllPairs(sourceRunId);
    }
  } catch (err) {
    logger.error({ err: err.message, runId: sourceRunId, mode }, 'Failed to fetch source run tasks');
    return { error: 'Internal server error', status: 500 };
  }

  if (!pairs || pairs.length === 0) {
    const errorMsg = mode === 'retry'
      ? 'No tasks to retry: all tasks succeeded or source run has no tasks'
      : 'Source run has no tasks to duplicate';
    return { error: errorMsg, status: 400 };
  }

  let { name, parallel_limit } = opts;

  // Пустое имя после trim трактуется как отсутствие
  if (typeof name === 'string') {
    const trimmed = name.trim();
    name = trimmed.length ? trimmed : undefined;
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const finalName = name || `Run ${dateStr}`;
  const finalLimit = parallel_limit != null ? parallel_limit : readIntConfig(opts.db, 'default_retry_parallel_limit', 1, 20);

  try {
    const newRun = runQueries.createWithTasks(
      { name: finalName, parallel_limit: finalLimit },
      pairs.map(p => ({ project_name: p.project_name, profile_id: p.profile_id }))
    );
    return { ok: true, run: newRun, tasks_created: pairs.length };
  } catch (err) {
    logger.error({ err: err.message, runId: sourceRunId, mode }, 'Failed to clone run');
    return { error: 'Internal server error', status: 500 };
  }
}

// Общая логика отмены прогона: HTTP-роут cancel и inline-кнопка «Стоп»
// в Telegram. Возвращает { ok, run } либо { error, status }.
function cancelRun(runId, opts = {}) {
  const runQueries = opts.runQueries || createRunQueries(opts.db);
  const runTaskQueries = opts.runTaskQueries || createRunTaskQueries(opts.db);

  const run = runQueries.getById(runId);
  if (!run) {
    return { error: 'Run not found', status: 404 };
  }

  const executor = RunExecutor.instances.get(runId);
  if (executor) {
    executor.cancel();
  }

  runQueries.updateStatus(runId, 'cancelled', null, new Date().toISOString());
  const tasks = runTaskQueries.getByRunId(runId);
  for (const task of tasks) {
    if (task.status === 'running' || task.status === 'pending') {
      runTaskQueries.updateStatus(task.id, 'failed');
    }
  }
  // Отмена не делает broadcast — единственное место, где уведомление о
  // финальном статусе run уходит прямым вызовом notify (подписчик читателей).
  try {
    require('../notify/telegram').notify({ type: 'run_task_update', run_id: runId });
  } catch (_e) { /* ignore */ }
  return { ok: true, run: runQueries.getById(runId) };
}

function createRunsRouter(opts = {}) {
  const router = express.Router();

  function getDb() {
    return opts.db || getDatabase();
  }

  // Те же запросы, но без исключения при неинициализированной БД: общие
  // функции (кнопки Telegram) переживают вызов без поднятой БД.
  function getDbSafe() {
    try {
      return getDb();
    } catch (_e) {
      return null;
    }
  }

  function getRuns() {
    return opts.runQueries || createRunQueries(getDb());
  }

  function getRunTasks() {
    return opts.runTaskQueries || createRunTaskQueries(getDb());
  }

  function getMatrix() {
    return opts.matrixQueries || createMatrixQueries(getDb());
  }

  function getCfg() {
    return opts.configQueries || createSystemConfigQueries(getDb());
  }

  // Дефолт создания из system_config; при неинициализированной БД — прежний хардкод.
  function readDefault(key, fallback, max = Infinity) {
    try {
      return readIntConfig(getDb(), key, fallback, max);
    } catch (_e) {
      return fallback;
    }
  }

  router.get('/', (req, res) => {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 20;
    const result = getRuns().getAll(page, limit);
    res.json(result);
  });

  router.post('/', validate(runCreateSchema), (req, res) => {
    const { name, parallel_limit, pairs } = req.body;

    // ТЗ-14 шаг 3: опциональный pairs — задачи из переданных пар (как у
    // POST /api/schedules). Без pairs — прежнее поведение из матрицы.
    let taskPairs;
    if (pairs !== undefined) {
      const structErr = getPairsStructureError(pairs);
      if (structErr) return res.status(400).json({ error: structErr });
      const projQ = opts.projectQueries || createProjectQueries(getDb());
      const profQ = opts.profileQueries || createProfileQueries(getDb());
      const refs = validatePairsRefs(projQ, profQ, pairs);
      if (refs.error) return res.status(400).json({ error: refs.error });
      taskPairs = refs.validated;
    } else {
      taskPairs = getMatrix().getEnabledPairs();
      if (taskPairs.length === 0) {
        return res.status(400).json({ error: 'No enabled entries in matrix' });
      }
    }

    const now = new Date();
    const dateStr = now.toISOString().slice(0, 16).replace('T', ' ');
    const runName = name || `Run ${dateStr}`;
    const run = getRuns().create({ name: runName, parallel_limit: parallel_limit ?? readDefault('default_run_parallel_limit', 2, 20) });

    const ids = getRunTasks().batchInsert(run.id, taskPairs.map(e => ({
      project_name: e.project_name,
      profile_id: e.profile_id,
    })));

    res.status(201).json({ run_id: run.id, tasks_created: ids.length, name: runName });
  });

  router.get('/:id', (req, res) => {
    const run = getRuns().getById(req.params.id);
    if (!run) {
      return res.status(404).json({ error: 'Run not found' });
    }
    const tasks = getRunTasks().getByRunId(req.params.id);
    res.json({ ...run, tasks });
  });

  // --- ТЗ-14 шаг 4: экспорт отчёта и лог задачи --------------------------

  // Каталог логов ранса, путь резолвится только внутри него.
  function resolveRunLogDir(runId) {
    return path.resolve(getRunLogsDir(), sanitizeLogName(runId, 'run'));
  }

  function isInsideRunDir(runDir, filePath) {
    const resolved = path.resolve(filePath);
    return resolved === runDir || resolved.startsWith(runDir + path.sep);
  }

  function readLogSafe(runDir, filePath) {
    try {
      const resolved = path.resolve(filePath);
      if (!isInsideRunDir(runDir, resolved)) return null;
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
      return fs.readFileSync(resolved, 'utf8');
    } catch {
      return null;
    }
  }

  // GET /api/runs/:id/export — один text/plain .txt: сводка, таблица задач,
  // содержимое всех логов ранса с разделителями.
  router.get('/:id/export', (req, res) => {
    const run = getRuns().getById(req.params.id);
    if (!run) {
      return res.status(404).json({ error: 'Run not found' });
    }
    const tasks = getRunTasks().getByRunId(run.id);
    const lines = [];

    // Шапка: имя, статус, даты, счётчики
    lines.push('=== MULTI MANAGER - RUN REPORT ===');
    lines.push(`Name:      ${run.name}`);
    lines.push(`Status:    ${run.status}`);
    lines.push(`Created:   ${run.created_at || '-'}`);
    lines.push(`Started:   ${run.started_at || '-'}`);
    lines.push(`Completed: ${run.completed_at || '-'}`);
    lines.push(`Progress:  ${run.completed_tasks ?? 0}/${run.total_tasks ?? 0} (success: ${run.success_tasks ?? 0}, failed: ${run.failed_tasks ?? 0})`);
    if (run.parallel_limit != null) lines.push(`Parallel:  ${run.parallel_limit}`);
    lines.push('');

    // Таблица задач
    lines.push('=== TASKS ===');
    const pad = (v, n) => String(v == null ? '-' : v).slice(0, n).padEnd(n);
    lines.push(`${pad('PROFILE', 30)} ${pad('ID', 16)} ${pad('PROJECT', 24)} ${pad('STATUS', 10)} ${pad('ATTEMPTS', 9)} ERROR`);
    for (const t of tasks) {
      const err = (t.error_message || '').replace(/\r?\n/g, ' ').trim();
      lines.push(`${pad(t.profile_name || t.profile_id, 30)} ${pad(t.profile_id, 16)} ${pad(t.project_name, 24)} ${pad(t.status, 10)} ${pad(t.attempts, 9)} ${err}`);
    }
    lines.push('');

    // Логи: содержимое всех файлов logs/runs/<run_id>/*.log с разделителями
    const runDir = resolveRunLogDir(run.id);
    const seenFiles = new Set();
    const seenProfiles = new Set();
    for (const t of tasks) {
      if (seenProfiles.has(t.profile_id)) continue;
      seenProfiles.add(t.profile_id);
      const label = `${t.profile_name || t.profile_id} (ID ${t.profile_number ?? t.profile_id})`;
      lines.push('');
      lines.push(`=== ${label} ===`);
      const content = t.log_file_path ? readLogSafe(runDir, t.log_file_path) : null;
      if (content == null) {
        lines.push('[лог отсутствует]');
      } else {
        if (t.log_file_path) seenFiles.add(path.resolve(t.log_file_path));
        lines.push(content.replace(/\s+$/, ''));
      }
    }

    // Файлы в каталоге, не привязанные к задачам — тоже попадают в отчёт
    try {
      const extra = fs.existsSync(runDir)
        ? fs.readdirSync(runDir).filter(f => f.endsWith('.log')).sort()
        : [];
      for (const name of extra) {
        const full = path.resolve(runDir, name);
        if (seenFiles.has(full)) continue;
        lines.push('');
        lines.push(`=== ${name.replace(/\.log$/, '')} ===`);
        lines.push(readLogSafe(runDir, full) || '[лог отсутствует]');
      }
    } catch { /* каталог недоступен — разделители задач уже добавлены */ }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(lines.join('\r\n'));
  });

  // GET /api/runs/:runId/tasks/:taskId/log — текст лога задачи для модалки
  // ошибки (пустой error_message). Путь читается только внутри каталога
  // логов ранса; лога нет → missing: true.
  router.get('/:runId/tasks/:taskId/log', (req, res) => {
    const run = getRuns().getById(req.params.runId);
    if (!run) {
      return res.status(404).json({ error: 'Run not found' });
    }
    const taskId = Number.parseInt(req.params.taskId, 10);
    const tasks = getRunTasks().getByRunId(run.id);
    const task = Number.isInteger(taskId) ? tasks.find(t => t.id === taskId) : null;
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const runDir = resolveRunLogDir(run.id);
    if (task.log_file_path && !isInsideRunDir(runDir, task.log_file_path)) {
      // path traversal: путь вне каталога логов ранса
      return res.status(400).json({ error: 'Invalid log path' });
    }

    const content = task.log_file_path ? readLogSafe(runDir, task.log_file_path) : null;
    if (content == null) {
      return res.json({ missing: true, content: '' });
    }
    res.json({ missing: false, content });
  });

  router.post('/:id/start', async (req, res) => {
    const run = getRuns().getById(req.params.id);
    if (!run) {
      return res.status(404).json({ error: 'Run not found' });
    }
    if (run.status === 'template') {
      return res.status(400).json({ error: 'Template runs cannot be started directly', code: 'TEMPLATE_RUN' });
    }
    if (run.status !== 'pending') {
      return res.status(400).json({ error: 'Only pending runs can be started' });
    }

    const apiToken = req.headers.authorization?.replace('Bearer ', '') || '';
    if (!apiToken) {
      return res.status(401).json({ error: 'API token is required to start runs' });
    }

    try {
      const { launchRun } = require('../executor/launcher');
      await launchRun(req.params.id, {
        db: getDb(),
        apiToken,
        mmPort: req.socket.localPort || process.env.PORT || 3000,
        logger,
      });
      res.json({ status: 'started', run_id: req.params.id });
    } catch (err) {
      if (err.message.includes('Template runs')) {
        return res.status(400).json({ error: err.message, code: 'TEMPLATE_RUN' });
      }
      if (err.message.includes('Only pending')) {
        return res.status(400).json({ error: err.message });
      }
      logger.error({ err: err.message, runId: req.params.id }, 'Failed to start run');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/:id/cancel', (req, res) => {
    const result = cancelRun(req.params.id, {
      db: getDbSafe(),
      runQueries: opts.runQueries,
      runTaskQueries: opts.runTaskQueries,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    res.json({ status: 'cancelled', run_id: req.params.id });
  });

  function handleClone(req, res, mode) {
    const result = cloneRun(req.params.id, mode, {
      db: getDbSafe(),
      name: req.body?.name,
      parallel_limit: req.body?.parallel_limit,
      runQueries: opts.runQueries,
      runTaskQueries: opts.runTaskQueries,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.status(201).json({
      run_id: result.run.id,
      tasks_created: result.tasks_created,
      name: result.run.name,
      parallel_limit: result.run.parallel_limit,
    });
  }

  router.post('/:id/retry', validate(runCreateSchema), (req, res) => handleClone(req, res, 'retry'));
  router.post('/:id/duplicate', validate(runCreateSchema), (req, res) => handleClone(req, res, 'duplicate'));

  return router;
}

module.exports = { createRunsRouter, cloneRun, cancelRun };
