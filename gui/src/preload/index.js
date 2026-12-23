const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_INVOKE = new Set([
  'get-port',
  'get-port-and-token',
  'quit-app',
  'hooks:start',
  'hooks:stop',
  'dialog:select-folder',
  'dialog:select-file',
  'dialog:select-zip',
  'pty:start',
  'pty:stop',
  'browser:check',
  'browser:install',
  'browser:path',
  'browser:diagnostics',
  'app:set-zoom',
  'app:get-zoom',
  'find-in-page:find',
  'find-in-page:stop',
  'backup:save-as',
  'open-file',
  'export:save-text',
  'core:restart',
  // Датасеты: переключаемая папка данных (ТЗ-18)
  'datasets:getInfo',
  'datasets:add',
  'datasets:create',
  'datasets:rename',
  'datasets:remove',
  'datasets:select',
]);

contextBridge.exposeInMainWorld('electronAPI', {
  getPort: () => ipcRenderer.invoke('get-port'),
  getPortAndToken: () => ipcRenderer.invoke('get-port-and-token'),
  quitApp: () => ipcRenderer.invoke('quit-app'),
  hooksStart: () => ipcRenderer.invoke('hooks:start'),
  hooksStop: () => ipcRenderer.invoke('hooks:stop'),
  selectFolder: () => ipcRenderer.invoke('dialog:select-folder'),
  selectFile: (filters) => ipcRenderer.invoke('dialog:select-file', filters),
  selectZip: () => ipcRenderer.invoke('dialog:select-zip'),
  onNavigate: (callback) => ipcRenderer.on('navigate', (event, route) => callback(route)),
  onApiTokenChanged: (callback) => {
    const handler = (event, token) => callback(token);
    ipcRenderer.on('api-token-changed', handler);
    return () => ipcRenderer.removeListener('api-token-changed', handler);
  },
  invoke: (channel, ...args) => {
    if (!ALLOWED_INVOKE.has(channel)) {
      console.warn(`[Preload] Blocked invoke for unlisted channel: ${channel}`);
      return Promise.reject(new Error(`Channel ${channel} is not allowed`));
    }
    if (channel === 'pty:start') {
      if (!args[0] || typeof args[0] !== 'string' || args[0].length > 4096) {
        return Promise.reject(new Error('Invalid file path'));
      }
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  onBrowserInstallStart: (callback) => ipcRenderer.on('browser:install-start', () => callback()),
  onBrowserInstallComplete: (callback) => ipcRenderer.on('browser:install-complete', (event, data) => callback(data)),

  setZoom: (factor) => ipcRenderer.invoke('app:set-zoom', factor),
  getZoom: () => ipcRenderer.invoke('app:get-zoom'),
  backupSaveAs: (fileName) => ipcRenderer.invoke('backup:save-as', fileName),
  // Открыть файл лога системным приложением (ТЗ-14 шаг 4)
  openFile: (filePath) => {
    if (!filePath || typeof filePath !== 'string' || filePath.length > 4096) {
      return Promise.reject(new Error('Invalid file path'));
    }
    return ipcRenderer.invoke('open-file', filePath);
  },
  // Сохранение текстового отчёта через диалог Electron (ТЗ-14 шаг 4)
  exportSaveText: (fileName, content) => ipcRenderer.invoke('export:save-text', fileName, content),
  coreRestart: () => ipcRenderer.invoke('core:restart'),

  // Датасеты: переключаемая папка данных (ТЗ-18)
  datasetsInfo: () => ipcRenderer.invoke('datasets:getInfo'),
  datasetsAdd: () => ipcRenderer.invoke('datasets:add'),
  datasetsCreate: () => ipcRenderer.invoke('datasets:create'),
  datasetsRename: (id, name) => ipcRenderer.invoke('datasets:rename', id, name),
  datasetsRemove: (id) => ipcRenderer.invoke('datasets:remove', id),
  datasetsSelect: (id) => ipcRenderer.invoke('datasets:select', id),
  onZoomChanged: (callback) => {
    const handler = (event, factor) => callback(factor);
    ipcRenderer.on('app:zoom-changed', handler);
    return () => ipcRenderer.removeListener('app:zoom-changed', handler);
  },

  // Поиск по странице GUI (ТЗ-14 шаг 1): Ctrl+F → панель FindBar.
  findInPage: (text, opts) => ipcRenderer.invoke('find-in-page:find', { text, ...(opts || {}) }),
  stopFindInPage: () => ipcRenderer.invoke('find-in-page:stop'),
  onFindInPageOpen: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('find-in-page:open', handler);
    return () => ipcRenderer.removeListener('find-in-page:open', handler);
  },
  onFindInPageResult: (callback) => {
    const handler = (event, result) => callback(result);
    ipcRenderer.on('find-in-page:result', handler);
    return () => ipcRenderer.removeListener('find-in-page:result', handler);
  },

  ptyStart: (filePath) => {
    if (!filePath || typeof filePath !== 'string' || filePath.length > 4096) {
      return Promise.reject(new Error('Invalid file path'));
    }
    return ipcRenderer.invoke('pty:start', filePath);
  },
  ptyStop: () => ipcRenderer.invoke('pty:stop'),
  onPtyData: (callback) => {
    const handler = (event, data) => callback(data);
    ipcRenderer.on('pty:data', handler);
    return () => ipcRenderer.removeListener('pty:data', handler);
  },
  onPtyError: (callback) => {
    const handler = (event, error) => callback(error);
    ipcRenderer.on('pty:error', handler);
    return () => ipcRenderer.removeListener('pty:error', handler);
  },
});
