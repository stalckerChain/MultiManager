const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDatabase, createProxyQueries, createProfileQueries, createSystemConfigQueries } = require('../db');
const { parseProxy, parseProxyList, checkProxy, rotateProxy, getTimezoneByIp, normalizeHost } = require('../proxy');
const { validate, proxyCreateSchema, proxyUpdateSchema, proxyImportSchema, distributePreviewSchema, distributePreviewStatusSchema, distributePreviewStopSchema, distributeSchema } = require('./validate');
const { notFound, conflict, badRequest, badGateway, serverError } = require('./errors');
const { asyncHandler } = require('./errors');
const { logger } = require('../logger');

const PREVIEW_PER_PROXY_TIMEOUT_MS = 10000;
const PREVIEW_BUDGET_HEADROOM_MS = 60000;
const PREVIEW_PARALLEL_DEFAULT = 5;

// Операции preview живут в памяти процесса: после перезапуска Core они сбрасываются,
// восстановление из журнала не выполняется (как в account-setup).
const previewOperations = new Map();

function previewTimeBudgetMs(total, parallel) {
  return Math.ceil((total * PREVIEW_PER_PROXY_TIMEOUT_MS) / parallel) + PREVIEW_BUDGET_HEADROOM_MS;
}

function readProxyCheckParallel(db) {
  const cfg = createSystemConfigQueries(db);
  const value = parseInt(cfg.get('proxy_check_parallel'), 10);
  if (!Number.isInteger(value) || value < 1 || value > 10) return PREVIEW_PARALLEL_DEFAULT;
  return value;
}

function publicPreviewOperation(operation) {
  return {
    id: operation.id,
    mode: operation.mode,
    status: operation.status,
    stage: operation.stage,
    checked_count: operation.checked_count,
    working_count: operation.working_count,
    failed_count: operation.failed_count,
    profiles_count: operation.profiles_count,
    profile_ids: operation.profile_ids ? [...operation.profile_ids] : null,
    only_without_proxy: operation.only_without_proxy,
    working_proxy_ids: [...operation.working_proxy_ids],
    time_budget_ms: operation.time_budget_ms,
    truncated: operation.truncated,
    created_at: operation.created_at,
    completed_at: operation.completed_at,
    error: operation.error,
  };
}

function finalizePreviewOperation(operation, timer) {
  clearTimeout(timer);
  if (operation.status === 'running') {
    operation.status = operation.stop_requested ? 'stopped' : 'completed';
  }
  // stage всегда согласован с финальным status: после stop — 'stopped',
  // при исчерпании бюджета — 'completed'.
  operation.stage = operation.status;
  operation.pool_active = false;
  operation.completed_at = new Date().toISOString();
  logger.info(
    { operationId: operation.id, mode: operation.mode, checked: operation.checked_count, working: operation.working_count, failed: operation.failed_count, truncated: operation.truncated },
    'Proxy preview finished'
  );
}

async function performProxyCheck(proxy) {
  if (proxy.proxy_rotation_url) {
    try {
      await rotateProxy(proxy.proxy_rotation_url);
      await new Promise(resolve => setTimeout(resolve, 3000));
    } catch (err) {
      err.isRotationError = true;
      throw err;
    }
  }

  return checkProxy({
    type: proxy.type,
    host: proxy.host,
    port: proxy.port,
    username: proxy.username,
    password: proxy.password,
  });
}

async function persistProxyCheckResult(proxy, result, queries, db, options = {}) {
  const withTimezone = options.withTimezone !== false;
  if (result.ok) {
    queries.updateLastIp(proxy.id, result.ip);
    queries.updateActive(proxy.id, true);
    if (result.detectedType && result.detectedType !== proxy.type) {
      db.prepare('UPDATE proxies SET type = ? WHERE id = ?').run(result.detectedType, proxy.id);
    }
    if (withTimezone) {
      const tzResult = await getTimezoneByIp(result.ip);
      if (tzResult.ok) {
        queries.updateLocation(proxy.id, tzResult.location || null);
      }
    }
  } else {
    queries.updateActive(proxy.id, false);
  }
}

function getSourceProxyIds(mode, proxyQueries) {
  if (mode === 'used') {
    return proxyQueries.getUsedIds();
  }
  return proxyQueries.getAll().map(p => p.id);
}

function getSourceProxyRows(ids, proxyQueries) {
  return ids.map(id => proxyQueries.getById(id)).filter(Boolean);
}

/**
 * Целевая выборка аккаунтов для распределения (ТЗ-16 п.10): все профили →
 * фильтр по profile_ids (только существующие) → фильтр «только без прокси».
 * Без опций возвращает все профили — прежнее поведение не меняется.
 */
function getTargetProfiles(profileQueries, opts = {}) {
  let profiles = profileQueries.getAll();
  if (opts.profileIds && opts.profileIds.length > 0) {
    const wanted = new Set(opts.profileIds);
    profiles = profiles.filter(p => wanted.has(p.id));
  }
  if (opts.onlyWithoutProxy) {
    profiles = profiles.filter(p => !p.proxy_id);
  }
  return profiles;
}

function runPreviewPool(operation, rows, queries, db) {
  const workerCount = Math.min(operation.parallel, rows.length);
  let nextIndex = 0;
  let finalized = false;
  const timer = setTimeout(() => {
    operation.budget_exhausted = true;
    operation.truncated = true;
  }, operation.time_budget_ms);

  const finalize = () => {
    if (finalized) return;
    finalized = true;
    finalizePreviewOperation(operation, timer);
  };

  const takeNext = () => {
    if (operation.stop_requested || operation.budget_exhausted || nextIndex >= rows.length) return null;
    return rows[nextIndex++];
  };

  const worker = async () => {
    for (;;) {
      const proxy = takeNext();
      if (!proxy) return;
      operation.stage = 'checking';
      try {
        const result = await performProxyCheck(proxy);
        if (result.ok) {
          // timezone в preview намеренно пропускается: экономия до 5 с на каждый
          // рабочий прокси. location обновляется при одиночной проверке /:id/check.
          await persistProxyCheckResult(proxy, result, queries, db, { withTimezone: false });
          operation.working_proxy_ids.push(proxy.id);
          operation.working_count++;
        } else {
          queries.updateActive(proxy.id, false);
          operation.failed_count++;
        }
      } catch (err) {
        // Ошибка ротации — это неудачная проверка: прокси помечается нерабочим,
        // как и при ошибке соединения (result.ok === false).
        if (err && err.isRotationError) {
          queries.updateActive(proxy.id, false);
        }
        operation.failed_count++;
      }
      operation.checked_count++;
    }
  };

  const workers = [];
  for (let i = 0; i < workerCount; i++) workers.push(worker());
  Promise.all(workers).then(finalize);
}

function startPreviewOperation(mode, id, opts = {}) {
  const db = getDatabase();
  const queries = createProxyQueries(db);
  const sourceRows = getSourceProxyRows(getSourceProxyIds(mode, queries), queries);
  const parallel = readProxyCheckParallel(db);
  const targets = getTargetProfiles(createProfileQueries(db), opts);

  const operation = {
    id: id || uuidv4(),
    mode,
    status: 'running',
    stage: 'queued',
    checked_count: 0,
    working_count: 0,
    failed_count: 0,
    profiles_count: targets.length,
    profile_ids: opts.profileIds && opts.profileIds.length > 0 ? [...opts.profileIds] : null,
    only_without_proxy: Boolean(opts.onlyWithoutProxy),
    working_proxy_ids: [],
    truncated: false,
    stop_requested: false,
    budget_exhausted: false,
    // Внутренний флаг: воркеры ещё могут писать в БД (дренаж после stop).
    // Не входит в публичный статус. Пока true — новый preview запрещён.
    pool_active: true,
    parallel,
    time_budget_ms: previewTimeBudgetMs(sourceRows.length, parallel),
    created_at: new Date().toISOString(),
    completed_at: null,
    error: null,
  };
  previewOperations.set(operation.id, operation);
  // Пул стартует после отправки 202: в стартовом ответе stage остаётся 'queued'.
  setImmediate(() => runPreviewPool(operation, sourceRows, queries, db));
  return operation;
}

const router = express.Router();

router.post('/distribute/preview', validate(distributePreviewSchema), (req, res) => {
  const { mode, id, profile_ids, only_without_proxy } = req.body;
  const opts = { profileIds: profile_ids, onlyWithoutProxy: only_without_proxy };

  // Идемпотентность по id: повторный POST с тем же id возвращает текущую операцию.
  if (id && previewOperations.has(id)) {
    return res.status(202).json(publicPreviewOperation(previewOperations.get(id)));
  }

  const running = [...previewOperations.values()].find(op => op.pool_active);
  if (running) {
    const err = conflict('Проверка прокси уже выполняется');
    err.code = 'ALREADY_RUNNING';
    err.details = { operation_id: running.id };
    throw err;
  }

  const operation = startPreviewOperation(mode, id, opts);
  res.status(202).json(publicPreviewOperation(operation));
});

router.get('/distribute/preview', validate(distributePreviewStatusSchema), (_req, res) => {
  res.json([...previewOperations.values()].map(publicPreviewOperation));
});

router.get('/distribute/preview/:id', validate(distributePreviewStatusSchema), (req, res) => {
  const operation = previewOperations.get(req.params.id);
  if (!operation) throw notFound('Операция проверки прокси');
  res.json(publicPreviewOperation(operation));
});

router.post('/distribute/preview/:id/stop', validate(distributePreviewStopSchema), (req, res) => {
  const operation = previewOperations.get(req.params.id);
  if (!operation) throw notFound('Операция проверки прокси');
  if (operation.status !== 'running') throw conflict('Операция уже завершена');
  operation.stop_requested = true;
  operation.status = 'stopped';
  operation.stage = 'stop_requested';
  res.json(publicPreviewOperation(operation));
});

router.post('/distribute', validate(distributeSchema), asyncHandler(async (req, res) => {
  const db = getDatabase();
  const proxyQueries = createProxyQueries(db);
  const profileQueries = createProfileQueries(db);
  const { mode, working_proxy_ids, profile_ids, only_without_proxy } = req.body;

  const sourceIds = getSourceProxyIds(mode, proxyQueries);
  const sourceSet = new Set(sourceIds);

  for (const id of working_proxy_ids) {
    if (!sourceSet.has(id)) {
      throw badRequest('working_proxy_ids содержит прокси вне допустимого источника для выбранного режима');
    }
  }

  if (working_proxy_ids.length === 0) {
    throw badRequest('Нет рабочих прокси для распределения');
  }

  // Целевая выборка (ТЗ-16 п.10): только выделенные аккаунты / только без прокси.
  // 400 — только когда фильтр задан и никого не подошло; без фильтров поведение
  // прежнее (пустой список профилей → assigned_profiles: 0).
  const hasFilter = Boolean((profile_ids && profile_ids.length > 0) || only_without_proxy);
  const profiles = getTargetProfiles(profileQueries, { profileIds: profile_ids, onlyWithoutProxy: only_without_proxy });
  if (hasFilter && profiles.length === 0) {
    throw badRequest('Нет аккаунтов для распределения под выбранный фильтр');
  }

  const assignments = [];
  let cycle = [];

  for (const profile of profiles) {
    if (cycle.length === 0) {
      cycle = [...working_proxy_ids];
    }
    const idx = Math.floor(Math.random() * cycle.length);
    const proxyId = cycle.splice(idx, 1)[0];
    assignments.push({ id: profile.id, proxy_id: proxyId });
  }

  if (assignments.length > 0) {
    profileQueries.updateProxyAssignments(assignments);
  }

  res.json({
    assigned_profiles: assignments.length,
    used_proxies: working_proxy_ids.length,
  });
}));

router.get('/', (req, res) => {
  const db = getDatabase();
  const proxies = createProxyQueries(db).getAll();
  res.json(proxies);
});

router.get('/:id', (req, res) => {
  const db = getDatabase();
  const proxy = createProxyQueries(db).getById(req.params.id);

  if (!proxy) {
    throw notFound('Прокси');
  }

  res.json(proxy);
});

router.post('/', validate(proxyCreateSchema), (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);

  const { type, host, port, username, password, proxy_rotation_url } = req.body;

  const normalizedHost = normalizeHost(host);

  const existing = queries.findByHostPort(normalizedHost, port);
  if (existing) {
    throw conflict('Прокси с таким host:port уже существует');
  }

  const proxy = queries.create({ type, host: normalizedHost, port, username, password, proxy_rotation_url });
  res.status(201).json(proxy);
});

router.post('/import', validate(proxyImportSchema), (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);

  const { text } = req.body;

  try {
    const proxies = parseProxyList(text);
    const created = [];
    const duplicates = [];
    
    for (const proxy of proxies) {
      const normalizedProxy = { ...proxy, host: normalizeHost(proxy.host) };
      const existing = queries.findByHostPort(normalizedProxy.host, normalizedProxy.port);
      if (existing) {
        duplicates.push(normalizedProxy);
      } else {
        const p = queries.create(normalizedProxy);
        created.push(p);
      }
    }

    res.status(201).json({
      count: created.length,
      duplicate_count: duplicates.length,
      proxies: created,
      duplicates
    });
  } catch (err) {
    const { badRequest } = require('./errors');
    throw badRequest(err.message);
  }
});

router.put('/:id', validate(proxyUpdateSchema), (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);
  const proxy = queries.getById(req.params.id);

  if (!proxy) {
    throw notFound('Прокси');
  }

  const { type, host, port, username, password, proxy_rotation_url, is_active } = req.body;

  const effectiveHost = host !== undefined ? normalizeHost(host) : proxy.host;
  const effectivePort = port !== undefined ? port : proxy.port;

  const existing = queries.findByHostPort(effectiveHost, effectivePort);
  if (existing && existing.id !== Number(req.params.id)) {
    throw conflict('Прокси с таким host:port уже существует');
  }

  const updated = queries.update(req.params.id, {
    type, host: host !== undefined ? effectiveHost : undefined, port, username, password, proxy_rotation_url, is_active,
  });
  res.json(updated);
});

router.delete('/:id', (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);
  const proxy = queries.getById(req.params.id);

  if (!proxy) {
    throw notFound('Прокси');
  }

  queries.delete(req.params.id);
  res.status(204).send();
});

router.post('/:id/check', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);
  const proxy = queries.getById(req.params.id);

  if (!proxy) {
    throw notFound('Прокси');
  }

  let result;
  try {
    result = await performProxyCheck(proxy);
  } catch (err) {
    if (err.isRotationError) {
      throw badGateway('Ошибка ротации', err.message);
    }
    throw badGateway('Ошибка проверки прокси', err.message);
  }

  await persistProxyCheckResult(proxy, result, queries, db);

  res.json(result);
}));

router.get('/:id/timezone', asyncHandler(async (req, res) => {
  const db = getDatabase();
  const queries = createProxyQueries(db);
  const proxy = queries.getById(req.params.id);

  if (!proxy) {
    throw notFound('Прокси');
  }

  if (!proxy.last_ip) {
    throw badGateway('IP прокси не определён. Сначала выполните проверку прокси.');
  }

  const result = await getTimezoneByIp(proxy.last_ip);
  if (!result.ok) {
    throw serverError('Не удалось определить таймзону', result.error);
  }

  res.json({ timezone: result.timezone });
}));

module.exports = router;
module.exports.publicPreviewOperation = publicPreviewOperation;
module.exports.previewTimeBudgetMs = previewTimeBudgetMs;
module.exports.startPreviewOperation = startPreviewOperation;
module.exports.getPreviewOperations = () => previewOperations;
module.exports.clearPreviewOperations = () => previewOperations.clear();
