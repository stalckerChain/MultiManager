const net = require('net');
const path = require('path');
const fs = require('fs');
const { createTokenHandler } = require('./core-token-handler');
const datasets = require('./datasets');

let coreProcess = null;
// Процесс, остановленный вручную (stopCore): его exit не должен триггерить
// автоперезапуск (выход из приложения, core:restart, переключение датасета).
let stoppingChild = null;
let restartAttempts = 0;
let restartTimer = null;
// Автоперезапуск core (TASK 1.13.1, баг 3): раньше неожиданный exit только
// логировался и обнулял coreProcess — GUI оставался без бэкенда (Network Error
// на Runs) до ручной перезагрузки. Backoff 1s/2s/4s, максимум 3 попытки,
// сброс счётчика после успешного получения токена.
const MAX_RESTART_ATTEMPTS = 3;
const RESTART_BASE_DELAY_MS = 1000;
let corePort = 3000;
// Инфо о папке данных последнего fork'а (ТЗ-18): активный датасет, missingPath
// если папка пропала — рендерер показывает предупреждение.
let lastDataDirInfo = null;

const tokenHandler = createTokenHandler();
tokenHandler.setLogger(log);

const isDev = !require('electron').app.isPackaged;

const CORE_PATH = isDev
  ? path.join(__dirname, '..', '..', '..', 'src', 'index.js')
  : path.join(require('electron').app.getPath('exe'), '..', 'resources', 'backend', 'index.js');

function log(level, ...args) {
  const ts = new Date().toISOString();
  const msg = `[${ts}] [CORE-MANAGER] [${level}] ${args.join(' ')}`;
  console.log(msg);
  try {
    const LOG_DIR = path.join(require('electron').app.getPath('userData'), 'logs');
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const LOG_FILE = path.join(LOG_DIR, `app-${new Date().toISOString().slice(0, 10)}.log`);
    fs.appendFileSync(LOG_FILE, msg + '\n');
  } catch (e) {}
}

log('INFO', 'CORE_PATH:', CORE_PATH);
log('INFO', 'CORE_PATH exists:', fs.existsSync(CORE_PATH));
log('INFO', 'isDev:', isDev);

function checkPort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(port, '127.0.0.1', () => {
      server.close(() => resolve(true));
    });
    server.on('error', () => resolve(false));
  });
}

async function findFreePort(start = 3000, end = 3100) {
  for (let port = start; port <= end; port++) {
    if (await checkPort(port)) {
      return port;
    }
  }
  throw new Error(`Нет свободных портов в диапазоне ${start}-${end}`);
}

async function startCore() {
  restartAttempts = 0;
  corePort = await findFreePort();
  await startCoreProcess();
  return corePort;
}

function waitForToken(timeout = 15000) {
  return tokenHandler.waitForToken(timeout);
}

function onTokenReceived(token) {
  tokenHandler.onTokenReceived(token);
}

function startCoreProcess() {
  const { fork } = require('child_process');
  const userData = require('electron').app.getPath('userData');
  // Ручной старт/рестарт отменяет отложенный автоперезапуск, иначе был бы
  // второй fork поверх ещё живого (или уже перезапущенного) процесса.
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  // ТЗ-18: активный датасет из реестра (datasets.json в домашней папке).
  // Читается при КАЖДОМ fork'е — смена реестра подхватывается рестартом
  // (core:restart). Папка активного датасета пропала → фолбэк на домашнюю
  // + missingPath для предупреждения в GUI.
  const reg = datasets.readRegistry(userData);
  const resolved = datasets.resolveActiveDataDir(userData, reg);
  lastDataDirInfo = {
    home: userData,
    active: reg.active,
    activePath: resolved.dir,
    missingPath: resolved.missingPath,
    datasets: reg.datasets,
  };
  log('INFO', 'startCore: forking', isDev ? '(dev)' : '(packaged)', CORE_PATH);
  log('INFO', 'MULTIMANAGER_DATA_DIR:', resolved.dir);
  if (resolved.missingPath) {
    log('WARN', 'dataset folder missing, fallback to home:', resolved.missingPath);
  }

  const forkEnv = { ...process.env, PORT: corePort, MULTIMANAGER_DATA_DIR: resolved.dir };

  if (!isDev) {
    const asarNodeModules = path.join(
      require('electron').app.getPath('exe'), '..', 'resources', 'app.asar', 'node_modules'
    );
    forkEnv.NODE_PATH = asarNodeModules;
    log('INFO', 'NODE_PATH:', asarNodeModules);
  }

  const child = fork(CORE_PATH, [], {
    env: forkEnv,
    stdio: 'pipe',
  });
  coreProcess = child;

  child.stdout.on('data', (data) => {
    log('CORE-STDOUT', data.toString().trim());
  });

  child.stderr.on('data', (data) => {
    log('CORE-STDERR', data.toString().trim());
  });

  child.on('message', (msg) => {
    if (msg && msg.type === 'api-token') {
      onTokenReceived(msg.token);
    }
  });

  child.on('error', (err) => {
    log('ERROR', 'Core process error:', err.message);
  });

  child.on('exit', (code, signal) => {
    log('INFO', `Core process exited with code ${code}, signal ${signal}`);
    // Поздний exit старого процесса не должен обнулять уже новый (core:restart
    // = stopCore → startCore, exit приходит асинхронно).
    if (coreProcess === child) coreProcess = null;
    if (stoppingChild === child) {
      // Остановлено вручную — не перезапускаем.
      stoppingChild = null;
      return;
    }
    scheduleCoreRestart(code, signal);
  });

  return waitForToken().then((token) => {
    // Успешный старт — автоперезапуски больше не нужны.
    restartAttempts = 0;
    return token;
  });
}

function scheduleCoreRestart(code, signal) {
  if (restartAttempts >= MAX_RESTART_ATTEMPTS) {
    log('ERROR', `Core exited unexpectedly ${restartAttempts} times (last: code ${code}, signal ${signal}) — restart limit reached, manual restart required`);
    return;
  }
  restartAttempts += 1;
  const delay = RESTART_BASE_DELAY_MS * 2 ** (restartAttempts - 1);
  log('WARN', `Core exited unexpectedly (code ${code}, signal ${signal}); auto-restart ${restartAttempts}/${MAX_RESTART_ATTEMPTS} in ${delay}ms`);
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startCoreProcess()
      .then(() => log('INFO', 'Core auto-restart succeeded'))
      .catch((err) => log('ERROR', 'Core auto-restart failed:', err && err.message ? err.message : String(err)));
  }, delay);
}

function stopCore() {
  if (coreProcess) {
    log('INFO', 'stopCore: stopping');
    stoppingChild = coreProcess;
    if (coreProcess.kill) {
      coreProcess.kill();
    }
    coreProcess = null;
  }
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  tokenHandler.reset();
}

function getCorePort() {
  return corePort;
}

function getCoreToken() {
  return tokenHandler.getCoreToken();
}

function onTokenChange(listener) {
  tokenHandler.onTokenChange(listener);
}

// ТЗ-18: инфо об активном датасете для IPC datasets:getInfo.
function getDataDirInfo() {
  return lastDataDirInfo;
}

module.exports = { startCore, stopCore, getCorePort, getCoreToken, onTokenChange, getDataDirInfo };
