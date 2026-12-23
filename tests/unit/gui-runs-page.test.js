import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? '.', '../..');
function read(rel) {
  return readFileSync(resolve(root, rel), 'utf-8');
}

const runsPath = 'gui/src/renderer/views/AutomationRuns.vue';
const preloadPath = 'gui/src/preload/index.js';
const mainPath = 'gui/src/main/index.js';

describe('ТЗ-14 шаг 4: страница рансов — запуск, экспорт, лог ошибки', () => {
  describe('кнопка «Запустить» профиля', () => {
    it('кнопка в Actions вызывает handleStartProfile с защитой от повтора', () => {
      const vue = read(runsPath);
      expect(vue).toContain('handleStartProfile(run, group)');
      expect(vue).toMatch(/startingProfiles\.value\[profileId\] = true/);
      expect(vue).toMatch(/startingProfiles\.value\[profileId\] = false/);
      expect(vue).toContain(':loading="startingProfiles[group.profileId]"');
    });

    it('409 от конфликта — предупреждение, не ошибка', () => {
      const vue = read(runsPath);
      const i = vue.indexOf('async function handleStartProfile');
      expect(i).toBeGreaterThan(-1);
      const seg = vue.slice(i, i + 1200);
      expect(seg).toContain('409');
      expect(seg).toMatch(/message\.warning/);
    });
  });

  describe('квадрат задачи и модалка ошибки', () => {
    it('клик по квадрату всегда открывает openTaskError; openLog — только кнопка в модалке', () => {
      const vue = read(runsPath);
      const openCalls = vue.match(/@click="openTaskError\(run\.id, proj, profileKey\)"/g) || [];
      expect(openCalls.length).toBeGreaterThanOrEqual(2);
      // openLog остаётся только кнопкой «Открыть лог» внутри модалки ошибки
      const logClicks = vue.match(/@click="openLog\(/g) || [];
      expect(logClicks.length).toBe(1);
    });

    it('модалка: body-style с resize, кнопка «Копировать», состояния загрузки/отсутствия лога', () => {
      const vue = read(runsPath);
      expect(vue).toMatch(/body-style="\{[^}]*resize:\s*'both'/);
      expect(vue).toContain("t('automation.taskError.copy')");
      expect(vue).toContain('copyTaskError');
      expect(vue).toContain("t('automation.taskError.loading')");
      expect(vue).toContain("t('automation.taskError.logMissing')");
      expect(vue).toContain("t('automation.taskError.copied')");
      expect(vue).toContain("t('automation.taskError.copyError')");
    });

    it('при пустом error_message подтягивается лог через GET task log', () => {
      const vue = read(runsPath);
      expect(vue).toMatch(/tasks\/\$\{[^}]+\}\/log/);
      expect(vue).toContain('logLoading');
    });

    it('открытие лога — async с catch (openFile не должен ронять обработчик)', () => {
      const vue = read(runsPath);
      expect(vue).toMatch(/async function openLog\(/);
      const i = vue.indexOf('async function openLog');
      const seg = vue.slice(i, i + 600);
      expect(seg).toContain('openFile');
      expect(seg).toContain('catch');
    });
  });

  describe('экспорт отчёта', () => {
    it('кнопка «Отчёт» с DownloadOutlined вызывает handleExportReport', () => {
      const vue = read(runsPath);
      expect(vue).toContain('DownloadOutlined');
      expect(vue).toContain('handleExportReport(run)');
      expect(vue).toContain(':loading="exportingId === run.id"');
    });

    it('сохранение через exportSaveText, имя файла санитизируется', () => {
      const vue = read(runsPath);
      expect(vue).toContain('exportSaveText');
      expect(vue).toMatch(/function sanitizeReportFileName\(/);
      expect(vue).toMatch(/sanitizeReportFileName\(run\.name\)\}\.txt/);
    });
  });

  describe('IPC open-file / export:save-text', () => {
    it('preload: каналы в ALLOWED_INVOKE и API-методы экспортированы', () => {
      const preload = read(preloadPath);
      expect(preload).toContain("'open-file'");
      expect(preload).toContain("'export:save-text'");
      expect(preload).toContain('openFile:');
      expect(preload).toContain('exportSaveText:');
    });

    it('main: хендлеры shell.openPath (абсолютный путь) и диалог сохранения', () => {
      const main = read(mainPath);
      expect(main).toContain("ipcMain.handle('open-file'");
      expect(main).toContain('shell.openPath(');
      expect(main).toContain("ipcMain.handle('export:save-text'");
      expect(main).toMatch(/showSaveDialog|dialog\.showSaveDialog/);
    });
  });

  describe('i18n: ключи шага 4 во всех локалях', () => {
    it('automation: startProfile, exportReport, openLogFailed, taskError.*', () => {
      for (const lng of ['ru', 'en', 'zh']) {
        const json = JSON.parse(read(`gui/src/renderer/i18n/${lng}.json`));
        const a = json.automation;
        expect(a, `missing "automation" in ${lng}.json`).toBeTruthy();
        for (const key of ['startProfile', 'profileStarted', 'profileAlreadyRunning', 'exportReport', 'reportSaved', 'openLogFailed']) {
          expect(a[key], `missing automation.${key} in ${lng}.json`).toBeTruthy();
        }
        for (const key of ['copy', 'copied', 'copyError', 'loading', 'logMissing']) {
          expect(a.taskError?.[key], `missing automation.taskError.${key} in ${lng}.json`).toBeTruthy();
        }
      }
    });
  });
});
