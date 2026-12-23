const { app, BrowserWindow, ipcMain, Tray, Menu, nativeTheme, dialog, shell } = require('electron');
const path = require('path');
const { canonicalUserData } = require('./app-data-dir');
app.setPath('userData', canonicalUserData(app));
const fs = require('fs');
const http = require('http');
const { startCore, stopCore, getCorePort, getCoreToken, onTokenChange } = require('./core-manager');
const datasetsMod = require('./datasets');
const { createTray } = require('./tray');
const { setupBrowserManager } = require('./browser-manager');
const { activateMainWindow } = require('./main-window-utils');
const keyboardHooks = require('./keyboard-hooks');
const pty = require('./pty');

let appVersion = '0.0.0';
try {
  const pkgPath = path.join(__dirname, '..', '..', 'package.json');
  if (fs.existsSync(pkgPath)) {
    appVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version;
  } else {
    appVersion = app.getVersion();
  }
} catch {
  appVersion = app.getVersion();
}

let mainWindow = null;
let tray = null;
let offTokenChange = null;

const isDev = !app.isPackaged;

const LOG_DIR = path.join(app.getPath('userData'), 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const LOG_FILE = path.join(LOG_DIR, `app-${new Date().toISOString().slice(0, 10)}.log`);

function log(level, ...args) {
  const ts = new Date().toISOString();
  const msg = `[${ts}] [${level}] ${args.join(' ')}`;
  console.log(msg);
  try { fs.appendFileSync(LOG_FILE, msg + '\n'); } catch (e) {}
}

log('INFO', '=== MultiManager started ===');
log('INFO', 'isDev:', isDev, 'isPackaged:', app.isPackaged);
log('INFO', 'appPath:', app.getAppPath());
log('INFO', 'userData:', app.getPath('userData'));
log('INFO', 'exePath:', process.execPath);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  log('INFO', 'Another MultiManager instance is already running. Quitting this instance.');
  app.quit();
}

app.on('second-instance', () => {
  log('INFO', 'second-instance: activating main window');
  activateMainWindow(mainWindow);
});

async function gracefulShutdown() {
  const port = getCorePort();
  const token = getCoreToken();
  log('INFO', 'gracefulShutdown: stopping browsers on port', port);

  return new Promise((resolve) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/browser/shutdown',
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      timeout: 15000,
    }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        log('INFO', 'gracefulShutdown: response', body);
        stopCore();
        resolve();
      });
    });

    req.on('error', (err) => {
      log('ERROR', 'gracefulShutdown: error', err.message);
      stopCore();
      resolve();
    });

    req.on('timeout', () => {
      log('ERROR', 'gracefulShutdown: timeout, force stopping');
      req.destroy();
      stopCore();
      resolve();
    });

    req.end();
  });
}

async function createWindow() {
  log('INFO', 'createWindow: starting core...');
  let port;
  try {
    port = await startCore();
    log('INFO', 'createWindow: core started on port', port);
  } catch (err) {
    log('ERROR', 'createWindow: core failed:', err.message);
    port = 3000;
  }
  const token = getCoreToken();
  log('INFO', 'createWindow: token ready');

  if (offTokenChange) offTokenChange();
  offTokenChange = onTokenChange((newToken) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('api-token-changed', newToken);
    }
  });

  const windowTitle = isDev ? `MultiManager v${appVersion} (dev)` : `MultiManager v${appVersion}`;
const iconPath = path.join(__dirname, '..', '..', 'resources', 'icon.ico');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.multimanager.gui');
}

  mainWindow = new BrowserWindow({
    icon: iconPath,
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0f172a',
    title: windowTitle,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: 'hiddenInset',
    show: false,
  });

  log('INFO', 'createWindow: BrowserWindow created');

  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isDev && url.startsWith('http://localhost:5173')) return;
    event.preventDefault();
    shell.openExternal(url).catch(() => {});
  });

  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (isDev && url.startsWith('http://localhost:5173')) return;
    event.preventDefault();
  });

  mainWindow.webContents.on('console-message', (e, level, msg, line, sourceId) => {
    const levels = ['verbose', 'info', 'warning', 'error'];
    log('RENDERER', `[${levels[level] || level}] ${msg} (${sourceId}:${line})`);
  });

  mainWindow.webContents.on('did-fail-load', (e, errorCode, errorDescription, validatedURL) => {
    log('ERROR', 'createWindow: failed to load:', errorCode, errorDescription, validatedURL);
  });

  mainWindow.webContents.on('crashed', () => {
    log('ERROR', 'createWindow: renderer crashed!');
  });

  mainWindow.once('ready-to-show', () => {
    log('INFO', 'createWindow: ready-to-show');
    mainWindow.show();
  });

  mainWindow.on('close', (e) => {
    log('INFO', 'window close event');
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  const distPath = path.join(__dirname, '..', '..', 'dist', 'index.html');
  log('INFO', 'createWindow: loading file:', distPath);
  log('INFO', 'createWindow: file exists:', fs.existsSync(distPath));

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(distPath);
  }

  ipcMain.handle('get-port', () => getCorePort());
  ipcMain.handle('get-token', () => getCoreToken());
  ipcMain.handle('get-port-and-token', () => ({ port: getCorePort(), token: getCoreToken() }));

  // Масштаб GUI (ТЗ-12 шаг 1): зум всего renderer, 50–200%.
  // На браузерные профили не влияет — только окно MultiManager.
  const clampZoomMain = (f) => {
    const n = Number(f);
    if (!Number.isFinite(n)) return 1;
    return Math.min(2, Math.max(0.5, Math.round(n * 100) / 100));
  };
  const applyZoom = (factor) => {
    const z = clampZoomMain(factor);
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.setZoomFactor(z);
      mainWindow.webContents.send('app:zoom-changed', z);
    }
    return z;
  };
  ipcMain.handle('app:set-zoom', (_event, factor) => applyZoom(factor));
  ipcMain.handle('app:get-zoom', () => (
    mainWindow && !mainWindow.webContents.isDestroyed() ? mainWindow.webContents.getZoomFactor() : 1
  ));
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.control || input.alt || input.meta || input.shift) return;
    const key = input.key;
    if (key === '=' || key === '+') {
      event.preventDefault();
      applyZoom(mainWindow.webContents.getZoomFactor() + 0.1);
    } else if (key === '-' || key === '_') {
      event.preventDefault();
      applyZoom(mainWindow.webContents.getZoomFactor() - 0.1);
    } else if (key === '0') {
      event.preventDefault();
      applyZoom(1);
    } else if (key === 'f' || key === 'F') {
      // Поиск по странице GUI (ТЗ-14 шаг 1): Ctrl+F → панель поиска в renderer.
      event.preventDefault();
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('find-in-page:open');
      }
    }
  });

  // Поиск по странице (ТЗ-14 шаг 1): findInPage/stopFindInPage + счётчик совпадений.
  ipcMain.handle('find-in-page:find', (_event, opts) => {
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return null;
    const text = typeof opts?.text === 'string' ? opts.text : '';
    if (!text) return null;
    return mainWindow.webContents.findInPage(text, {
      forward: opts?.forward !== false,
      findNext: Boolean(opts?.findNext),
      matchCase: false,
    });
  });
  ipcMain.handle('find-in-page:stop', () => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.stopFindInPage('clearSelection');
    }
  });
  mainWindow.webContents.on('found-in-page', (_e, result) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('find-in-page:result', {
        requestId: result.requestId,
        activeMatch: result.activeMatch,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    }
  });

  ipcMain.handle('quit-app', async () => {
    app.isQuitting = true;
    await gracefulShutdown();
    app.quit();
  });

  ipcMain.handle('hooks:start', () => {
    log('INFO', 'hooks:start IPC received');
    try {
      keyboardHooks.start(getCorePort(), getCoreToken());
      log('INFO', 'hooks:start completed');
    } catch (err) {
      log('ERROR', 'hooks:start failed:', err.message, err.stack);
    }
  });
  ipcMain.handle('hooks:stop', () => {
    log('INFO', 'hooks:stop IPC received');
    try {
      keyboardHooks.stop();
    } catch (err) {
      log('ERROR', 'hooks:stop failed:', err.message);
    }
  });

  ipcMain.handle('dialog:select-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'],
      title: 'Select Extension Folder',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:select-file', async (event, filters) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      title: 'Select File',
      filters: filters || [],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:select-zip', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'ZIP files', extensions: ['zip', 'crx'] }],
      title: 'Select Extension Archive',
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // Бэкапы БД (ТЗ-12 шаг 4): save-dialog + копирование файла бэкапа.
  ipcMain.handle('backup:save-as', async (_event, fileName) => {
    if (typeof fileName !== 'string' || !/^app_[\w.-]+\.db$/.test(fileName)) {
      throw new Error('Invalid backup file name');
    }
    // ТЗ-18: бэкапы лежат в папке АКТИВНОГО датасета (не всегда userData).
    const activeDataDir = datasetsMod.resolveActiveDataDir(
      app.getPath('userData'),
      datasetsMod.readRegistry(app.getPath('userData'))
    ).dir;
    const src = path.join(activeDataDir, 'backups', fileName);
    if (!fs.existsSync(src)) throw new Error('Backup file not found');
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save database backup',
      defaultPath: fileName,
      filters: [{ name: 'SQLite database', extensions: ['db'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    fs.copyFileSync(src, result.filePath);
    return { saved: true, path: result.filePath };
  });

  // Контролируемый рестарт Core (для восстановления БД): stop → start.
  ipcMain.handle('core:restart', async () => {
    log('INFO', 'core:restart requested');
    stopCore();
    const port = await startCore();
    return { port, token: getCoreToken() };
  });

  // ─── Датасеты: переключаемая папка данных (ТЗ-18) ─────────────────────────
  // Реестр — datasets.json в домашней папке (userData); читается при каждом
  // fork Core, поэтому переключение = запись реестра + core:restart.

  function datasetsInfo() {
    const home = app.getPath('userData');
    const reg = datasetsMod.readRegistry(home);
    const resolved = datasetsMod.resolveActiveDataDir(home, reg);
    return {
      home,
      active: reg.active,
      activePath: resolved.dir,
      missingPath: resolved.missingPath,
      datasets: reg.datasets,
    };
  }

  async function pickDataFolder(createNew) {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: createNew ? 'Create or select a new data folder' : 'Select a data folder',
      properties: createNew ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  }

  function mutateRegistry(fn) {
    const home = app.getPath('userData');
    const reg = datasetsMod.readRegistry(home);
    const res = fn(reg);
    if (res.ok) datasetsMod.writeRegistry(home, res.reg);
    return res;
  }

  ipcMain.handle('datasets:getInfo', () => datasetsInfo());

  ipcMain.handle('datasets:add', async () => {
    const dir = await pickDataFolder(false);
    if (!dir) return { ok: false, canceled: true };
    const res = mutateRegistry((reg) => datasetsMod.addDataset(reg, { path: dir }, { homeDir: app.getPath('userData') }));
    return res.ok ? { ok: true, info: datasetsInfo() } : { ok: false, error: res.error };
  });

  ipcMain.handle('datasets:create', async () => {
    const dir = await pickDataFolder(true);
    if (!dir) return { ok: false, canceled: true };
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (err) {
      return { ok: false, error: `Не удалось создать папку: ${err.message}` };
    }
    const res = mutateRegistry((reg) => datasetsMod.addDataset(reg, { path: dir }, { homeDir: app.getPath('userData') }));
    return res.ok ? { ok: true, info: datasetsInfo() } : { ok: false, error: res.error };
  });

  ipcMain.handle('datasets:rename', (_event, id, name) => {
    const res = mutateRegistry((reg) => datasetsMod.renameDataset(reg, id, name));
    return res.ok ? { ok: true, info: datasetsInfo() } : { ok: false, error: res.error };
  });

  ipcMain.handle('datasets:remove', (_event, id) => {
    const res = mutateRegistry((reg) => datasetsMod.removeDataset(reg, id));
    return res.ok ? { ok: true, info: datasetsInfo() } : { ok: false, error: res.error };
  });

  // Переключение: запись реестра → перезапуск Core (новый fork берёт env из
  // реестра) → рендерер перезагружается сам (новый port/token/данные).
  // Guard (профили/раны) рендерер вызывает ДО этого вызова.
  ipcMain.handle('datasets:select', async (_event, id) => {
    const res = mutateRegistry((reg) => datasetsMod.setActive(reg, id));
    if (!res.ok) return { ok: false, error: res.error };
    log('INFO', 'datasets:select → restarting core on', datasetsInfo().activePath);
    stopCore();
    const port = await startCore();
    return { ok: true, port, token: getCoreToken(), info: datasetsInfo() };
  });

  // Открытие файла системным приложением (ТЗ-14 шаг 4): «Открыть лог»
  // в AutomationRuns/AutomationHistory.
  ipcMain.handle('open-file', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !filePath || filePath.length > 4096) {
      throw new Error('Invalid file path');
    }
    if (!path.isAbsolute(filePath)) {
      throw new Error('Invalid file path');
    }
    if (!fs.existsSync(filePath)) {
      throw new Error('File not found');
    }
    const err = await shell.openPath(filePath);
    if (err) throw new Error(err);
    return { ok: true };
  });

  // Экспорт отчёта ранса (ТЗ-14 шаг 4): save-dialog + запись текста в .txt.
  ipcMain.handle('export:save-text', async (_event, fileName, content) => {
    if (typeof fileName !== 'string' || typeof content !== 'string') {
      throw new Error('Invalid export payload');
    }
    if (!/^[\w.\- ()[\]]{1,120}\.txt$/i.test(fileName)) {
      throw new Error('Invalid file name');
    }
    if (content.length > 512 * 1024 * 1024) {
      throw new Error('Export too large');
    }
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save run report',
      defaultPath: fileName,
      filters: [{ name: 'Text file', extensions: ['txt'] }],
    });
    if (result.canceled || !result.filePath) return { saved: false };
    fs.writeFileSync(result.filePath, content, 'utf8');
    return { saved: true, path: result.filePath };
  });

  tray = createTray(mainWindow, async () => {
    app.isQuitting = true;
    await gracefulShutdown();
    app.quit();
  });

  setupBrowserManager(mainWindow);
  pty.init(mainWindow);
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) {
    log('INFO', 'Skipping window creation: not the primary instance.');
    return;
  }
  return createWindow();
}).catch(err => {
  log('ERROR', 'app.whenReady failed:', err.message, err.stack);
});

app.on('window-all-closed', () => {
  log('INFO', 'window-all-closed');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow) {
    mainWindow.show();
  }
});

app.on('before-quit', async () => {
  log('INFO', 'before-quit');
  app.isQuitting = true;
  keyboardHooks.stop();
  if (mainWindow) {
    await gracefulShutdown();
  }
});

process.on('uncaughtException', (err) => {
  log('ERROR', 'uncaughtException:', err.message, err.stack);
});

process.on('unhandledRejection', (reason) => {
  log('ERROR', 'unhandledRejection:', reason?.message || reason);
});
