const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { getDatabase } = require('../db');
const { createSystemConfigQueries, createProjectQueries, createMatrixQueries, createProfileQueries, readIntConfig } = require('../db/queries');
const { setToken, notifyToken } = require('./auth');
const { closeAllWebSocketClients } = require('../core/websocket');
const { getProfilesRootDir } = require('../core/profile-path');
const { getDataDir } = require('../core/data-dir');
const { logger } = require('../logger');

function resolvePath(p) {
  if (!p || typeof p !== 'string') return '';
  p = p.trim();
  if (p.startsWith('~')) {
    p = path.join(os.homedir(), p.slice(1));
  }
  return path.resolve(p);
}

const router = express.Router();

router.post('/api-token/regenerate', (req, res) => {
  const db = getDatabase();
  const configQueries = createSystemConfigQueries(db);
  const newToken = crypto.randomBytes(32).toString('hex');

  configQueries.set('api_token', newToken);
  setToken(newToken);
  closeAllWebSocketClients();
  notifyToken(newToken);

  logger.info('API token regenerated');
  res.json({ token: newToken });
});

router.get('/automation', async (req, res) => {
  const db = getDatabase();
  const configQueries = createSystemConfigQueries(db);

  const rawPath = configQueries.get('stAuto0_path') || '';
  const rawPython = configQueries.get('python_path') || '';

  const defaultStAuto0 = path.join(os.homedir(), 'AI', 'stAuto0');
  const defaultPython = path.join(os.homedir(), 'AI', 'stAuto0', 'venv', 'Scripts', 'python.exe');

  const stAuto0Path = resolvePath(rawPath) || resolvePath(defaultStAuto0);
  const pythonPath = resolvePath(rawPython) || resolvePath(defaultPython);
  // global_parallel_limit is primary, fallback to legacy parallel_limit
  let parallelLimit = parseInt(configQueries.get('global_parallel_limit'), 10);
  if (!Number.isInteger(parallelLimit) || parallelLimit < 1 || parallelLimit > 20) {
    parallelLimit = parseInt(configQueries.get('parallel_limit'), 10) || 2;
  }
  const globalParallelLimit = parallelLimit;

  let proxyCheckParallel = parseInt(configQueries.get('proxy_check_parallel'), 10);
  if (!Number.isInteger(proxyCheckParallel) || proxyCheckParallel < 1 || proxyCheckParallel > 10) {
    proxyCheckParallel = 5;
  }

  const defaultRunParallelLimit = readIntConfig(db, 'default_run_parallel_limit', 2, 20);
  const defaultScheduleParallelLimit = readIntConfig(db, 'default_schedule_parallel_limit', 2, 20);
  const defaultScheduleMaxAttempts = readIntConfig(db, 'default_schedule_max_attempts', 3, 5);
  const defaultRetryParallelLimit = readIntConfig(db, 'default_retry_parallel_limit', 1, 20);
  const browserStartParallel = readIntConfig(db, 'browser_start_parallel', 3, 10);
  const taskStartDelayMin = readIntConfig(db, 'task_start_delay_min', 0, 3600);
  const taskStartDelayMax = readIntConfig(db, 'task_start_delay_max', 0, 3600);

  const telegramEnabled = (configQueries.get('telegram_enabled') || '0') === '1';
  const telegramHasToken = !!(configQueries.get('telegram_bot_token') || '').trim();
  let telegramChatIds = [];
  try {
    const rawChatIds = configQueries.get('telegram_chat_ids');
    if (rawChatIds) {
      const parsed = JSON.parse(rawChatIds);
      if (Array.isArray(parsed)) {
        telegramChatIds = parsed.map((v) => String(v).trim()).filter((v) => /^-?\d+$/.test(v));
      }
    }
  } catch (_e) {
    telegramChatIds = [];
  }

  let availableProjects = [];
  if (stAuto0Path) {
    const projectsDir = path.join(stAuto0Path, 'projects');
    try {
      if (fs.existsSync(projectsDir)) {
        availableProjects = fs.readdirSync(projectsDir)
          .filter(f => f.endsWith('.py'))
          .map(f => f.replace(/\.py$/, ''));
      }
    } catch {
      availableProjects = [];
    }
  }

  // Пути хранения (ТЗ-11): profiles_dir / cloakbrowser_path. Пустое значение =
  // дефолт; GET отдаёт заданное значение и дефолт/автоопределение для placeholder.
  const profilesDir = (configQueries.get('profiles_dir') || '').trim();
  const profilesDirDefault = path.join(getDataDir(), 'profiles');
  const cloakbrowserPath = (configQueries.get('cloakbrowser_path') || '').trim();
  let cloakbrowserPathDetected = null;
  try {
    cloakbrowserPathDetected = await require('./browser').getBrowserPath({ autoOnly: true });
  } catch (_e) { /* автоопределение недоступно */ }

  res.json({ stAuto0Path, pythonPath, parallelLimit, globalParallelLimit, proxyCheckParallel, defaultRunParallelLimit, defaultScheduleParallelLimit, defaultScheduleMaxAttempts, defaultRetryParallelLimit, browserStartParallel, taskStartDelayMin, taskStartDelayMax, availableProjects, telegramEnabled, telegramHasToken, telegramChatIds, profilesDir, profilesDirDefault, cloakbrowserPath, cloakbrowserPathDetected });
});

router.put('/automation', (req, res) => {
  let { stAuto0Path, pythonPath, parallelLimit, global_parallel_limit, proxy_check_parallel, default_run_parallel_limit, default_schedule_parallel_limit, default_schedule_max_attempts, default_retry_parallel_limit, telegram_enabled, telegram_bot_token, telegram_chat_ids, profiles_dir, cloakbrowser_path, browser_start_parallel, task_start_delay_min, task_start_delay_max } = req.body;
  // support both naming conventions
  if (global_parallel_limit === undefined && parallelLimit !== undefined) global_parallel_limit = parallelLimit;

  const db = getDatabase();
  const configQueries = createSystemConfigQueries(db);

  stAuto0Path = resolvePath(stAuto0Path) || resolvePath('~/AI/stAuto0');
  pythonPath = resolvePath(pythonPath) || resolvePath('~/AI/stAuto0/venv/Scripts/python.exe');

  configQueries.set('stAuto0_path', stAuto0Path);
  configQueries.set('python_path', pythonPath);
  let newLimit = null;
  if (global_parallel_limit !== undefined) {
    const n = parseInt(global_parallel_limit, 10);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      return res.status(400).json({ error: 'global_parallel_limit must be integer 1..20' });
    }
    configQueries.set('global_parallel_limit', String(n));
    configQueries.set('parallel_limit', String(n));
    newLimit = n;
  } else if (parallelLimit !== undefined) {
    const n = parseInt(parallelLimit, 10);
    if (!Number.isInteger(n) || n < 1 || n > 20) {
      return res.status(400).json({ error: 'parallel_limit must be integer 1..20' });
    }
    configQueries.set('global_parallel_limit', String(n));
    configQueries.set('parallel_limit', String(n));
    newLimit = n;
  }

  if (newLimit !== null) {
    try {
      const { notifyQueueConfigChanged, processQueue } = require('../executor');
      const fn = notifyQueueConfigChanged || processQueue;
      if (typeof fn === 'function') fn();
    } catch (_e) { /* ignore */ }
  }

  if (proxy_check_parallel !== undefined) {
    const n = parseInt(proxy_check_parallel, 10);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      return res.status(400).json({ error: 'proxy_check_parallel must be integer 1..10' });
    }
    configQueries.set('proxy_check_parallel', String(n));
  }

  // Параллелизм массового запуска профилей из GUI (ТЗ-11 шаг 3).
  if (browser_start_parallel !== undefined) {
    const n = parseInt(browser_start_parallel, 10);
    if (!Number.isInteger(n) || n < 1 || n > 10) {
      return res.status(400).json({ error: 'browser_start_parallel must be integer 1..10' });
    }
    configQueries.set('browser_start_parallel', String(n));
  }

  // Случайная задержка старта профилей в автоматизации (ТЗ-12 шаг 6).
  // 0/0 = выключено; min <= max; каждое поле независимо опционально.
  if (task_start_delay_min !== undefined || task_start_delay_max !== undefined) {
    let newMin = readIntConfig(db, 'task_start_delay_min', 0, 3600);
    let newMax = readIntConfig(db, 'task_start_delay_max', 0, 3600);
    if (task_start_delay_min !== undefined) {
      const n = parseInt(task_start_delay_min, 10);
      if (!Number.isInteger(n) || n < 0 || n > 3600) {
        return res.status(400).json({ error: 'task_start_delay_min must be integer 0..3600' });
      }
      newMin = n;
    }
    if (task_start_delay_max !== undefined) {
      const n = parseInt(task_start_delay_max, 10);
      if (!Number.isInteger(n) || n < 0 || n > 3600) {
        return res.status(400).json({ error: 'task_start_delay_max must be integer 0..3600' });
      }
      newMax = n;
    }
    if (newMin > newMax) {
      return res.status(400).json({ error: 'task_start_delay_min must be <= task_start_delay_max' });
    }
    configQueries.set('task_start_delay_min', String(newMin));
    configQueries.set('task_start_delay_max', String(newMax));
  }

  // --- Пути хранения (ТЗ-11) ---
  // profiles_dir: пустое значение = сброс на дефолт. Смена запрещена при
  // running/starting профилях. Данные автоматически НЕ переносятся (решение
  // пользователя). Значение, совпадающее с текущим эффективным корнем, — no-op
  // (GUI шлёт полный payload при сохранении любых настроек).
  if (profiles_dir !== undefined) {
    if (profiles_dir === null || String(profiles_dir).trim() === '') {
      // Сброс на дефолт тоже меняет эффективный корень — guard запущенных профилей.
      if ((configQueries.get('profiles_dir') || '').trim()) {
        const busy = createProfileQueries(db).getAll().some((pr) => pr.status === 'running' || pr.status === 'starting');
        if (busy) {
          return res.status(409).json({ error: 'Нельзя изменить папку профилей, пока есть запущенные профили. Остановите их и повторите.', code: 'PROFILES_RUNNING' });
        }
        configQueries.delete('profiles_dir');
      }
    } else {
      const p = String(profiles_dir).trim();
      if (!path.isAbsolute(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p) || p.length > 1024) {
        return res.status(400).json({ error: 'profiles_dir must be an absolute path without ".." (max 1024 chars)' });
      }
      const resolved = path.resolve(p);
      if (resolved !== getProfilesRootDir()) {
        const busy = createProfileQueries(db).getAll().some((pr) => pr.status === 'running' || pr.status === 'starting');
        if (busy) {
          return res.status(409).json({ error: 'Нельзя изменить папку профилей, пока есть запущенные профили. Остановите их и повторите.', code: 'PROFILES_RUNNING' });
        }
        try {
          fs.mkdirSync(resolved, { recursive: true });
        } catch (err) {
          return res.status(400).json({ error: `Не удалось создать папку профилей: ${err.message}` });
        }
        configQueries.set('profiles_dir', resolved);
      }
    }
  }

  // cloakbrowser_path: путь к исполняемому файлу браузера (chrome.exe).
  // Пустое значение = сброс на автоопределение. Неизменное значение — no-op.
  if (cloakbrowser_path !== undefined) {
    if (cloakbrowser_path === null || String(cloakbrowser_path).trim() === '') {
      configQueries.delete('cloakbrowser_path');
    } else {
      const p = String(cloakbrowser_path).trim();
      if (!path.isAbsolute(p) || p.length > 1024) {
        return res.status(400).json({ error: 'cloakbrowser_path must be an absolute path (max 1024 chars)' });
      }
      const resolved = path.resolve(p);
      const current = (configQueries.get('cloakbrowser_path') || '').trim();
      if (!current || resolved !== path.resolve(current)) {
        let isFile = false;
        try { isFile = fs.statSync(resolved).isFile(); } catch (_e) { /* файл недоступен */ }
        if (!isFile) {
          return res.status(400).json({ error: 'cloakbrowser_path must point to an existing browser executable file (chrome.exe)' });
        }
        configQueries.set('cloakbrowser_path', resolved);
      }
    }
  }

  // Дефолты создания (ТЗ-6): применяются только к новым сущностям
  const defaultLimits = [
    ['default_run_parallel_limit', default_run_parallel_limit, 20, 'default_run_parallel_limit must be integer 1..20'],
    ['default_schedule_parallel_limit', default_schedule_parallel_limit, 20, 'default_schedule_parallel_limit must be integer 1..20'],
    ['default_schedule_max_attempts', default_schedule_max_attempts, 5, 'default_schedule_max_attempts must be integer 1..5'],
    ['default_retry_parallel_limit', default_retry_parallel_limit, 20, 'default_retry_parallel_limit must be integer 1..20'],
  ];
  for (const [key, raw, max, errMsg] of defaultLimits) {
    if (raw === undefined) continue;
    const n = parseInt(raw, 10);
    if (!Number.isInteger(n) || n < 1 || n > max) {
      return res.status(400).json({ error: errMsg });
    }
    configQueries.set(key, String(n));
  }

  // --- Telegram-уведомления (ТЗ-4) ---
  // Токен в ответах и логах не возвращается: GET отдаёт только telegramHasToken.
  const telegramTouched = telegram_enabled !== undefined
    || telegram_bot_token !== undefined
    || telegram_chat_ids !== undefined;
  let telegramEnabledStored = null;
  if (telegram_enabled !== undefined) {
    if (telegram_enabled === true || telegram_enabled === 1 || telegram_enabled === '1' || telegram_enabled === 'true') {
      telegramEnabledStored = '1';
    } else if (telegram_enabled === false || telegram_enabled === 0 || telegram_enabled === '0' || telegram_enabled === 'false') {
      telegramEnabledStored = '0';
    } else {
      return res.status(400).json({ error: 'telegram_enabled must be 0/1 or boolean' });
    }
    configQueries.set('telegram_enabled', telegramEnabledStored);
  }

  if (telegram_bot_token !== undefined) {
    if (telegram_bot_token === null || telegram_bot_token === '') {
      configQueries.delete('telegram_bot_token');
    } else if (typeof telegram_bot_token !== 'string' || !/^\d+:[\w-]+$/.test(telegram_bot_token.trim())) {
      return res.status(400).json({ error: 'telegram_bot_token must match <digits>:<token>' });
    } else {
      configQueries.set('telegram_bot_token', telegram_bot_token.trim());
    }
  }

  if (telegram_chat_ids !== undefined) {
    if (!Array.isArray(telegram_chat_ids)) {
      return res.status(400).json({ error: 'telegram_chat_ids must be an array of chat ids' });
    }
    const normalized = telegram_chat_ids.map((v) => String(v).trim());
    if (normalized.some((v) => !/^-?\d+$/.test(v))) {
      return res.status(400).json({ error: 'telegram_chat_ids must contain numeric chat ids' });
    }
    configQueries.set('telegram_chat_ids', JSON.stringify(normalized));
  }

  logger.info({ stAuto0Path, pythonPath, parallelLimit: newLimit, telegramEnabled: telegramEnabledStored, telegramChatIds: Array.isArray(telegram_chat_ids) ? telegram_chat_ids.length : null }, 'Настройки автоматизации сохранены');

  // Настройки Telegram применяются без перезапуска Core: перечитываем конфиг
  // и перезапускаем long polling (при выключении/удалении токена — тихий стоп).
  if (telegramTouched) {
    try {
      require('../notify/telegram').reload();
    } catch (_e) { /* ignore */ }
  }

  res.json({ status: 'success', syncResult: { added: 0, removed: 0, total: 0 } });
});

// --- CloakBrowser Version ---

const { detectVersionFromCache, getCloakBrowserVersion, DEFAULT_VERSION } = require('../core/cloakbrowser-version');

router.get('/cloakbrowser-version', (req, res) => {
  const db = getDatabase();
  const configQueries = createSystemConfigQueries(db);

  const manual = configQueries.get('cloakbrowser_version') || '';
  const detected = detectVersionFromCache();
  const current = getCloakBrowserVersion((key) => configQueries.get(key));

  res.json({
    manual,
    detected,
    current,
    default: DEFAULT_VERSION,
  });
});

router.put('/cloakbrowser-version', (req, res) => {
  const db = getDatabase();
  const configQueries = createSystemConfigQueries(db);

  const { version } = req.body;

  if (version && !/^\d+\.\d+\.\d+/.test(version)) {
    return res.status(400).json({ error: 'Невалидный формат версии. Ожидается: major.minor.patch (например 146.0.7680)' });
  }

  if (version) {
    configQueries.set('cloakbrowser_version', version);
  } else {
    configQueries.delete('cloakbrowser_version');
  }

  const current = getCloakBrowserVersion((key) => configQueries.get(key));
  logger.info({ version: current }, 'CloakBrowser version updated');

  res.json({ status: 'success', version: current });
});

// ─── Бэкапы БД (ТЗ-12 шаг 4) ───────────────────────────────────────────────
const backup = require('../backup');

router.get('/backups', (req, res) => {
  res.json({ backups: backup.listBackups() });
});

router.post('/backups/create', async (req, res) => {
  const db = getDatabase();
  const backupPath = await backup.performBackup(db);
  const st = fs.statSync(backupPath);
  res.json({ name: path.basename(backupPath), bytes: st.size, mtime: st.mtime.toISOString() });
});

router.post('/backups/restore', async (req, res) => {
  const { filePath } = req.body || {};
  if (!filePath || typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    return res.status(400).json({ error: 'Укажите абсолютный filePath к файлу бэкапа' });
  }
  const check = backup.validateBackupCandidate(filePath);
  if (!check.ok) {
    return res.status(400).json({ error: `Бэкап невалиден: ${check.error}` });
  }
  const db = getDatabase();
  const runningProfiles = createProfileQueries(db).getAll()
    .some((p) => p.status === 'running' || p.status === 'starting');
  const activeRuns = db.prepare("SELECT COUNT(*) AS c FROM runs WHERE status = 'running'").get().c > 0;
  if (runningProfiles || activeRuns) {
    return res.status(409).json({ error: 'Восстановление запрещено при запущенных профилях или активных прогонах' });
  }
  const result = await backup.stageRestore(filePath, db);
  res.json(result);
});

router.get('/backups/restore-status', (req, res) => {
  res.json({ result: backup.getRestoreStatus() });
});

// ─── Переключение папки данных — датасеты (ТЗ-18) ───────────────────────────
// Guard для смены активного датасета: переключение = перезапуск ядра на другую
// папку, поэтому пока есть запущенные профили или активные прогоны — нельзя
// (иначе осиротеют процессы браузеров и задачи). Логика зеркалит guard
// восстановления БД выше.
router.get('/dataset/switchable', (req, res) => {
  const db = getDatabase();
  const runningProfiles = createProfileQueries(db).getAll()
    .some((p) => p.status === 'running' || p.status === 'starting');
  if (runningProfiles) {
    return res.status(409).json({
      switchable: false,
      error: 'Нельзя переключить папку данных, пока есть запущенные профили. Остановите их и повторите.',
      code: 'PROFILES_RUNNING',
    });
  }
  const activeRuns = db.prepare("SELECT COUNT(*) AS c FROM runs WHERE status = 'running'").get().c > 0;
  if (activeRuns) {
    return res.status(409).json({
      switchable: false,
      error: 'Нельзя переключить папку данных, пока идут прогоны. Дождитесь завершения и повторите.',
      code: 'RUNS_RUNNING',
    });
  }
  res.json({ switchable: true });
});

module.exports = router;
