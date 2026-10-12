import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import os from 'os';

const { initDatabase, getDatabase, closeDatabase } = require('../../src/db');
const { createSystemConfigQueries } = require('../../src/db/queries');

let tmpDir;
let origDataDir;
let app;

beforeEach(() => {
  origDataDir = process.env.MULTIMANAGER_DATA_DIR;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-proxy-check-parallel-'));
  process.env.MULTIMANAGER_DATA_DIR = tmpDir;
  initDatabase();

  app = express();
  app.use(express.json());
  app.use('/api/settings', require('../../src/api/settings'));
});

afterEach(() => {
  closeDatabase();
  if (origDataDir === undefined) delete process.env.MULTIMANAGER_DATA_DIR;
  else process.env.MULTIMANAGER_DATA_DIR = origDataDir;
  if (tmpDir) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
});

describe('GET /api/settings/automation — proxyCheckParallel', () => {
  it('отдаёт дефолт 5 при чистой БД', async () => {
    const res = await request(app).get('/api/settings/automation');
    expect(res.status).toBe(200);
    expect(res.body.proxyCheckParallel).toBe(5);
  });

  it('отдаёт сохранённое значение', async () => {
    createSystemConfigQueries(getDatabase()).set('proxy_check_parallel', '7');
    const res = await request(app).get('/api/settings/automation');
    expect(res.body.proxyCheckParallel).toBe(7);
  });

  it('некорректное значение в конфиге откатывается к дефолту', async () => {
    createSystemConfigQueries(getDatabase()).set('proxy_check_parallel', '99');
    const res = await request(app).get('/api/settings/automation');
    expect(res.body.proxyCheckParallel).toBe(5);
  });
});

describe('PUT /api/settings/automation — proxy_check_parallel', () => {
  it('сохраняет значение в system_config', async () => {
    const res = await request(app).put('/api/settings/automation').send({
      stAuto0Path: 'C:\\fake\\stAuto0',
      pythonPath: 'C:\\fake\\python.exe',
      proxy_check_parallel: 3,
    });
    expect(res.status).toBe(200);
    expect(createSystemConfigQueries(getDatabase()).get('proxy_check_parallel')).toBe('3');
  });

  it('значение вне 1..10 → 400 без записи', async () => {
    for (const bad of [0, 11, 'x']) {
      const res = await request(app).put('/api/settings/automation').send({
        stAuto0Path: 'C:\\fake\\stAuto0',
        pythonPath: 'C:\\fake\\python.exe',
        proxy_check_parallel: bad,
      });
      expect(res.status).toBe(400);
      expect(createSystemConfigQueries(getDatabase()).get('proxy_check_parallel')).toBe('5');
    }
  });
});
