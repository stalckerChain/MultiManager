import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const { initDatabase, getDatabase } = require('../../src/db');
initDatabase();

const { createProfileQueries, createRunQueries } = require('../../src/db/queries');

const app = express();
app.use(express.json());
app.use('/api/settings', require('../../src/api/settings'));

const db = getDatabase();
const profiles = createProfileQueries(db);
const runs = createRunQueries(db);

const createdProfileIds = [];
const createdRunIds = [];

afterAll(() => {
  for (const id of createdRunIds) {
    try { db.prepare('DELETE FROM runs WHERE id = ?').run(id); } catch { /* ignore */ }
  }
  for (const id of createdProfileIds) {
    try { profiles.delete(id); } catch { /* ignore */ }
  }
});

describe('GET /api/settings/dataset/switchable — guard переключения датасета (ТЗ-18)', () => {
  it('ничего не запущено → 200 {switchable:true}', async () => {
    const res = await request(app).get('/api/settings/dataset/switchable').expect(200);
    expect(res.body.switchable).toBe(true);
  });

  it('есть running-профиль → 409 PROFILES_RUNNING', async () => {
    const p = profiles.create({
      name: 'ds-guard-profile',
      fingerprint_seed: 'ds-guard-seed',
      platform: 'windows',
      user_agent: 'ua',
      screen_resolution: '1920x1080',
      hardware_cores: 4,
      hardware_memory: 8,
    });
    createdProfileIds.push(p.id);
    db.prepare("UPDATE profiles SET status = 'running' WHERE id = ?").run(p.id);

    const res = await request(app).get('/api/settings/dataset/switchable').expect(409);
    expect(res.body.switchable).toBe(false);
    expect(res.body.code).toBe('PROFILES_RUNNING');
    expect(res.body.error).toMatch(/профил/i);

    db.prepare("UPDATE profiles SET status = 'stopped' WHERE id = ?").run(p.id);
  });

  it('идёт прогон → 409 RUNS_RUNNING', async () => {
    const r = runs.create({ name: 'ds-guard-run', status: 'running' });
    createdRunIds.push(r.id);

    const res = await request(app).get('/api/settings/dataset/switchable').expect(409);
    expect(res.body.switchable).toBe(false);
    expect(res.body.code).toBe('RUNS_RUNNING');
    expect(res.body.error).toMatch(/прогон/i);

    db.prepare("UPDATE runs SET status = 'cancelled' WHERE id = ?").run(r.id);
  });

  it('после остановки снова → switchable:true', async () => {
    const res = await request(app).get('/api/settings/dataset/switchable').expect(200);
    expect(res.body.switchable).toBe(true);
  });
});
