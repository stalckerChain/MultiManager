import { describe, it, expect, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const { initDatabase, getDatabase } = require('../../src/db');
initDatabase();

const { createSystemConfigQueries } = require('../../src/db/queries');
const cfg = createSystemConfigQueries(getDatabase());

const app = express();
app.use(express.json());
app.use('/api/settings', require('../../src/api/settings'));

afterAll(() => {
  cfg.set('task_start_delay_min', '0');
  cfg.set('task_start_delay_max', '0');
});

describe('task_start_delay (ТЗ-12 шаг 6)', () => {
  it('seeded 0/0 by schema', () => {
    expect(cfg.get('task_start_delay_min')).toBe('0');
    expect(cfg.get('task_start_delay_max')).toBe('0');
  });

  it('GET returns taskStartDelayMin/Max', async () => {
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.taskStartDelayMin).toBe(0);
    expect(res.body.taskStartDelayMax).toBe(0);
  });

  it('PUT accepts 0..3600 with min <= max', async () => {
    await request(app).put('/api/settings/automation')
      .send({ task_start_delay_min: 3, task_start_delay_max: 10 }).expect(200);
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.taskStartDelayMin).toBe(3);
    expect(res.body.taskStartDelayMax).toBe(10);
  });

  it('PUT min > max → 400', async () => {
    await request(app).put('/api/settings/automation')
      .send({ task_start_delay_min: 20, task_start_delay_max: 5 }).expect(400);
  });

  it('PUT out of range → 400', async () => {
    await request(app).put('/api/settings/automation').send({ task_start_delay_min: -1 }).expect(400);
    await request(app).put('/api/settings/automation').send({ task_start_delay_max: 3601 }).expect(400);
    await request(app).put('/api/settings/automation').send({ task_start_delay_max: 'abc' }).expect(400);
  });

  it('частичный PUT сверяется с сохранённым вторым значением', async () => {
    await request(app).put('/api/settings/automation')
      .send({ task_start_delay_min: 2, task_start_delay_max: 8 }).expect(200);
    // min=9 > сохранённый max=8 → 400
    await request(app).put('/api/settings/automation').send({ task_start_delay_min: 9 }).expect(400);
    // max=1 < сохранённый min=2 → 400
    await request(app).put('/api/settings/automation').send({ task_start_delay_max: 1 }).expect(400);
    // валидное частичное обновление
    await request(app).put('/api/settings/automation').send({ task_start_delay_max: 12 }).expect(200);
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.taskStartDelayMin).toBe(2);
    expect(res.body.taskStartDelayMax).toBe(12);
  });

  it('сброс 0/0 работает', async () => {
    await request(app).put('/api/settings/automation')
      .send({ task_start_delay_min: 0, task_start_delay_max: 0 }).expect(200);
    const res = await request(app).get('/api/settings/automation').expect(200);
    expect(res.body.taskStartDelayMin).toBe(0);
    expect(res.body.taskStartDelayMax).toBe(0);
  });
});
