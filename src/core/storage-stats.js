/**
 * Обслуживание хранилища профилей (ТЗ-12 шаг 2):
 * - фоновый скан размеров (пересчёт только по кнопке, прогресс, отмена);
 * - очистка кэшей группы A (одиночная и массовая, тоже фон с отменой).
 *
 * Группа A — регенерируемые кэши Chromium. Данные сессий/авторизации
 * (Cookies, Local Storage, IndexedDB, Login Data, расширения и т.п.)
 * не трогаются НИКОГДА — их нет в списке и быть не должно.
 *
 * Удаление ограничено подкаталогами BrowserData конкретного профиля;
 * symlink/junction не пересекаются (lstat-guard), traversal исключён
 * константным списком относительных путей.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { logger } = require('../logger');
const { getProfilesRootDir, getBrowserDataDir } = require('./profile-path');

// Пути от BrowserData/. Единый источник для одиночного и массового клина.
const CACHE_DIRS_GROUP_A = [
  'Default/Cache',
  'Default/Code Cache',
  'Default/GPUCache',
  'Default/DawnGraphiteCache',
  'Default/DawnWebGPUCache',
  'GrShaderCache',
  'ShaderCache',
  'GraphiteDawnCache',
  'BrowserMetrics',
  'Crashpad',
];

const YIELD_EVERY_FILES = 2000;

/**
 * Рекурсивный размер каталога. Итеративный обход (без рекурсии стека),
 * yield через setImmediate каждые N файлов — event loop не блокируется
 * на сотнях тысяч мелких файлов. Symlink пропускаются. Ошибки доступа
 * к отдельным файлам не роняют обход.
 */
async function walkDirSize(dir, shouldCancel = () => false) {
  let bytes = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length > 0) {
    if (shouldCancel()) break;
    const cur = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch (_e) {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          const st = await fsp.stat(full);
          bytes += st.size;
          files += 1;
          if (files % YIELD_EVERY_FILES === 0) {
            await new Promise((resolve) => setImmediate(resolve));
            if (shouldCancel()) break;
          }
        }
      } catch (_e) { /* файл исчез/недоступен — пропускаем */ }
    }
  }
  return { bytes, files };
}

// ─── Скан размеров ──────────────────────────────────────────────────────────

let scan = idleScan();
let scanCancel = false;
let scanPromise = null;

function idleScan() {
  return {
    status: 'idle',
    progress: { done: 0, total: 0, bytes: 0, files: 0, current: null },
    result: null,
    error: null,
    startedAt: null,
    finishedAt: null,
  };
}

/**
 * Запуск скана. opts.root — переопределение корня (тесты), opts.profiles —
 * строки профилей для сопоставления имя каталога → профиль.
 * Возвращает { alreadyRunning, promise } — promise для тестов/ожидания.
 */
function startScan(opts = {}) {
  if (scan.status === 'running') {
    return { alreadyRunning: true, promise: scanPromise };
  }
  const root = opts.root ? path.resolve(opts.root) : getProfilesRootDir();
  const profiles = Array.isArray(opts.profiles) ? opts.profiles : [];
  scanCancel = false;
  scan = idleScan();
  scan.status = 'running';
  scan.startedAt = new Date().toISOString();
  scanPromise = runScan(root, profiles)
    .catch((err) => {
      scan.status = 'error';
      scan.error = err.message;
      logger.error({ err: err.message }, 'storage-scan failed');
    })
    .finally(() => {
      scan.finishedAt = new Date().toISOString();
    });
  return { alreadyRunning: false, promise: scanPromise };
}

async function runScan(root, profiles) {
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Не удалось прочитать корень профилей ${root}: ${err.message}`);
  }
  const dirs = entries.filter((e) => e.isDirectory() && !e.isSymbolicLink());
  scan.progress.total = dirs.length;
  const byId = new Map(profiles.map((p) => [p.id, p]));
  const results = [];
  let totalBytes = 0;
  let totalFiles = 0;
  for (const d of dirs) {
    if (scanCancel) {
      scan.status = 'stopped';
      break;
    }
    scan.progress.current = d.name;
    const full = path.join(root, d.name);
    const { bytes, files } = await walkDirSize(full, () => scanCancel);
    const prof = byId.get(d.name);
    results.push({
      name: d.name,
      path: full,
      bytes,
      files,
      profileId: prof ? prof.id : null,
      profileName: prof ? prof.name : null,
    });
    totalBytes += bytes;
    totalFiles += files;
    scan.progress.done += 1;
    scan.progress.bytes = totalBytes;
    scan.progress.files = totalFiles;
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (scan.status !== 'stopped') scan.status = 'done';
  scan.result = {
    scannedAt: new Date().toISOString(),
    root,
    totalBytes,
    totalFiles,
    entries: results,
    stopped: scan.status === 'stopped',
  };
}

function stopScan() {
  if (scan.status === 'running') scanCancel = true;
  return getScanState();
}

function getScanState() {
  return scan;
}

// ─── Очистка кэшей ──────────────────────────────────────────────────────────

let clean = idleClean();
let cleanCancel = false;
let cleanPromise = null;

function idleClean() {
  return {
    status: 'idle',
    progress: { done: 0, total: 0 },
    results: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  };
}

/**
 * Очистка группы A у одного профиля. browserDataDir — каталог BrowserData
 * (уважает индивидуальный profile_path через getBrowserDataDir на уровне API).
 * Возвращает { freedBytes, removed }.
 */
async function cleanProfileCaches(browserDataDir) {
  const base = path.resolve(browserDataDir);
  let freedBytes = 0;
  const removed = [];
  for (const rel of CACHE_DIRS_GROUP_A) {
    const target = path.resolve(base, rel);
    if (!target.startsWith(base + path.sep)) continue;
    try {
      const st = await fsp.lstat(target);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
      const { bytes } = await walkDirSize(target);
      await fsp.rm(target, { recursive: true, force: true });
      freedBytes += bytes;
      removed.push(rel);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn({ dir: target, err: err.message }, 'cache clean: пропуск каталога');
      }
    }
  }
  return { freedBytes, removed };
}

/**
 * Массовая очистка. profiles — строки профилей (id, name, status, profile_path).
 * Running/starting пропускаются с причиной; ошибка одного не роняет остальные.
 */
function startClean(profiles) {
  if (clean.status === 'running') {
    return { alreadyRunning: true, promise: cleanPromise };
  }
  cleanCancel = false;
  clean = idleClean();
  clean.status = 'running';
  clean.progress.total = profiles.length;
  clean.startedAt = new Date().toISOString();
  cleanPromise = runClean(profiles)
    .catch((err) => {
      clean.status = 'error';
      clean.error = err.message;
      logger.error({ err: err.message }, 'cache-clean failed');
    })
    .finally(() => {
      clean.finishedAt = new Date().toISOString();
    });
  return { alreadyRunning: false, promise: cleanPromise };
}

async function runClean(profiles) {
  for (const p of profiles) {
    if (cleanCancel) {
      clean.status = 'stopped';
      break;
    }
    if (p.status !== 'stopped') {
      clean.results.push({
        profileId: p.id,
        name: p.name,
        status: 'skipped',
        reason: 'profile_running',
      });
    } else {
      try {
        const dir = getBrowserDataDir(p);
        const { freedBytes } = await cleanProfileCaches(dir);
        clean.results.push({
          profileId: p.id,
          name: p.name,
          status: 'cleaned',
          freedBytes,
        });
      } catch (err) {
        clean.results.push({
          profileId: p.id,
          name: p.name,
          status: 'error',
          reason: err.message,
        });
      }
    }
    clean.progress.done += 1;
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (clean.status !== 'stopped') clean.status = 'done';
}

function stopClean() {
  if (clean.status === 'running') cleanCancel = true;
  return getCleanState();
}

function getCleanState() {
  return clean;
}

function resetStorageOpsForTests() {
  scanCancel = true;
  cleanCancel = true;
  scan = idleScan();
  clean = idleClean();
  scanPromise = null;
  cleanPromise = null;
}

module.exports = {
  CACHE_DIRS_GROUP_A,
  walkDirSize,
  startScan,
  stopScan,
  getScanState,
  cleanProfileCaches,
  startClean,
  stopClean,
  getCleanState,
  resetStorageOpsForTests,
};
