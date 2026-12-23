import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  REGISTRY_FILE,
  DEFAULT_ID,
  registryPath,
  defaultRegistry,
  readRegistry,
  writeRegistry,
  resolveActiveDataDir,
  addDataset,
  renameDataset,
  removeDataset,
  setActive,
} = require('../../gui/src/main/datasets.js');

let homeDir;
let extraDir;

beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-ds-home-'));
  extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-ds-extra-'));
});

afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true });
  fs.rmSync(extraDir, { recursive: true, force: true });
});

describe('ТЗ-18: реестр датасетов — чтение/запись', () => {
  it('файла нет → дефолтное состояние', () => {
    expect(readRegistry(homeDir)).toEqual(defaultRegistry());
    expect(readRegistry(homeDir).active).toBe(DEFAULT_ID);
  });

  it('битый JSON → дефолт, без исключения', () => {
    fs.writeFileSync(registryPath(homeDir), '{not json', 'utf-8');
    expect(readRegistry(homeDir)).toEqual(defaultRegistry());
  });

  it('чужая схема (нет datasets) → дефолт', () => {
    fs.writeFileSync(registryPath(homeDir), JSON.stringify({ active: 'x' }), 'utf-8');
    expect(readRegistry(homeDir)).toEqual(defaultRegistry());
  });

  it('write → read: круговой цикл сохраняет active и список', () => {
    const added = addDataset(defaultRegistry(), { path: extraDir, name: 'Второй' });
    expect(added.ok).toBe(true);
    const activated = setActive(added.reg, added.reg.datasets[0].id);
    writeRegistry(homeDir, activated.reg);
    const back = readRegistry(homeDir);
    expect(back.active).toBe(activated.reg.datasets[0].id);
    expect(back.datasets).toHaveLength(1);
    expect(back.datasets[0].name).toBe('Второй');
    expect(back.datasets[0].path).toBe(extraDir);
  });

  it('active указывает на удалённую запись → санитайз к default', () => {
    fs.writeFileSync(registryPath(homeDir), JSON.stringify({
      version: 1,
      active: 'ghost',
      datasets: [{ id: 'ds1', name: 'A', path: extraDir }],
    }), 'utf-8');
    expect(readRegistry(homeDir).active).toBe(DEFAULT_ID);
  });
});

describe('ТЗ-18: resolveActiveDataDir', () => {
  it('default → домашняя папка, без missingPath', () => {
    expect(resolveActiveDataDir(homeDir, defaultRegistry()))
      .toEqual({ dir: homeDir, missingPath: null });
  });

  it('активный датасет существует → его путь', () => {
    const added = addDataset(defaultRegistry(), { path: extraDir });
    const activated = setActive(added.reg, added.reg.datasets[0].id);
    expect(resolveActiveDataDir(homeDir, activated.reg))
      .toEqual({ dir: extraDir, missingPath: null });
  });

  it('папка активного датасета пропала → фолбэк на home + missingPath', () => {
    const gone = path.join(homeDir, 'deleted-dataset');
    const reg = {
      version: 1,
      active: 'ds1',
      datasets: [{ id: 'ds1', name: 'X', path: gone }],
    };
    expect(resolveActiveDataDir(homeDir, reg))
      .toEqual({ dir: homeDir, missingPath: gone });
  });

  it('битый реестр → home без missingPath', () => {
    expect(resolveActiveDataDir(homeDir, null))
      .toEqual({ dir: homeDir, missingPath: null });
  });
});

describe('ТЗ-18: addDataset', () => {
  it('добавляет существующую папку с дефолтным именем-бейснейм', () => {
    const res = addDataset(defaultRegistry(), { path: extraDir });
    expect(res.ok).toBe(true);
    expect(res.reg.datasets).toHaveLength(1);
    expect(res.reg.datasets[0].name).toBe(path.basename(extraDir));
    expect(res.reg.datasets[0].id.startsWith('ds_')).toBe(true);
    expect(path.isAbsolute(res.reg.datasets[0].path)).toBe(true);
  });

  it('дубликат по пути → ошибка', () => {
    const first = addDataset(defaultRegistry(), { path: extraDir });
    const second = addDataset(first.reg, { path: extraDir });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/уже добавлена/);
  });

  it('домашняя папка как датасет → ошибка (это дефолт)', () => {
    const res = addDataset(defaultRegistry(), { path: homeDir }, { homeDir });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/домашняя папка/i);
  });

  it('относительный путь / несуществующая папка → ошибка', () => {
    expect(addDataset(defaultRegistry(), { path: 'relative/dir' }).ok).toBe(false);
    expect(addDataset(defaultRegistry(), { path: path.join(homeDir, 'nope') }).ok).toBe(false);
  });
});

describe('ТЗ-18: rename / remove / setActive', () => {
  it('переименование меняет имя, пустое — ошибка', () => {
    const added = addDataset(defaultRegistry(), { path: extraDir, name: 'Старое' });
    const id = added.reg.datasets[0].id;
    const ok = renameDataset(added.reg, id, '  Новое имя  ');
    expect(ok.ok).toBe(true);
    expect(ok.reg.datasets[0].name).toBe('Новое имя');
    expect(renameDataset(added.reg, id, '   ').ok).toBe(false);
  });

  it('дефолт нельзя переименовать и удалить', () => {
    expect(renameDataset(defaultRegistry(), DEFAULT_ID, 'X').ok).toBe(false);
    expect(removeDataset(defaultRegistry(), DEFAULT_ID).ok).toBe(false);
  });

  it('активный датасет удалить нельзя, неактивный — можно (файлы не трогаем)', () => {
    const a = addDataset(defaultRegistry(), { path: extraDir });
    const id = a.reg.datasets[0].id;
    const active = setActive(a.reg, id).reg;
    expect(removeDataset(active, id).ok).toBe(false);
    const inactive = { ...active, active: DEFAULT_ID };
    const removed = removeDataset(inactive, id);
    expect(removed.ok).toBe(true);
    expect(removed.reg.datasets).toHaveLength(0);
    expect(fs.existsSync(extraDir)).toBe(true);
  });

  it('setActive на несуществующий id → ошибка, на default → ок', () => {
    expect(setActive(defaultRegistry(), 'ghost').ok).toBe(false);
    const ok = setActive(defaultRegistry(), DEFAULT_ID);
    expect(ok.ok).toBe(true);
    expect(ok.reg.active).toBe(DEFAULT_ID);
  });
});
