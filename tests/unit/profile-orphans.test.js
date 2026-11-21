import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { findOrphans, deleteOrphans } from '../../src/core/profile-orphans.js';
import { resetStorageOpsForTests } from '../../src/core/storage-stats.js';

let tmpDir;
const UUID1 = '11111111-2222-3333-4444-555555555555';
const UUID2 = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function mkdir(rel) {
  const full = path.join(tmpDir, rel);
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, 'marker.txt'), 'x');
  return full;
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-orphans-'));
  resetStorageOpsForTests();
});

afterEach(() => {
  resetStorageOpsForTests();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('findOrphans', () => {
  it('каталоги в БД не сироты; UUID без записи и мусор — сироты', async () => {
    mkdir(UUID1);
    mkdir(UUID2);
    mkdir('old-junk');
    const profiles = [{ id: UUID1, name: 'Live', status: 'stopped', profile_path: null }];
    const { orphans } = await findOrphans({ root: tmpDir, profiles });
    const names = orphans.map((o) => o.name).sort();
    expect(names).toEqual([UUID2, 'old-junk'].sort());
    const uuidOrphan = orphans.find((o) => o.name === UUID2);
    expect(uuidOrphan.isUuid).toBe(true);
    const junk = orphans.find((o) => o.name === 'old-junk');
    expect(junk.isUuid).toBe(false);
    expect(junk.bytes).toBeNull(); // скана не было
  });

  it('каталог referenced через profile_path не сирота (внешний путь внутри корня)', async () => {
    const dataDir = mkdir('custom-place/BrowserData');
    const profiles = [{ id: UUID1, name: 'External', status: 'stopped', profile_path: dataDir }];
    const { orphans } = await findOrphans({ root: tmpDir, profiles });
    expect(orphans.map((o) => o.name)).not.toContain('custom-place');
  });

  it('несуществующий корень — ошибка с причиной', async () => {
    await expect(findOrphans({ root: path.join(tmpDir, 'nope'), profiles: [] })).rejects.toThrow();
  });
});

describe('deleteOrphans', () => {
  it('удаляет выбранные сироты, отчёт per-name', async () => {
    mkdir(UUID2);
    mkdir('old-junk');
    mkdir(UUID1);
    const profiles = [{ id: UUID1, name: 'Live', status: 'stopped', profile_path: null }];
    const { results } = await deleteOrphans([UUID2, 'old-junk'], { root: tmpDir, profiles });
    expect(results.every((r) => r.deleted)).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, UUID2))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'old-junk'))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, UUID1))).toBe(true);
  });

  it('каталог профиля в БД удалить нельзя', async () => {
    mkdir(UUID1);
    const profiles = [{ id: UUID1, name: 'Live', status: 'stopped', profile_path: null }];
    const { results } = await deleteOrphans([UUID1], { root: tmpDir, profiles });
    expect(results[0].deleted).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, UUID1))).toBe(true);
  });

  it('referenced каталог удалить нельзя', async () => {
    const dataDir = mkdir('custom-place/BrowserData');
    const profiles = [{ id: UUID1, name: 'Ext', status: 'stopped', profile_path: dataDir }];
    const { results } = await deleteOrphans(['custom-place'], { root: tmpDir, profiles });
    expect(results[0].deleted).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, 'custom-place'))).toBe(true);
  });

  it('traversal и разделители в имени отвергаются', async () => {
    mkdir('victim');
    const bad = ['../victim', 'a/b', 'a\\b', '..', '.', ''];
    const { results } = await deleteOrphans(bad, { root: tmpDir, profiles: [] });
    expect(results.every((r) => r.deleted === false)).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'victim'))).toBe(true);
  });

  it('ошибка одного имени не мешает остальным', async () => {
    mkdir('good');
    const { results } = await deleteOrphans(['missing-dir', 'good'], { root: tmpDir, profiles: [] });
    expect(results[0].deleted).toBe(false);
    expect(results[1].deleted).toBe(true);
  });
});
