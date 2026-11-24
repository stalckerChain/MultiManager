const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { logger, getAppDir } = require('../logger');
const { getDataDir } = require('../core/data-dir');

const BACKUP_DIR = 'backups';
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function getBackupDir() {
  return path.join(getAppDir(), BACKUP_DIR);
}

function cleanupOldBackups(backupDir) {
  if (!fs.existsSync(backupDir)) return;
  const now = Date.now();
  let deleted = 0;
  for (const file of fs.readdirSync(backupDir)) {
    if (!file.startsWith('app_') || !file.endsWith('.db')) continue;
    const filePath = path.join(backupDir, file);
    try {
      if (now - fs.statSync(filePath).mtimeMs > RETENTION_MS) {
        fs.unlinkSync(filePath);
        deleted++;
      }
    } catch (err) {
      logger.warn(`Ошибка удаления ${file}: ${err.message}`);
    }
  }
  if (deleted > 0) logger.info(`Удалено старых бэкапов: ${deleted}`);
}

async function performBackup(db, backupDir = getBackupDir()) {
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const now = new Date();
  const dateStr = now.getFullYear().toString() +
    String(now.getMonth() + 1).padStart(2, '0') +
    String(now.getDate()).padStart(2, '0') + '_' +
    String(now.getHours()).padStart(2, '0') +
    String(now.getMinutes()).padStart(2, '0') +
    String(now.getSeconds()).padStart(2, '0');
  const backupPath = path.join(backupDir, `app_${dateStr}.db`);

  try {
    await db.backup(backupPath);
    logger.info(`Hot backup создан: ${backupPath}`);
    cleanupOldBackups(backupDir);
    return backupPath;
  } catch (err) {
    logger.error(`Ошибка hot backup: ${err.message}`);
    throw err;
  }
}

// ─── ТЗ-12 шаг 4: список, валидация, безопасное восстановление ─────────────

const REQUIRED_TABLES = ['profiles', 'system_config', 'projects', 'runs'];

function listBackups(dir = getBackupDir()) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith('app_') && f.endsWith('.db'))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, bytes: st.size, mtime: st.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime) || b.name.localeCompare(a.name));
}

/**
 * Валидация кандидата на восстановление (read-only): integrity_check,
 * наличие ключевых таблиц. Никогда не бросает — возвращает { ok, error? }.
 */
function validateBackupCandidate(filePath) {
  let db = null;
  try {
    if (!fs.existsSync(filePath)) return { ok: false, error: 'Файл не найден' };
    db = new Database(filePath, { readonly: true, fileMustExist: true });
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') return { ok: false, error: `integrity_check: ${integrity}` };
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
    );
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
    if (missing.length > 0) return { ok: false, error: `Отсутствуют таблицы: ${missing.join(', ')}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    try { if (db) db.close(); } catch (_e) { /* ignore */ }
  }
}

function getRestoreDir(dataDir = getDataDir()) {
  return path.join(dataDir, 'restore');
}

/**
 * Подготовка восстановления: safety-бэкап текущей БД + staged-копия кандидата
 * + маркер. Свап НЕ выполняется здесь — только на следующем старте Core
 * (applyPendingRestore), когда БД ещё не открыта.
 */
async function stageRestore(filePath, db, dataDir = getDataDir(), backupDir = getBackupDir()) {
  const restoreDir = getRestoreDir(dataDir);
  fs.mkdirSync(restoreDir, { recursive: true });
  const safety = await performBackup(db, backupDir);
  const stagedPath = path.join(restoreDir, 'staged.db');
  fs.copyFileSync(filePath, stagedPath);
  const marker = {
    stagedAt: new Date().toISOString(),
    sourcePath: filePath,
    safetyBackup: safety,
  };
  fs.writeFileSync(path.join(restoreDir, 'pending.json'), JSON.stringify(marker, null, 2));
  logger.info({ stagedPath, safety }, 'DB restore staged, restart required');
  return { status: 'staged', restartRequired: true, safetyBackup: safety };
}

/**
 * Свап на старте Core (ДО initDatabase). Без маркера — no-op.
 * При ошибке — откат на safety-бэкап (если свап уже произошёл).
 * Никогда не бросает: результат пишется в restore/result.json.
 */
function applyPendingRestore(dataDir = getDataDir()) {
  const restoreDir = getRestoreDir(dataDir);
  const markerPath = path.join(restoreDir, 'pending.json');
  if (!fs.existsSync(markerPath)) return null;
  let marker = {};
  try { marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')); } catch (_e) { /* ignore */ }
  const stagedPath = path.join(restoreDir, 'staged.db');
  const dbPath = path.join(dataDir, 'app.db');
  const result = {
    at: new Date().toISOString(),
    sourcePath: marker.sourcePath || null,
    safetyBackup: marker.safetyBackup || null,
  };
  let swapped = false;
  try {
    if (!fs.existsSync(stagedPath)) throw new Error('staged.db не найден');
    const check = validateBackupCandidate(stagedPath);
    if (!check.ok) throw new Error(`staged.db невалиден: ${check.error}`);
    for (const suffix of ['-wal', '-shm']) {
      try { fs.rmSync(dbPath + suffix, { force: true }); } catch (_e) { /* ignore */ }
    }
    fs.copyFileSync(stagedPath, dbPath);
    swapped = true;
    const post = validateBackupCandidate(dbPath);
    if (!post.ok) throw new Error(`integrity после свапа: ${post.error}`);
    result.status = 'restored';
  } catch (err) {
    result.status = 'failed';
    result.error = err.message;
    result.rolledBack = false;
    if (swapped) {
      try {
        if (marker.safetyBackup && fs.existsSync(marker.safetyBackup)) {
          for (const suffix of ['-wal', '-shm']) {
            try { fs.rmSync(dbPath + suffix, { force: true }); } catch (_e) { /* ignore */ }
          }
          fs.copyFileSync(marker.safetyBackup, dbPath);
          result.rolledBack = true;
        }
      } catch (rollbackErr) {
        result.rollbackError = rollbackErr.message;
      }
    }
  }
  try { fs.rmSync(stagedPath, { force: true }); } catch (_e) { /* ignore */ }
  try { fs.rmSync(markerPath, { force: true }); } catch (_e) { /* ignore */ }
  try {
    fs.mkdirSync(restoreDir, { recursive: true });
    fs.writeFileSync(path.join(restoreDir, 'result.json'), JSON.stringify(result, null, 2));
  } catch (_e) { /* ignore */ }
  logger.info({ status: result.status, rolledBack: result.rolledBack }, 'DB restore swap processed');
  return result;
}

function getRestoreStatus(dataDir = getDataDir()) {
  try {
    const p = path.join(getRestoreDir(dataDir), 'result.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_e) {
    return null;
  }
}

module.exports = {
  performBackup,
  cleanupOldBackups,
  getBackupDir,
  listBackups,
  validateBackupCandidate,
  stageRestore,
  applyPendingRestore,
  getRestoreStatus,
  getRestoreDir,
};
