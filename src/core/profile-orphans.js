/**
 * Папки-сироты профилей (ТЗ-12 шаг 3): каталоги в корне профилей без записи
 * в БД. Сирота = имя каталога не равно ни одному profiles.id И каталог не
 * referenced через profiles.profile_path (нормализованное сравнение).
 *
 * Удаление: только одиночные имена внутри корня, без traversal/separators,
 * symlink/junction отвергаются (lstat), корень не удаляется никогда.
 * Размеры — из кэша скана storage-stats (без повторного обхода).
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { logger } = require('../logger');
const { getProfilesRootDir } = require('./profile-path');
const { getScanState } = require('./storage-stats');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isReferenced(dir, profiles) {
  const needle = normalizeForCompare(dir);
  for (const p of profiles) {
    if (!p.profile_path) continue;
    const ref = normalizeForCompare(p.profile_path);
    if (ref === needle || ref.startsWith(needle + path.sep.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Список сирот. opts.root/profiles — переопределение для тестов.
 * bytes берётся из кэша скана (null если скана не было).
 */
async function findOrphans(opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : getProfilesRootDir();
  const profiles = Array.isArray(opts.profiles) ? opts.profiles : [];
  const ids = new Set(profiles.map((p) => p.id));
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (err) {
    throw new Error(`Не удалось прочитать корень профилей ${root}: ${err.message}`);
  }
  const scanEntries = (getScanState().result && getScanState().result.entries) || [];
  const sizeByName = new Map(scanEntries.map((e) => [e.name, e.bytes]));
  const orphans = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (ids.has(entry.name)) continue;
    const full = path.join(root, entry.name);
    if (isReferenced(full, profiles)) continue;
    let mtime = null;
    try {
      mtime = (await fsp.stat(full)).mtime.toISOString();
    } catch (_e) { /* ignore */ }
    orphans.push({
      name: entry.name,
      path: full,
      isUuid: UUID_RE.test(entry.name),
      mtime,
      bytes: sizeByName.has(entry.name) ? sizeByName.get(entry.name) : null,
    });
  }
  return { root, orphans };
}

/**
 * Удаление выбранных сирот. names — одиночные имена каталогов.
 * Каждый удаляется независимо; отчёт per-name { name, deleted, error? }.
 */
async function deleteOrphans(names, opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : getProfilesRootDir();
  const profiles = Array.isArray(opts.profiles) ? opts.profiles : [];
  const ids = new Set(profiles.map((p) => p.id));
  const results = [];
  for (const name of names) {
    try {
      if (typeof name !== 'string' || name.length === 0 || name.length > 255) {
        throw new Error('Некорректное имя каталога');
      }
      if (name.includes('/') || name.includes('\\') || name.includes('..') || name === '.' || name === '..') {
        throw new Error('Имя должно быть одиночным каталогом без traversal');
      }
      const target = path.resolve(root, name);
      if (normalizeForCompare(target) === normalizeForCompare(root)) {
        throw new Error('Нельзя удалить корень профилей');
      }
      if (!target.startsWith(path.resolve(root) + path.sep)) {
        throw new Error('Каталог вне корня профилей');
      }
      if (ids.has(name)) {
        throw new Error('Каталог принадлежит профилю в БД');
      }
      const st = await fsp.lstat(target);
      if (st.isSymbolicLink()) {
        throw new Error('Symlink/junction не удаляется');
      }
      if (!st.isDirectory()) {
        throw new Error('Это не каталог');
      }
      if (isReferenced(target, profiles)) {
        throw new Error('Каталог referenced через profile_path');
      }
      await fsp.rm(target, { recursive: true, force: true });
      results.push({ name, deleted: true });
      logger.info({ dir: target }, 'orphan folder deleted');
    } catch (err) {
      results.push({ name, deleted: false, error: err.message });
    }
  }
  return { root, results };
}

module.exports = { findOrphans, deleteOrphans, UUID_RE };
