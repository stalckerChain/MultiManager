// ТЗ-18: реестр датасетов (переключаемая папка данных).
//
// Реестр — JSON datasets.json в ДОМАШНЕЙ папке (Electron userData): она
// существует всегда и читается GUI-процессом до старта Core, поэтому реестр
// не может жить в БД датасета (курица-яйцо: до открытия любого app.db).
// `active: 'default'` → сама домашняя папка — текущее поведение без изменений.
//
// Модуль чистый (только fs/path, без require electron) — тестируется из vitest
// как app-data-dir.js. Все функции не бросают исключений на битых данных.

const fs = require('fs');
const path = require('path');

const REGISTRY_FILE = 'datasets.json';
const DEFAULT_ID = 'default';
const REGISTRY_VERSION = 1;
const NAME_LIMIT = 100;

function registryPath(homeDir) {
  return path.join(homeDir, REGISTRY_FILE);
}

function defaultRegistry() {
  return { version: REGISTRY_VERSION, active: DEFAULT_ID, datasets: [] };
}

function isExistingDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch (_e) {
    return false;
  }
}

// Ключ для сравнения путей: resolve + регистр не важен на Windows.
function pathKey(p) {
  const resolved = path.resolve(String(p));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizeDataset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const dsPath = typeof raw.path === 'string' ? raw.path.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!id || id === DEFAULT_ID) return null;
  if (!dsPath || !path.isAbsolute(dsPath)) return null;
  if (!name || name.length > NAME_LIMIT) return null;
  return {
    id,
    name,
    path: dsPath,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
  };
}

function readRegistry(homeDir) {
  let raw;
  try {
    raw = fs.readFileSync(registryPath(homeDir), 'utf-8');
  } catch (_e) {
    return defaultRegistry();
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_e) {
    return defaultRegistry();
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.datasets)) {
    return defaultRegistry();
  }
  const datasets = parsed.datasets.map(sanitizeDataset).filter(Boolean);
  const active = typeof parsed.active === 'string'
    && (parsed.active === DEFAULT_ID || datasets.some((d) => d.id === parsed.active))
    ? parsed.active
    : DEFAULT_ID;
  return { version: REGISTRY_VERSION, active, datasets };
}

// Атомарная запись: tmp + rename, чтобы процесс не увидел полфайл.
function writeRegistry(homeDir, reg) {
  const data = {
    version: REGISTRY_VERSION,
    active: reg && reg.active ? reg.active : DEFAULT_ID,
    datasets: Array.isArray(reg && reg.datasets)
      ? reg.datasets.map(sanitizeDataset).filter(Boolean)
      : [],
  };
  fs.mkdirSync(homeDir, { recursive: true });
  const target = registryPath(homeDir);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  fs.renameSync(tmp, target);
  return data;
}

// Активный каталог данных. Папка датасета пропала/битый реестр → фолбэк на
// домашний каталог + missingPath (GUI покажет предупреждение).
function resolveActiveDataDir(homeDir, reg) {
  if (!reg || !reg.active || reg.active === DEFAULT_ID) {
    return { dir: homeDir, missingPath: null };
  }
  const ds = (reg.datasets || []).find((d) => d.id === reg.active);
  if (!ds) return { dir: homeDir, missingPath: null };
  if (!isExistingDir(ds.path)) return { dir: homeDir, missingPath: ds.path };
  return { dir: ds.path, missingPath: null };
}

function newId() {
  return `ds_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// Добавление датасета. opts.homeDir — чтобы не добавить домашнюю папку
// как «дубль дефолта». Существующий каталог с app.db — валидный сценарий
// («принёс данные с другого компа»), папка просто попадает в список.
function addDataset(reg, entry, opts = {}) {
  const dsPath = entry && typeof entry.path === 'string' ? entry.path.trim() : '';
  if (!dsPath || !path.isAbsolute(dsPath)) {
    return { ok: false, error: 'Путь должен быть абсолютным' };
  }
  if (!isExistingDir(dsPath)) {
    return { ok: false, error: 'Папка не существует' };
  }
  if (opts.homeDir && pathKey(dsPath) === pathKey(opts.homeDir)) {
    return { ok: false, error: 'Это домашняя папка — она уже в списке как «По умолчанию»' };
  }
  const datasets = Array.isArray(reg.datasets) ? reg.datasets.slice() : [];
  if (datasets.some((d) => pathKey(d.path) === pathKey(dsPath))) {
    return { ok: false, error: 'Эта папка уже добавлена' };
  }
  let name = entry.name && String(entry.name).trim();
  if (name && name.length > NAME_LIMIT) name = name.slice(0, NAME_LIMIT);
  if (!name) name = path.basename(dsPath) || dsPath;
  datasets.push({
    id: newId(),
    name,
    path: dsPath,
    createdAt: new Date().toISOString(),
  });
  return { ok: true, reg: { ...reg, datasets } };
}

function renameDataset(reg, id, name) {
  if (id === DEFAULT_ID) return { ok: false, error: 'Дефолтный датасет нельзя переименовать' };
  const trimmed = String(name == null ? '' : name).trim();
  if (!trimmed) return { ok: false, error: 'Имя не может быть пустым' };
  if (trimmed.length > NAME_LIMIT) return { ok: false, error: `Имя длиннее ${NAME_LIMIT} символов` };
  const datasets = (reg.datasets || []).map((d) => (d.id === id ? { ...d, name: trimmed } : d));
  if (!datasets.some((d) => d.id === id)) return { ok: false, error: 'Датасет не найден' };
  return { ok: true, reg: { ...reg, datasets } };
}

// Удаление ТОЛЬКО из реестра (файлы не трогаем). Активный убрать нельзя —
// сначала переключиться на другой.
function removeDataset(reg, id) {
  if (id === DEFAULT_ID) return { ok: false, error: 'Дефолтный датасет нельзя удалить' };
  if (reg.active === id) {
    return { ok: false, error: 'Нельзя удалить активный датасет — сначала переключитесь на другой' };
  }
  const datasets = (reg.datasets || []).filter((d) => d.id !== id);
  if (datasets.length === (reg.datasets || []).length) {
    return { ok: false, error: 'Датасет не найден' };
  }
  return { ok: true, reg: { ...reg, datasets } };
}

function setActive(reg, id) {
  if (id === DEFAULT_ID) return { ok: true, reg: { ...reg, active: DEFAULT_ID } };
  if (!(reg.datasets || []).some((d) => d.id === id)) {
    return { ok: false, error: 'Датасет не найден' };
  }
  return { ok: true, reg: { ...reg, active: id } };
}

module.exports = {
  REGISTRY_FILE,
  REGISTRY_VERSION,
  DEFAULT_ID,
  registryPath,
  defaultRegistry,
  readRegistry,
  writeRegistry,
  resolveActiveDataDir,
  addDataset,
  renameDataset,
  removeDataset,
  setActive,
};
