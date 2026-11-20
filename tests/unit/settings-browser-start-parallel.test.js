import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const { initDatabase, getDatabase } = require('../../src/db');
initDatabase();

const { createSystemConfigQueries, readIntConfig } = require('../../src/db/queries');
const cfg = createSystemConfigQueries(getDatabase());

const app = express();
app.use(express.json());
app.use('/api/settings', require('../../src/api/settings'));

afterAll(() => {
  cfg.set('browser_start_parallel', '3');
});

describe('browser_start_parallel (ТЗ-11 шаг 3)', () => {
  it('seeded with default 3 by schema', () => {
    expect(cfg.get('browser_start_parallel')).toBe('3');
  });

  it('GET returns browserStartParallel', async () => {
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.browserStartParallel).toBe(3);
  });

  it('PUT accepts 1..10 and rejects out-of-range', async () => {
    await request(app).put('/api/settings/automation').send({ browser_start_parallel: 5 }).expect(200);
    expect(cfg.get('browser_start_parallel')).toBe('5');
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.browserStartParallel).toBe(5);
    await request(app).put('/api/settings/automation').send({ browser_start_parallel: 0 }).expect(400);
    await request(app).put('/api/settings/automation').send({ browser_start_parallel: 11 }).expect(400);
    await request(app).put('/api/settings/automation').send({ browser_start_parallel: 'abc' }).expect(400);
    expect(cfg.get('browser_start_parallel')).toBe('5');
  });

  it('readIntConfig clamps direct DB writes above max to fallback', () => {
    cfg.set('browser_start_parallel', '99');
    expect(readIntConfig(getDatabase(), 'browser_start_parallel', 3, 10)).toBe(3);
    cfg.set('browser_start_parallel', '0');
    expect(readIntConfig(getDatabase(), 'browser_start_parallel', 3, 10)).toBe(3);
    cfg.set('browser_start_parallel', '7');
    expect(readIntConfig(getDatabase(), 'browser_start_parallel', 3, 10)).toBe(7);
  });

  it('PUT without the field keeps the stored value', async () => {
    cfg.set('browser_start_parallel', '4');
    await request(app).put('/api/settings/automation').send({ parallelLimit: 2 }).expect(200);
    expect(cfg.get('browser_start_parallel')).toBe('4');
  });
});
