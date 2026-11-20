import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import os from 'os';

const { initDatabase, getDatabase } = require('../../src/db');
initDatabase();

const { createSystemConfigQueries, createProfileQueries } = require('../../src/db/queries');
const { getProfilesRootDir, getDefaultProfileDir, getBrowserDataDir } = require('../../src/core/profile-path');
const { getBrowserPath } = require('../../src/api/browser');
const internalApi = require('../../src/api/internal');

const cfg = createSystemConfigQueries(getDatabase());
const profiles = createProfileQueries(getDatabase());

const app = express();
app.use(express.json());
app.use('/api/settings', require('../../src/api/settings'));
app.use('/api/internal', internalApi.router);

let tmpDir;
let fakeExe;
let createdProfileId;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-test-paths-'));
  fakeExe = path.join(tmpDir, 'chrome.exe');
  fs.writeFileSync(fakeExe, 'fake');
});

afterAll(() => {
  cfg.delete('profiles_dir');
  cfg.delete('cloakbrowser_path');
  if (createdProfileId) {
    try { profiles.delete(createdProfileId); } catch { /* ignore */ }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('settings — profiles_dir / cloakbrowser_path (ТЗ-11 шаг 1)', () => {
  it('GET returns storage path fields with defaults', async () => {
    cfg.delete('profiles_dir');
    cfg.delete('cloakbrowser_path');
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.profilesDir).toBe('');
    expect(path.isAbsolute(res.body.profilesDirDefault)).toBe(true);
    expect(res.body.profilesDirDefault).toContain('profiles');
    expect(res.body.cloakbrowserPath).toBe('');
    expect(res.body).toHaveProperty('cloakbrowserPathDetected');
  });

  it('PUT profiles_dir sets root; profile-path and profile-storage follow it', async () => {
    const target = path.join(tmpDir, 'my-profiles');
    await request(app).put('/api/settings/automation').send({ profiles_dir: target }).expect(200);
    expect(cfg.get('profiles_dir')).toBe(target);
    expect(getProfilesRootDir()).toBe(target);
    expect(getDefaultProfileDir('p-test')).toBe(path.join(target, 'p-test'));
    expect(getBrowserDataDir({ id: 'p-test', profile_path: null })).toBe(path.join(target, 'p-test', 'BrowserData'));
    // каталог создан автоматически
    expect(fs.existsSync(target)).toBe(true);
    const storage = await request(app).get('/api/internal/profile-storage').expect(200);
    expect(storage.body.profiles_dir).toBe(target);
  });

  it('individual profile_path keeps priority over profiles_dir', () => {
    const external = path.join(tmpDir, 'external-profile');
    expect(getBrowserDataDir({ id: 'p-x', profile_path: external })).toBe(external);
  });

  it('PUT profiles_dir "" resets to default', async () => {
    await request(app).put('/api/settings/automation').send({ profiles_dir: '' }).expect(200);
    expect(cfg.get('profiles_dir')).toBeNull();
    expect(getProfilesRootDir()).toContain('profiles');
    expect(getProfilesRootDir()).not.toContain('my-profiles');
  });

  it('PUT profiles_dir rejects relative path and traversal', async () => {
    await request(app).put('/api/settings/automation').send({ profiles_dir: 'relative/dir' }).expect(400);
    await request(app).put('/api/settings/automation').send({ profiles_dir: `${tmpDir}${path.sep}..${path.sep}evil` }).expect(400);
    expect(cfg.get('profiles_dir')).toBeNull();
  });

  it('PUT profiles_dir is 409 while a profile is running, but no-op for the same value', async () => {
    const target = path.join(tmpDir, 'guarded-profiles');
    await request(app).put('/api/settings/automation').send({ profiles_dir: target }).expect(200);
    // raw INSERT: create() требует полный fingerprint-набор и минтит свой UUID
    createdProfileId = '__test_paths_running_id';
    getDatabase().prepare(
      "INSERT INTO profiles (id, number, name, platform, fingerprint_seed, user_agent, screen_resolution, hardware_cores, hardware_memory, status) VALUES (?, 99999, '__test_paths_running', 'windows', 'seed-test', 'Mozilla/5.0 test', '1920x1080', 8, 16, 'stopped')"
    ).run(createdProfileId);
    profiles.updateStatus(createdProfileId, 'running');
    try {
      const other = path.join(tmpDir, 'other-profiles');
      const res = await request(app).put('/api/settings/automation').send({ profiles_dir: other }).expect(409);
      expect(res.body.code).toBe('PROFILES_RUNNING');
      expect(cfg.get('profiles_dir')).toBe(target);
      // то же значение — no-op даже при запущенном профиле (GUI шлёт полный payload)
      await request(app).put('/api/settings/automation').send({ profiles_dir: target }).expect(200);
    } finally {
      profiles.updateStatus(createdProfileId, 'stopped');
    }
  });

  it('PUT profiles_dir "" reset is also 409 while a profile is running', async () => {
    const target = path.join(tmpDir, 'reset-guard-profiles');
    await request(app).put('/api/settings/automation').send({ profiles_dir: target }).expect(200);
    createdProfileId = '__test_paths_reset_id';
    getDatabase().prepare(
      "INSERT INTO profiles (id, number, name, platform, fingerprint_seed, user_agent, screen_resolution, hardware_cores, hardware_memory, status) VALUES (?, 99998, '__test_paths_reset', 'windows', 'seed-test', 'Mozilla/5.0 test', '1920x1080', 8, 16, 'running')"
    ).run(createdProfileId);
    try {
      const res = await request(app).put('/api/settings/automation').send({ profiles_dir: '' }).expect(409);
      expect(res.body.code).toBe('PROFILES_RUNNING');
      expect(cfg.get('profiles_dir')).toBe(target);
    } finally {
      profiles.delete(createdProfileId);
      createdProfileId = null;
    }
    await request(app).put('/api/settings/automation').send({ profiles_dir: '' }).expect(200);
    expect(cfg.get('profiles_dir')).toBeNull();
  });

  it('PUT cloakbrowser_path accepts an existing file and rejects missing/relative', async () => {
    await request(app).put('/api/settings/automation').send({ cloakbrowser_path: fakeExe }).expect(200);
    expect(cfg.get('cloakbrowser_path')).toBe(fakeExe);
    await request(app).put('/api/settings/automation').send({ cloakbrowser_path: path.join(tmpDir, 'missing.exe') }).expect(400);
    await request(app).put('/api/settings/automation').send({ cloakbrowser_path: 'relative/chrome.exe' }).expect(400);
    // неизменное значение — no-op (не валидируется повторно)
    await request(app).put('/api/settings/automation').send({ cloakbrowser_path: fakeExe }).expect(200);
  });

  it('PUT cloakbrowser_path "" resets to auto-detection', async () => {
    await request(app).put('/api/settings/automation').send({ cloakbrowser_path: '' }).expect(200);
    expect(cfg.get('cloakbrowser_path')).toBeNull();
  });

  it('PUT without the fields does not touch stored values', async () => {
    await request(app).put('/api/settings/automation').send({ profiles_dir: path.join(tmpDir, 'keep'), cloakbrowser_path: fakeExe }).expect(200);
    await request(app).put('/api/settings/automation').send({ parallelLimit: 2 }).expect(200);
    expect(cfg.get('profiles_dir')).toBe(path.join(tmpDir, 'keep'));
    expect(cfg.get('cloakbrowser_path')).toBe(fakeExe);
    cfg.delete('profiles_dir');
    cfg.delete('cloakbrowser_path');
  });
});

describe('getBrowserPath — configured cloakbrowser_path (ТЗ-11 шаг 1)', () => {
  afterAll(() => {
    cfg.delete('cloakbrowser_path');
  });

  it('returns the configured existing file', async () => {
    cfg.set('cloakbrowser_path', fakeExe);
    await expect(getBrowserPath()).resolves.toBe(fakeExe);
  });

  it('throws BROWSER_PATH_MISSING when configured file is gone (no silent fallback)', async () => {
    cfg.set('cloakbrowser_path', path.join(tmpDir, 'gone.exe'));
    await expect(getBrowserPath()).rejects.toMatchObject({ code: 'BROWSER_PATH_MISSING' });
  });

  it('autoOnly ignores the configured path', async () => {
    cfg.set('cloakbrowser_path', path.join(tmpDir, 'gone.exe'));
    const detected = await getBrowserPath({ autoOnly: true });
    expect(detected).not.toBe(path.join(tmpDir, 'gone.exe'));
  });

  it('falls back to auto-detection when unset', async () => {
    cfg.delete('cloakbrowser_path');
    const detected = await getBrowserPath();
    // автопоиск: строка (найденный браузер) или null (не установлен)
    expect(detected === null || typeof detected === 'string').toBe(true);
  });
});

describe('profile-path — invalid stored profiles_dir falls back to default', () => {
  afterAll(() => {
    cfg.delete('profiles_dir');
  });

  it('relative stored value is ignored', () => {
    cfg.set('profiles_dir', 'relative/path');
    expect(getProfilesRootDir()).toContain('profiles');
    expect(path.isAbsolute(getProfilesRootDir())).toBe(true);
  });

  it('traversal stored value is ignored', () => {
    cfg.set('profiles_dir', `${tmpDir}${path.sep}..${path.sep}evil`);
    expect(getProfilesRootDir()).not.toContain('evil');
  });
});
