import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname ?? '.', '../..');
function read(rel) {
  return readFileSync(resolve(root, rel), 'utf-8');
}

const mainPath = 'gui/src/main/index.js';
const preloadPath = 'gui/src/preload/index.js';
const findBarPath = 'gui/src/renderer/components/FindBar.vue';
const appPath = 'gui/src/renderer/App.vue';

describe('ТЗ-14 шаг 1: поиск Ctrl+F на страницах GUI', () => {
  it('main: Ctrl+F перехватывается в before-input-event с preventDefault', () => {
    const main = read(mainPath);
    expect(main).toMatch(/before-input-event/);
    const i = main.indexOf("key === 'f'");
    expect(i).toBeGreaterThan(-1);
    const seg = main.slice(i, i + 400);
    expect(seg).toContain('event.preventDefault()');
    expect(seg).toContain('find-in-page:open');
  });

  it('main: обработчики findInPage/stopFindInPage и событие found-in-page', () => {
    const main = read(mainPath);
    expect(main).toContain("ipcMain.handle('find-in-page:find'");
    expect(main).toContain('mainWindow.webContents.findInPage(');
    expect(main).toContain("ipcMain.handle('find-in-page:stop'");
    expect(main).toContain("stopFindInPage('clearSelection')");
    expect(main).toContain("mainWindow.webContents.on('found-in-page'");
    expect(main).toContain("webContents.send('find-in-page:result'");
  });

  it('preload: каналы в ALLOWED_INVOKE и API-методы экспортированы', () => {
    const preload = read(preloadPath);
    expect(preload).toContain("'find-in-page:find'");
    expect(preload).toContain("'find-in-page:stop'");
    expect(preload).toContain('findInPage:');
    expect(preload).toContain('stopFindInPage:');
    expect(preload).toContain('onFindInPageOpen:');
    expect(preload).toContain('onFindInPageResult:');
  });

  it('FindBar: подписки на события main и вызовы findInPage/stopFindInPage', () => {
    const bar = read(findBarPath);
    expect(bar).toContain('onFindInPageOpen');
    expect(bar).toContain('onFindInPageResult');
    expect(bar).toContain('window.electronAPI?.findInPage?.');
    expect(bar).toContain('window.electronAPI?.stopFindInPage?.');
    expect(bar).toContain('findNext');
    expect(bar).toContain('forward');
  });

  it('FindBar: навигация Enter/Shift+Enter/Esc и счётчик', () => {
    const bar = read(findBarPath);
    expect(bar).toMatch(/@keydown\.enter\.exact\.prevent/);
    expect(bar).toMatch(/@keydown\.enter\.shift\.exact\.prevent/);
    expect(bar).toMatch(/@keydown\.esc\.prevent/);
    expect(bar).toContain("t('find.matches'");
    expect(bar).toContain("t('find.placeholder'");
    expect(bar).toMatch(/activeMatch/);
    expect(bar).toMatch(/matches/);
  });

  it('FindBar: подсветка снимается при закрытии и при смене маршрута', () => {
    const bar = read(findBarPath);
    expect(bar).toMatch(/watch\(open,/);
    expect(bar).toMatch(/route\.fullPath/);
    expect(bar).toMatch(/stopFind\(\)/);
  });

  it('App.vue монтирует FindBar глобально на уровне приложения', () => {
    const app = read(appPath);
    expect(app).toContain("import FindBar from './components/FindBar.vue';");
    expect(app).toContain('<FindBar />');
  });

  it('i18n: ключи find есть во всех трёх локалях', () => {
    for (const lng of ['ru', 'en', 'zh']) {
      const json = JSON.parse(read(`gui/src/renderer/i18n/${lng}.json`));
      expect(json.find, `missing "find" namespace in ${lng}.json`).toBeTruthy();
      for (const key of ['placeholder', 'matches', 'prev', 'next', 'close']) {
        expect(json.find[key], `missing find.${key} in ${lng}.json`).toBeTruthy();
      }
    }
  });
});
