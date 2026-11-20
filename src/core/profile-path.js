const fs = require('fs');
const path = require('path');
const { getDataDir } = require('./data-dir');

// Корень папки профилей: настройка profiles_dir (system_config) имеет приоритет
// над дефолтом <dataDir>/profiles. Чтение guarded: без инициализированной БД
// (unit-тесты, ранний старт) используется дефолт. Невалидное значение в конфиге
// (не абсолютный путь) также откатывается к дефолту.
function getProfilesRootDir() {
  try {
    const { getDatabase, createSystemConfigQueries } = require('../db');
    const raw = createSystemConfigQueries(getDatabase()).get('profiles_dir');
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value && path.isAbsolute(value) && !/(^|[\\/])\.\.([\\/]|$)/.test(value)) {
      return path.resolve(value);
    }
  } catch (_e) { /* БД недоступна — дефолт */ }
  return path.join(getDataDir(), 'profiles');
}

function getDefaultProfileDir(profileId) {
  return path.join(getProfilesRootDir(), profileId);
}

function getBrowserDataDir(profile) {
  if (profile && profile.profile_path) {
    validateProfilePath(profile.profile_path);
    return path.resolve(profile.profile_path);
  }
  return path.join(getDefaultProfileDir(profile && profile.id ? profile.id : ''), 'BrowserData');
}

function validateProfilePath(value) {
  if (!value || typeof value !== 'string') {
    return;
  }
  if (!path.isAbsolute(value)) {
    throw new Error('profile_path must be an absolute path');
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) {
    throw new Error('profile_path contains path traversal');
  }
  if (value.length > 1024) {
    throw new Error('profile_path exceeds maximum length of 1024 characters');
  }
}

function getDefaultCookiesFile(profile) {
  return path.join(getBrowserDataDir(profile), 'Default', 'Cookies');
}

function getExtensionsFromProfileDir(profileDir) {
  const extensionsDir = path.join(profileDir, 'Default', 'Extensions');
  if (!fs.existsSync(extensionsDir)) {
    return [];
  }
  const result = [];
  const extIds = fs.readdirSync(extensionsDir, { withFileTypes: true });
  for (const entry of extIds) {
    if (!entry.isDirectory()) continue;
    const extId = entry.name;
    const versionDir = path.join(extensionsDir, extId);
    const versions = fs.readdirSync(versionDir, { withFileTypes: true });
    for (const versionEntry of versions) {
      if (!versionEntry.isDirectory()) continue;
      const manifestPath = path.join(versionDir, versionEntry.name, 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        result.push(path.join(versionDir, versionEntry.name));
        break;
      }
    }
  }
  return result;
}

module.exports = {
  getProfilesRootDir,
  getDefaultProfileDir,
  getBrowserDataDir,
  validateProfilePath,
  getDefaultCookiesFile,
  getExtensionsFromProfileDir,
};
