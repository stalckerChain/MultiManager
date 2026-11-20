// Windows-only WinAPI helpers через koffi (ТЗ-11 шаг 4).
//
// Назначение: раскладка/фокусировка/перечисление окон без per-window PowerShell
// (каждый spawn с Add-Type стоил ~0.5–1.5 с). Lazy-load: при недоступности
// koffi/user32 isAvailable() = false, вызывающий код падает обратно на
// существующий PowerShell-путь.
//
// Синхронный FFI может кратковременно блокировать event loop, если окно-цель
// зависло (MoveWindow шлёт сообщения синхронно) — приемлемо для операций
// управления окнами; зафиксировано в TS.md.
const { logger } = require('../logger');

let funcs = null;
let loadFailed = false;
let loaderOverride = null;

// Тестовый шов: подмена загрузчика koffi (по образцу setProfileTabsForTesting).
function setLoaderForTesting(fn) {
  loaderOverride = fn || null;
  funcs = null;
  loadFailed = false;
}

function load() {
  if (funcs || loadFailed) return funcs;
  if (process.platform !== 'win32') {
    loadFailed = true;
    return null;
  }
  try {
    const koffi = loaderOverride ? loaderOverride() : require('koffi');
    const user32 = koffi.load('user32.dll');
    const EnumWindowsProc = koffi.proto('MM_EnumWindowsProc', 'bool', ['uintptr', 'int64']);
    funcs = {
      koffi,
      EnumWindowsProc,
      MoveWindow: user32.func('MoveWindow', 'bool', ['uintptr', 'int', 'int', 'int', 'int', 'bool']),
      SetForegroundWindow: user32.func('SetForegroundWindow', 'bool', ['uintptr']),
      IsWindowVisible: user32.func('IsWindowVisible', 'bool', ['uintptr']),
      GetWindowTextLengthW: user32.func('GetWindowTextLengthW', 'int', ['uintptr']),
      GetWindowTextW: user32.func('GetWindowTextW', 'int', ['uintptr', 'void*', 'int']),
      GetWindowThreadProcessId: user32.func('GetWindowThreadProcessId', 'uint32', ['uintptr', 'void*']),
      GetWindowRect: user32.func('GetWindowRect', 'bool', ['uintptr', 'void*']),
      EnumWindows: user32.func('EnumWindows', 'bool', [koffi.pointer(EnumWindowsProc), 'int64']),
      SystemParametersInfoW: user32.func('SystemParametersInfoW', 'bool', ['uint', 'uint', 'void*', 'uint']),
    };
    return funcs;
  } catch (err) {
    loadFailed = true;
    logger.warn({ err: err.message }, 'win-window: koffi/user32 недоступен, fallback на PowerShell');
    return null;
  }
}

function isAvailable() {
  return Boolean(load());
}

function readRect(buf) {
  const left = buf.readInt32LE(0);
  const top = buf.readInt32LE(4);
  const right = buf.readInt32LE(8);
  const bottom = buf.readInt32LE(12);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function readTitle(f, hwnd, len) {
  const buf = Buffer.alloc((len + 1) * 2);
  const n = f.GetWindowTextW(hwnd, buf, len + 1);
  return buf.toString('utf16le', 0, Math.max(0, n) * 2);
}

// Те же фильтры crash-диалогов, что в WIN_GET_WINDOWS_PS.
function isCrashDialogTitle(title) {
  const lower = title.toLowerCase();
  return lower.includes('restore') || lower.includes('восстановить')
    || lower.includes('crashed') || lower.includes('не заверш')
    || lower.includes('некорректно');
}

// Батч-перемещение окон. list: [{ handle, x, y, width, height }].
// Возвращает количество успешных MoveWindow.
function moveWindows(list) {
  const f = load();
  if (!f) throw new Error('win-window unavailable');
  let moved = 0;
  for (const w of list) {
    const handle = parseInt(w.handle, 10);
    if (!handle) continue;
    if (f.MoveWindow(handle, w.x, w.y, w.width, w.height, true)) moved++;
  }
  return moved;
}

function focusWindow(handle) {
  const f = load();
  if (!f) throw new Error('win-window unavailable');
  const h = parseInt(handle, 10);
  if (!h) return false;
  return Boolean(f.SetForegroundWindow(h));
}

// WorkingArea primary-монитора (taskbar-aware), как System.Windows.Forms.Screen.
function getWorkingArea() {
  const f = load();
  if (!f) throw new Error('win-window unavailable');
  const buf = Buffer.alloc(16);
  const SPI_GETWORKAREA = 0x30;
  if (!f.SystemParametersInfoW(SPI_GETWORKAREA, 0, buf, 0)) {
    throw new Error('SystemParametersInfoW(SPI_GETWORKAREA) failed');
  }
  const r = readRect(buf);
  if (!r.width || !r.height) throw new Error('empty working area');
  return r;
}

// Перечисление видимых окон с фильтрами как в WIN_GET_WINDOWS_PS:
// заголовок непустой; совпадение по PID (targetPids) либо эвристика по заголовку
// (cloak/chrome/chromium/multimanager) при pidOnly=false; crash-диалоги и окна
// меньше 300x200 пропускаются; дедупликация по handle.
// Результат: [{ id, pid, windowTitle, x, y, width, height }] (id/pid — строки).
function enumWindowsByPids(pids, { pidOnly = false } = {}) {
  const f = load();
  if (!f) throw new Error('win-window unavailable');
  const targetPids = new Set(
    (pids || []).map((p) => Number(p)).filter((n) => Number.isFinite(n) && n > 0)
  );
  const results = [];
  const seen = new Set();
  const cb = f.koffi.register((hwnd, _lparam) => {
    try {
      if (!f.IsWindowVisible(hwnd)) return true;
      const len = f.GetWindowTextLengthW(hwnd);
      if (len <= 0) return true;
      const pidBuf = Buffer.alloc(4);
      f.GetWindowThreadProcessId(hwnd, pidBuf);
      const pid = pidBuf.readUInt32LE(0);
      const title = readTitle(f, hwnd, len);
      let isMatch = false;
      if (targetPids.size > 0 && targetPids.has(pid)) {
        isMatch = true;
      } else if (!pidOnly) {
        const lower = title.toLowerCase();
        if (lower.includes('cloak') || lower.includes('chrome')
          || lower.includes('chromium') || lower.includes('multimanager')) {
          isMatch = true;
        }
      }
      if (!isMatch) return true;
      if (isCrashDialogTitle(title)) return true;
      const rectBuf = Buffer.alloc(16);
      if (!f.GetWindowRect(hwnd, rectBuf)) return true;
      const r = readRect(rectBuf);
      if (r.width < 300 || r.height < 200) return true;
      const handle = String(hwnd);
      if (seen.has(handle)) return true;
      seen.add(handle);
      results.push({ id: handle, pid: String(pid), windowTitle: title, x: r.x, y: r.y, width: r.width, height: r.height });
    } catch (_e) { /* окно пропускается при ошибке чтения */ }
    return true;
  }, f.koffi.pointer(f.EnumWindowsProc));
  try {
    f.EnumWindows(cb, 0);
  } finally {
    try { f.koffi.unregister(cb); } catch (_e) { /* ignore */ }
  }
  return results;
}

module.exports = {
  isAvailable,
  moveWindows,
  focusWindow,
  getWorkingArea,
  enumWindowsByPids,
  setLoaderForTesting,
};
