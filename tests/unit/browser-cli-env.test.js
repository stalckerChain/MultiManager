import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// browser-manager требует electron на верхнем уровне — в unit-среде не
// импортируется. Проверяем инварианты фикса на уровне исходника (паттерн
// TZ-11 sync-speedup тестов) + чистую логику env через выделенный фрагмент.
const src = fs.readFileSync(
  path.resolve(__dirname, '../../gui/src/main/browser-manager.js'),
  'utf8'
);

describe('CloakBrowser CLI fix (ТЗ-12 шаг 5)', () => {
  it('spawn CLI идёт с ELECTRON_RUN_AS_NODE=1 через buildCliEnv', () => {
    expect(src).toContain("ELECTRON_RUN_AS_NODE: '1'");
    expect(src).toContain('function buildCliEnv(baseEnv)');
    expect(src).toContain('env: buildCliEnv(');
  });

  it('buildCliEnv сохраняет базовое окружение и добавляет флаг', () => {
    // Извлекаем тело чистой функции и исполняем изолированно.
    const match = src.match(/function buildCliEnv\(baseEnv\) \{([\s\S]*?)\n\}/);
    expect(match).toBeTruthy();
    // eslint-disable-next-line no-new-func
    const fn = new Function('baseEnv', match[1]);
    const env = fn({ PATH: '/usr/bin', FOO: 'bar' });
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(env.PATH).toBe('/usr/bin');
    expect(env.FOO).toBe('bar');
  });

  it('установка без найденного бинарника — failure, а не мнимый success', () => {
    expect(src).toContain('if (!binPath)');
    expect(src).toContain("success: false, error: msg");
  });

  it('IPC browser:diagnostics зарегистрирован', () => {
    expect(src).toContain("ipcMain.handle('browser:diagnostics'");
    expect(src).toContain('async function getDiagnostics()');
    expect(src).toContain("probe('node --version')");
    expect(src).toContain("probe('npm --version')");
  });

  it('preload пропускает browser:diagnostics', () => {
    const preload = fs.readFileSync(
      path.resolve(__dirname, '../../gui/src/preload/index.js'),
      'utf8'
    );
    expect(preload).toContain("'browser:diagnostics'");
  });
});
