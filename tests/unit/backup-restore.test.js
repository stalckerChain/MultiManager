import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Database from 'better-sqlite3';
import {
  listBackups,
  validateBackupCandidate,
  stageRestore,
  applyPendingRestore,
  getRestoreStatus,
  getRestoreDir,
} from '../../src/backup/index.js';

let tmpDir;
let dataDir;

function makeDb(filePath, marker) {
  const db = new Database(filePath);
  db.exec(`
    CREATE TABLE profiles (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'stopped');
    CREATE TABLE system_config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE projects (name TEXT PRIMARY KEY);
    CREATE TABLE runs (id TEXT PRIMARY KEY, status TEXT);
  `);
  db.prepare('INSERT INTO system_config (key, value) VALUES (?, ?)').run('marker', marker);
  db.close();
  return filePath;
}

function readMarker(filePath) {
  const db = new Database(filePath, { readonly: true });
  try {
    const row = db.prepare("SELECT value FROM system_config WHERE key = 'marker'").get();
    return row ? row.value : null;
  } finally {
    db.close();
  }
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-backup-'));
  dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('validateBackupCandidate', () => {
  it('валидная БД с ключевыми таблицами — ok', () => {
    const f = makeDb(path.join(tmpDir, 'good.db'), 'x');
    expect(validateBackupCandidate(f).ok).toBe(true);
  });

  it('битый файл — не ok', () => {
    const f = path.join(tmpDir, 'bad.db');
    fs.writeFileSync(f, 'this is not sqlite');
    const r = validateBackupCandidate(f);
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it('БД без ключевых таблиц — не ok', () => {
    const f = path.join(tmpDir, 'empty.db');
    const db = new Database(f);
    db.exec('CREATE TABLE unrelated (x TEXT)');
    db.close();
    const r = validateBackupCandidate(f);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('таблицы');
  });

  it('несуществующий файл — не ok', () => {
    expect(validateBackupCandidate(path.join(tmpDir, 'nope.db')).ok).toBe(false);
  });
});

describe('listBackups', () => {
  it('только app_*.db, сортировка новые→старые', () => {
    const dir = path.join(tmpDir, 'backups');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'app_20260101_000000.db'), 'a');
    fs.writeFileSync(path.join(dir, 'app_20260201_000000.db'), 'b');
    fs.writeFileSync(path.join(dir, 'junk.txt'), 'c');
    const list = listBackups(dir);
    expect(list.map((b) => b.name)).toEqual(['app_20260201_000000.db', 'app_20260101_000000.db']);
    expect(list[0].bytes).toBe(1);
  });

  it('одинаковый mtime: порядок всё равно новые→старые (тай-брейк по имени)', () => {
    const dir = path.join(tmpDir, 'backups');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'app_20260101_000000.db'), 'a');
    fs.writeFileSync(path.join(dir, 'app_20260201_000000.db'), 'b');
    // файлы записаны в один тик mtime — сортировки по mtime недостаточно
    const same = new Date('2026-01-01T00:00:00Z');
    for (const f of ['app_20260101_000000.db', 'app_20260201_000000.db']) {
      fs.utimesSync(path.join(dir, f), same, same);
    }
    expect(listBackups(dir).map((b) => b.name)).toEqual(['app_20260201_000000.db', 'app_20260101_000000.db']);
  });

  it('несуществующий каталог — пустой список', () => {
    expect(listBackups(path.join(tmpDir, 'nope'))).toEqual([]);
  });
});

describe('staged restore flow', () => {
  it('stage → swap на старте: данные заменены, маркер удалён, результат restored', async () => {
    const current = makeDb(path.join(dataDir, 'app.db'), 'current');
    const candidate = makeDb(path.join(tmpDir, 'candidate.db'), 'restored-marker');
    const liveDb = new Database(current);
    try {
      const staged = await stageRestore(candidate, liveDb, dataDir, path.join(tmpDir, 'backups'));
      expect(staged.status).toBe('staged');
      expect(staged.restartRequired).toBe(true);
      expect(fs.existsSync(path.join(getRestoreDir(dataDir), 'pending.json'))).toBe(true);
      expect(fs.existsSync(path.join(getRestoreDir(dataDir), 'staged.db'))).toBe(true);
      // safety-бэкап содержит текущие данные
      expect(readMarker(staged.safetyBackup)).toBe('current');
    } finally {
      liveDb.close();
    }
    // Имитация старта Core: свап ДО открытия БД
    const result = applyPendingRestore(dataDir);
    expect(result.status).toBe('restored');
    expect(readMarker(path.join(dataDir, 'app.db'))).toBe('restored-marker');
    expect(fs.existsSync(path.join(getRestoreDir(dataDir), 'pending.json'))).toBe(false);
    expect(getRestoreStatus(dataDir).status).toBe('restored');
  });

  it('невалидный staged — откат не нужен, текущая БД цела, результат failed', async () => {
    const current = makeDb(path.join(dataDir, 'app.db'), 'current');
    const candidate = makeDb(path.join(tmpDir, 'candidate.db'), 'restored-marker');
    const liveDb = new Database(current);
    try {
      await stageRestore(candidate, liveDb, dataDir, path.join(tmpDir, 'backups'));
    } finally {
      liveDb.close();
    }
    // Портим staged после staging
    fs.writeFileSync(path.join(getRestoreDir(dataDir), 'staged.db'), 'garbage');
    const result = applyPendingRestore(dataDir);
    expect(result.status).toBe('failed');
    expect(readMarker(path.join(dataDir, 'app.db'))).toBe('current');
    expect(getRestoreStatus(dataDir).status).toBe('failed');
  });

  it('без маркера — no-op', () => {
    makeDb(path.join(dataDir, 'app.db'), 'current');
    expect(applyPendingRestore(dataDir)).toBeNull();
    expect(readMarker(path.join(dataDir, 'app.db'))).toBe('current');
  });
});
