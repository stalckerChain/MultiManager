const { app, ipcMain } = require('electron');
const { execFile, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

function log(level, ...args) {
  const ts = new Date().toISOString();
  const msg = `[${ts}] [BROWSER-MANAGER] [${level}] ${args.join(' ')}`;
  console.log(msg);
  try {
    const LOG_DIR = path.join(app.getPath('userData'), 'logs');
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const LOG_FILE = path.join(LOG_DIR, `app-${new Date().toISOString().slice(0, 10)}.log`);
    fs.appendFileSync(LOG_FILE, msg + '\n');
  } catch (e) {}
}

const NODE_PATH = process.execPath;

// ТЗ-12 шаг 5: Electron-бинарник должен исполнять CLI как чистый Node.
// Без ELECTRON_RUN_AS_NODE spawn открывает второй экземпляр приложения,
// который умирает на single-instance lock — установка «молча не работает».
function buildCliEnv(baseEnv) {
  return { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' };
}

function getCloakBrowserCli() {
  const candidates = [
    path.join(process.resourcesPath, 'app.asar', 'node_modules', 'cloakbrowser', 'dist', 'cli.js'),
    path.join(__dirname, '..', '..', 'node_modules', 'cloakbrowser', 'dist', 'cli.js'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function getCloakBrowserBinary() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const cacheDir = path.join(home, '.cloakbrowser');
  if (!fs.existsSync(cacheDir)) return null;

  const versions = fs.readdirSync(cacheDir)
    .filter(d => d.startsWith('chromium-'))
    .sort()
    .reverse();

  for (const ver of versions) {
    const binName = process.platform === 'win32' ? 'chrome.exe' : 'chrome';
    const bin = path.join(cacheDir, ver, binName);
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

let cachedBrowserPath = null;

async function getBrowserPath() {
  if (cachedBrowserPath && fs.existsSync(cachedBrowserPath)) {
    return cachedBrowserPath;
  }

  const bin = getCloakBrowserBinary();
  if (bin) {
    cachedBrowserPath = bin;
    log('INFO', 'CloakBrowser found at:', bin);
    return bin;
  }

  return null;
}

async function runCloakBrowserCli(args, timeout = 15000) {
  const cliPath = getCloakBrowserCli();
  if (!cliPath) throw new Error('cloakbrowser CLI not found');

  return new Promise((resolve, reject) => {
    const child = spawn(NODE_PATH, [cliPath, ...args], {
      timeout,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: buildCliEnv({ ...process.env, PATH: `${path.dirname(NODE_PATH)};${process.env.PATH || ''}` }),
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });

    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || `Exit code ${code}`));
    });

    child.on('error', reject);
  });
}

async function installBrowser(mainWindow) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:install-start');
    }

    log('INFO', 'Installing CloakBrowser...');
    const { stdout } = await runCloakBrowserCli(['install'], 300000);
    log('INFO', 'CloakBrowser installed:', stdout);

    cachedBrowserPath = null;
    const binPath = await getBrowserPath();

    if (!binPath) {
      // CLI завершился, но бинарник не найден — это НЕ успех (ТЗ-12 шаг 5).
      const msg = 'CloakBrowser CLI завершился, но браузер не найден в ~/.cloakbrowser. Подробности в логе приложения.';
      log('ERROR', msg, 'stdout:', stdout);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('browser:install-complete', { success: false, error: msg });
      }
      return null;
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:install-complete', { success: true, path: binPath });
    }

    return binPath;
  } catch (e) {
    log('ERROR', 'CloakBrowser install failed:', e.message);

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('browser:install-complete', { success: false, error: e.message });
    }

    return null;
  }
}

// Диагностика (ТЗ-12 шаг 5): системные node/npm нужны только для ручного
// npx-пути; встроенный установщик работает без них (Electron as Node).
async function getDiagnostics() {
  const { exec } = require('child_process');
  const execAsync = promisify(exec);
  async function probe(cmd) {
    try {
      const { stdout } = await execAsync(cmd, { timeout: 10000, windowsHide: true });
      return { installed: true, version: stdout.trim().split('\n')[0] };
    } catch (_e) {
      return { installed: false };
    }
  }
  const node = await probe('node --version');
  const npm = await probe('npm --version');
  const cliPath = getCloakBrowserCli();
  const cli = { found: Boolean(cliPath), path: cliPath || null };
  if (cliPath) {
    try {
      const { stdout } = await runCloakBrowserCli(['info', '--quick', '--json'], 20000);
      try { cli.info = JSON.parse(stdout); } catch (_e) { cli.infoRaw = stdout.slice(0, 2000); }
    } catch (err) {
      cli.error = err.message;
    }
  }
  const binPath = await getBrowserPath();
  const versionMatch = binPath && binPath.match(/chromium-([\d.]+)/);
  return {
    node,
    npm,
    cli,
    browser: { installed: Boolean(binPath), path: binPath || null, version: versionMatch ? versionMatch[1] : null },
  };
}

function setupBrowserManager(mainWindow) {
  ipcMain.handle('browser:check', async () => {
    const browserPath = await getBrowserPath();
    return { installed: browserPath !== null, path: browserPath };
  });

  ipcMain.handle('browser:install', async () => {
    return await installBrowser(mainWindow);
  });

  ipcMain.handle('browser:path', async () => {
    return await getBrowserPath();
  });

  ipcMain.handle('browser:diagnostics', async () => {
    return await getDiagnostics();
  });

  getBrowserPath().then(p => {
    log('INFO', 'Browser manager initialized, path:', p || 'NOT FOUND');
  });
}

module.exports = { setupBrowserManager, getBrowserPath, buildCliEnv, getDiagnostics };
