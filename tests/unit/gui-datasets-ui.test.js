import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? '.', '../..');
function read(rel) {
  return readFileSync(resolve(root, rel), 'utf-8');
}

const i18n = (loc) => `gui/src/renderer/i18n/${loc}.json`;

describe('ТЗ-18: вкладка «Данные» в Settings', () => {
  const settings = read('gui/src/renderer/views/Settings.vue');

  it('есть tab-pane key=data с заголовком settings.tabs.data', () => {
    expect(settings).toContain('<a-tab-pane key="data" :tab="t(\'settings.tabs.data\')">');
    expect(settings).toContain("SETTINGS_TABS.includes(route.query.tab)");
  });

  it('alert недостающей папки + список датасетов с radio-переключением', () => {
    expect(settings).toContain('v-if="datasetsInfo && datasetsInfo.missingPath"');
    expect(settings).toContain('v-for="row in datasetRows"');
    expect(settings).toContain('@click="requestDatasetSwitch(row)"');
    expect(settings).toContain("t('settings.data.defaultName')");
    expect(settings).toContain('row.id !== \'default\'');
  });

  it('переключение: confirm → guard через Core → datasets:select → reload', () => {
    const i = settings.indexOf('async function requestDatasetSwitch');
    expect(i).toBeGreaterThan(-1);
    const seg = settings.slice(i, i + 1600);
    expect(seg).toContain("client.get('/api/settings/dataset/switchable')");
    expect(seg).toContain('window.electronAPI.datasetsSelect(row.id)');
    expect(seg).toContain('window.location.reload()');
  });

  it('добавление/создание/переименование/удаление идут через IPC datasets:*', () => {
    expect(settings).toContain('window.electronAPI.datasetsAdd()');
    expect(settings).toContain('window.electronAPI.datasetsCreate()');
    expect(settings).toContain('window.electronAPI.datasetsRename(renameTargetId, renameName.value)');
    expect(settings).toContain('window.electronAPI.datasetsRemove(row.id)');
  });

  it('onMounted подтягивает datasetsInfo', () => {
    expect(settings).toContain('fetchDatasetsInfo();');
  });
});

describe('ТЗ-18: предупреждение о пропавшей папке (App.vue)', () => {
  const app = read('gui/src/renderer/App.vue');

  it('warnMissingDataset вызывается при старте и ведёт в настройки', () => {
    expect(app).toContain('function warnMissingDataset()');
    expect(app).toContain('warnMissingDataset();');
    expect(app).toContain('window.electronAPI.datasetsInfo()');
    expect(app).toContain("if (!info || !info.missingPath) return;");
    expect(app).toContain("router.push({ path: '/settings', query: { tab: 'data' } })");
    expect(app).toContain("t('settings.data.missingGlobal'");
  });
});

describe('ТЗ-18: main-процесс и preload', () => {
  const main = read('gui/src/main/index.js');
  const preload = read('gui/src/preload/index.js');
  const coreManager = read('gui/src/main/core-manager.js');

  it('core-manager резолвит папку через реестр при каждом fork', () => {
    expect(coreManager).toContain('datasets.readRegistry(userData)');
    expect(coreManager).toContain('datasets.resolveActiveDataDir(userData, reg)');
    expect(coreManager).toContain('MULTIMANAGER_DATA_DIR: resolved.dir');
    expect(coreManager).toContain('if (resolved.missingPath)');
  });

  it('IPC datasets:* зарегистрированы, select перезапускает Core', () => {
    for (const ch of ['datasets:getInfo', 'datasets:add', 'datasets:create',
      'datasets:rename', 'datasets:remove', 'datasets:select']) {
      expect(main).toContain(`ipcMain.handle('${ch}'`);
    }
    const i = main.indexOf("ipcMain.handle('datasets:select'");
    const seg = main.slice(i, i + 700);
    expect(seg).toContain('setActive');
    expect(seg).toContain('stopCore();');
    expect(seg).toContain('await startCore();');
  });

  it('backup:save-as читает бэкапы активного датасета, а не userData', () => {
    const i = main.indexOf("ipcMain.handle('backup:save-as'");
    const seg = main.slice(i, i + 900);
    expect(seg).toContain('resolveActiveDataDir');
    expect(seg).toContain("path.join(activeDataDir, 'backups', fileName)");
    expect(seg).not.toContain("path.join(app.getPath('userData'), 'backups'");
  });

  it('preload открывает каналы и обёртки datasets*', () => {
    for (const ch of ['datasets:getInfo', 'datasets:add', 'datasets:create',
      'datasets:rename', 'datasets:remove', 'datasets:select']) {
      expect(preload).toContain(`'${ch}'`);
    }
    for (const fn of ['datasetsInfo', 'datasetsAdd', 'datasetsCreate',
      'datasetsRename', 'datasetsRemove', 'datasetsSelect']) {
      expect(preload).toContain(`${fn}:`);
    }
  });
});

describe('ТЗ-18: i18n ru/en/zh полные', () => {
  const keys = ['title', 'help', 'defaultName', 'active', 'add', 'create', 'added',
    'rename', 'renamePlaceholder', 'renamed', 'removeTitle', 'removeWarning', 'removed',
    'switchTitle', 'switchWarning', 'missingTitle', 'missingDesc', 'missingGlobal', 'goSettings'];

  for (const loc of ['ru', 'en', 'zh']) {
    it(`${loc}: settings.tabs.data и settings.data.*`, () => {
      const json = JSON.parse(read(i18n(loc)));
      expect(json.settings.tabs.data).toBeTruthy();
      for (const k of keys) {
        expect(json.settings.data[k], `missing ${loc}/settings.data.${k}`).toBeTruthy();
      }
    });
  }
});
