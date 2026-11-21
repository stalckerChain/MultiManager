import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  CACHE_DIRS_GROUP_A,
  walkDirSize,
  startScan,
  stopScan,
  getScanState,
  cleanProfileCaches,
  startClean,
  stopClean,
  getCleanState,
  resetStorageOpsForTests,
} from '../../src/core/storage-stats.js';

let tmpDir;

function mkfile(rel, size) {
  const full = path.join(tmpDir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, Buffer.alloc(size, 0x61));
  return full;
}

function fakeBrowserData(prefix, cacheSize = 100) {
  // Группа A
  mkfile(`${prefix}/Default/Cache/data_0`, cacheSize);
  mkfile(`${prefix}/Default/Code Cache/js_0`, cacheSize);
  mkfile(`${prefix}/Default/GPUCache/gpu_0`, cacheSize);
  mkfile(`${prefix}/GrShaderCache/shader_0`, cacheSize);
  // Защищённые данные (группа C) — не должны быть тронуты
  mkfile(`${prefix}/Default/Network/Cookies`, 512);
  mkfile(`${prefix}/Default/Local Storage/leveldb/000001.log`, 256);
  mkfile(`${prefix}/Default/Login Data`, 128);
  mkfile(`${prefix}/Default/Preferences`, 64);
  return path.join(tmpDir, prefix);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-storage-'));
  resetStorageOpsForTests();
});

afterEach(() => {
  resetStorageOpsForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('CACHE_DIRS_GROUP_A contract', () => {
  it('все пути относительные, без traversal, ключевые кэши Default/ на месте', () => {
    for (const rel of CACHE_DIRS_GROUP_A) {
      expect(path.isAbsolute(rel)).toBe(false);
      expect(rel.split(/[\\/]/)).not.toContain('..');
    }
    expect(CACHE_DIRS_GROUP_A).toContain('Default/Cache');
    expect(CACHE_DIRS_GROUP_A).toContain('Default/Code Cache');
    expect(CACHE_DIRS_GROUP_A).toContain('Default/GPUCache');
    expect(CACHE_DIRS_GROUP_A).toContain('GrShaderCache');
    // Защищённых данных в списке быть не должно
    const joined = CACHE_DIRS_GROUP_A.join('|');
    expect(joined).not.toMatch(/Cookies|Local Storage|Login Data|IndexedDB|Preferences|Extensions/);
  });
});

describe('walkDirSize', () => {
  it('считает байты и файлы рекурсивно', async () => {
    mkfile('a/f1', 10);
    mkfile('a/sub/f2', 20);
    mkfile('a/sub/deep/f3', 30);
    const { bytes, files } = await walkDirSize(path.join(tmpDir, 'a'));
    expect(bytes).toBe(60);
    expect(files).toBe(3);
  });

  it('несуществующий каталог — нули, без ошибки', async () => {
    const { bytes, files } = await walkDirSize(path.join(tmpDir, 'nope'));
    expect(bytes).toBe(0);
    expect(files).toBe(0);
  });
});

describe('cleanProfileCaches', () => {
  it('удаляет группу A (включая Default/), не трогает сессии/куки/расширения', async () => {
    const dir = fakeBrowserData('p1/BrowserData', 100);
    const { freedBytes, removed } = await cleanProfileCaches(dir);
    expect(freedBytes).toBe(400); // 4 кэша × 100
    expect(removed).toContain('Default/Cache');
    expect(fs.existsSync(path.join(dir, 'Default/Cache'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'GrShaderCache'))).toBe(false);
    // Группа C цела
    expect(fs.existsSync(path.join(dir, 'Default/Network/Cookies'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'Default/Local Storage/leveldb/000001.log'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'Default/Login Data'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'Default/Preferences'))).toBe(true);
  });

  it('повторная очистка — freedBytes 0, без ошибок', async () => {
    const dir = fakeBrowserData('p1/BrowserData');
    await cleanProfileCaches(dir);
    const second = await cleanProfileCaches(dir);
    expect(second.freedBytes).toBe(0);
    expect(second.removed).toEqual([]);
  });

  it('пустой/несуществующий BrowserData — без ошибок', async () => {
    const { freedBytes } = await cleanProfileCaches(path.join(tmpDir, 'missing'));
    expect(freedBytes).toBe(0);
  });
});

describe('storage scan operation', () => {
  it('скан считает размеры по каталогам корня и сопоставляет профили', async () => {
    mkfile('uuid-1/BrowserData/Default/Cache/x', 100);
    mkfile('uuid-2/BrowserData/Default/Cache/y', 200);
    mkfile('orphan-dir/junk', 50);
    const { promise, alreadyRunning } = startScan({
      root: tmpDir,
      profiles: [{ id: 'uuid-1', name: 'Profile One' }],
    });
    expect(alreadyRunning).toBe(false);
    await promise;
    const state = getScanState();
    expect(state.status).toBe('done');
    expect(state.result.totalBytes).toBe(350);
    expect(state.result.entries).toHaveLength(3);
    const one = state.result.entries.find((e) => e.name === 'uuid-1');
    expect(one.profileName).toBe('Profile One');
    expect(one.bytes).toBe(100);
    const orphan = state.result.entries.find((e) => e.name === 'orphan-dir');
    expect(orphan.profileId).toBeNull();
    expect(state.result.scannedAt).toBeTruthy();
  });

  it('повторный старт во время скана — alreadyRunning', async () => {
    mkfile('d1/f', 1);
    const first = startScan({ root: tmpDir });
    const second = startScan({ root: tmpDir });
    expect(second.alreadyRunning).toBe(true);
    await first.promise;
  });

  it('остановка сразу после старта — статус stopped, результат помечен', async () => {
    for (let i = 0; i < 30; i++) mkfile(`dir-${i}/f`, 1);
    const { promise } = startScan({ root: tmpDir });
    stopScan();
    await promise;
    const state = getScanState();
    expect(state.status).toBe('stopped');
    expect(state.result.stopped).toBe(true);
  });

  it('несуществующий корень — статус error с причиной', async () => {
    const { promise } = startScan({ root: path.join(tmpDir, 'no-such-root') });
    await promise;
    const state = getScanState();
    expect(state.status).toBe('error');
    expect(state.error).toBeTruthy();
  });
});

describe('bulk cache clean operation', () => {
  it('stopped чистятся, running пропускаются, ошибки изолированы', async () => {
    const dir1 = fakeBrowserData('p1/BrowserData', 100);
    const dir2 = fakeBrowserData('p2/BrowserData', 100);
    const profiles = [
      { id: 'p1', name: 'One', status: 'stopped', profile_path: dir1 },
      { id: 'p2', name: 'Two', status: 'running', profile_path: dir2 },
      { id: 'p3', name: 'Bad', status: 'stopped', profile_path: 'relative/bad' },
    ];
    const { promise } = startClean(profiles);
    await promise;
    const state = getCleanState();
    expect(state.status).toBe('done');
    expect(state.progress.done).toBe(3);
    const r1 = state.results.find((r) => r.profileId === 'p1');
    expect(r1.status).toBe('cleaned');
    expect(r1.freedBytes).toBe(400);
    const r2 = state.results.find((r) => r.profileId === 'p2');
    expect(r2.status).toBe('skipped');
    expect(r2.reason).toBe('profile_running');
    expect(fs.existsSync(path.join(dir2, 'Default/Cache'))).toBe(true);
    const r3 = state.results.find((r) => r.profileId === 'p3');
    expect(r3.status).toBe('error');
  });

  it('остановка массовой очистки — статус stopped', async () => {
    const profiles = Array.from({ length: 20 }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, status: 'stopped', profile_path: path.join(tmpDir, `p${i}`, 'BrowserData'),
    }));
    const { promise } = startClean(profiles);
    stopClean();
    await promise;
    expect(getCleanState().status).toBe('stopped');
  });
});

describe('одиночный clean endpoint использует группу A', () => {
  it('browser.js вызывает cleanProfileCaches, старый список удалён', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/api/browser.js'), 'utf8');
    expect(src).toContain("require('../core/storage-stats')");
    expect(src).toContain('cleanProfileCaches(profileDir)');
    expect(src).not.toContain("const cacheDirs = ['Cache', 'Code Cache', 'GPUCache']");
  });
});
