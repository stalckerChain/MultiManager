import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const trackerPath = path.resolve(__dirname, '../../src/os-input/window-tracker.js');

// Симуляция чистой Windows без VC++ runtime: koffi.load бросает ERR_DLOPEN_FAILED.
// Проверка в отдельном node-процессе с подменой Module._load: нативный koffi
// нельзя грузить в worker-thread vitest (падает процесс), а vi.mock не
// перехватывает externalized CJS-модули из node_modules.
function runDegradedTracker() {
  const runner = `
const Module = require('module');
const orig = Module._load;
Module._load = function (request) {
  if (request === 'koffi') {
    return { load: () => { throw new Error('simulated ERR_DLOPEN_FAILED'); } };
  }
  return orig.apply(this, arguments);
};
const { windowTracker } = require(${JSON.stringify(trackerPath)});
windowTracker.setMasterWindow('hwnd-1', 1234);
const noForeground = windowTracker.getForegroundWindowInfo() === null;
const notFocused = windowTracker.isMasterFocused() === false;
windowTracker.registerWindow('p1', 'hwnd-1', 1234);
const registryWorks = windowTracker.getProfileIdByPid(1234) === 'p1'
  && windowTracker.getProfileIdByHwnd('hwnd-1') === 'p1';
windowTracker.unregisterWindow('p1');
const unregistered = windowTracker.getProfileIdByPid(1234) === null;
console.log(noForeground && notFocused && registryWorks && unregistered ? 'DEGRADE_PASS' : 'DEGRADE_FAIL');
`;
  const runnerPath = path.join(os.tmpdir(), `mm-tracker-degrade-${Date.now()}.cjs`);
  fs.writeFileSync(runnerPath, runner);
  try {
    const r = spawnSync(process.execPath, [runnerPath], { encoding: 'utf8', timeout: 30000 });
    return { stdout: r.stdout || '', stderr: r.stderr || '', status: r.status };
  } finally {
    fs.rmSync(runnerPath, { force: true });
  }
}

describe('window-tracker graceful degradation (clean-Windows фикс)', () => {
  it('без koffi модуль загружается и деградирует в no-op', () => {
    const { stdout, stderr, status } = runDegradedTracker();
    expect(status, stderr).toBe(0);
    expect(stdout).toContain('DEGRADE_PASS');
  });

  it('исходник содержит guarded-init (без top-level throw)', () => {
    const src = fs.readFileSync(trackerPath, 'utf8');
    expect(src).toContain('try {');
    expect(src).toContain("koffi = require('koffi')");
    expect(src).toContain('koffi = null');
    expect(src).toContain('if (!koffi || !GetForegroundWindow) return null');
  });
});

describe('поставка VC++ runtime в сборке', () => {
  it('gui/runtime-win содержит три DLL', () => {
    const dir = path.resolve(__dirname, '../../gui/runtime-win');
    for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
      expect(fs.existsSync(path.join(dir, dll)), dll).toBe(true);
    }
  });

  it('build.extraFiles копирует DLL рядом с exe', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../gui/package.json'), 'utf8'));
    const extra = pkg.build.extraFiles || [];
    expect(extra.some((e) => e.from === 'runtime-win' && e.to === '.')).toBe(true);
  });
});
