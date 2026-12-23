import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';
import https from 'https';
import { SocksClient } from 'socks';
import { EventEmitter } from 'events';

import proxiesRouter from '../../src/api/proxies.js';

const dbMod = require('../../src/db/index.js');
const { createSystemConfigQueries } = require('../../src/db/queries');

const PROXY_KEYS = [
  'distributeUsed',
  'distributeAll',
  'distributeConfirmTitle',
  'distributeConfirmMessage',
  'distributeChecked',
  'distributeWorking',
  'distributeFailed',
  'distributeProfiles',
  'distributeCheckbox',
  'distributeNoWorking',
  'distributePreviewError',
  'distributeSuccess',
  'distributeError',
  'previewRunning',
  'previewStopped',
  'previewTruncated',
  'alreadyRunning',
];

let tmpDir;
let app;
let ipifyCalls;
let rotationCalls;
let ipifyDelayMs = 0;

const origHttpRequest = http.request;
const origHttpGet = http.get;
const origHttpsGet = https.get;
const origSocksCreate = SocksClient.createConnection;

function makeRequestMock() {
  const req = new EventEmitter();
  req.end = vi.fn();
  req.destroy = vi.fn();
  req.setTimeout = vi.fn().mockImplementation((ms, cb) => { if (cb) req.once('timeout', cb); return req; });
  req.abort = vi.fn();
  req.emit = EventEmitter.prototype.emit.bind(req);
  return req;
}

function fakeResponse(body, statusCode = 200) {
  return {
    statusCode,
    on: (event, handler) => {
      if (event === 'data') handler(Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
      if (event === 'end') process.nextTick(handler);
      return fakeResponse(body, statusCode);
    },
  };
}

function mockNetwork() {
  const realHttpRequest = http.request;
  http.request = vi.fn((opts, cb) => {
    // Supertest сам использует http.request для тестовых запросов — пропускаем их.
    if (opts.method !== 'CONNECT') {
      return realHttpRequest(opts, cb);
    }
    // CONNECT через http.request: успех для всех хостов, кроме 'bad.com'
    const req = makeRequestMock();
    if (opts.host === 'bad.com') {
      process.nextTick(() => req.emit('error', new Error('ECONNREFUSED')));
    } else {
      process.nextTick(() => req.emit('connect', { statusCode: 200 }, new EventEmitter()));
    }
    return req;
  });

  https.get = vi.fn((url, opts, cb) => {
    if (String(url).includes('api.ipify.org')) {
      ipifyCalls++;
      setTimeout(() => cb(fakeResponse({ ip: '1.2.3.4' })), ipifyDelayMs);
      return { on: vi.fn() };
    }
    if (String(url).includes('/rotate')) rotationCalls.push(String(url));
    setTimeout(() => cb(fakeResponse({ ok: true, data: 'rotated' })), ipifyDelayMs);
    return { on: vi.fn() };
  });

  http.get = vi.fn((url, opts, cb) => {
    if (String(url).includes('/rotate')) rotationCalls.push(String(url));
    setTimeout(() => cb(fakeResponse({ status: 'success', timezone: 'Europe/Berlin', countryCode: 'DE', country: 'Germany' })), ipifyDelayMs);
    return { on: vi.fn() };
  });

  SocksClient.createConnection = vi.fn().mockRejectedValue(new Error('refused'));
}

function insertProxy({ host, port, type = 'http', proxy_rotation_url = null, username = null, password = null }) {
  const db = dbMod.getDatabase();
  const proxyQueries = dbMod.createProxyQueries(db);
  return proxyQueries.create({ type, host, port, proxy_rotation_url, username, password });
}

function insertProfile({ number, proxy_id = null, status = 'stopped', id = `p${number}` }) {
  const db = dbMod.getDatabase();
  const defaults = {
    id,
    number,
    name: `auto_${String(number).padStart(3, '0')}`,
    proxy_id,
    fingerprint_seed: `seed-${number}`,
    platform: 'windows',
    user_agent: 'Mozilla/5.0',
    screen_resolution: '1920x1080',
    hardware_cores: 4,
    hardware_memory: 8,
    status,
    profile_path: null,
  };
  db.prepare(`
    INSERT INTO profiles
      (id, number, name, proxy_id, fingerprint_seed, platform, user_agent,
       screen_resolution, hardware_cores, hardware_memory, status, profile_path)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    defaults.id, defaults.number, defaults.name, defaults.proxy_id,
    defaults.fingerprint_seed, defaults.platform, defaults.user_agent,
    defaults.screen_resolution, defaults.hardware_cores, defaults.hardware_memory,
    defaults.status, defaults.profile_path
  );
}

function getProfiles() {
  const db = dbMod.getDatabase();
  return dbMod.createProfileQueries(db).getAll();
}

function getProxyById(id) {
  const db = dbMod.getDatabase();
  return dbMod.createProxyQueries(db).getById(id);
}

function setProxyCheckParallel(value) {
  createSystemConfigQueries(dbMod.getDatabase()).set('proxy_check_parallel', String(value));
}

async function startPreview(app, mode, id) {
  const res = await request(app).post('/api/proxies/distribute/preview').send(id ? { mode, id } : { mode });
  return res;
}

async function waitForPreview(app, id, { waitField = 'status', timeoutMs = 5000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await request(app).get(`/api/proxies/distribute/preview/${id}`);
    const op = res.body;
    const done = waitField === 'completed_at'
      ? Boolean(op.completed_at)
      : ['completed', 'failed', 'stopped'].includes(op.status);
    if (done) return op;
    if (Date.now() > deadline) throw new Error(`preview operation ${id} did not finish`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

let origDataDir;
beforeEach(() => {
  ipifyCalls = 0;
  rotationCalls = [];
  ipifyDelayMs = 0;
  mockNetwork();

  origDataDir = process.env.MULTIMANAGER_DATA_DIR;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-distribution-test-'));
  process.env.MULTIMANAGER_DATA_DIR = tmpDir;
  dbMod.initDatabase();

  app = express();
  app.use(express.json());
  app.use('/api/proxies', proxiesRouter);
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    res.status(status).json(err.toJSON ? err.toJSON() : { error: err.message });
  });
});

afterEach(() => {
  proxiesRouter.clearPreviewOperations();
  dbMod.closeDatabase();
  if (origDataDir === undefined) delete process.env.MULTIMANAGER_DATA_DIR;
  else process.env.MULTIMANAGER_DATA_DIR = origDataDir;
  if (tmpDir) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
  http.request = origHttpRequest;
  http.get = origHttpGet;
  https.get = origHttpsGet;
  SocksClient.createConnection = origSocksCreate;
  vi.restoreAllMocks();
});

describe('preview: фоновая операция', () => {
  it('старт возвращает 202 с id, queued и бюджетом по формуле', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProxy({ host: 'p3.com', port: 1003 });
    insertProxy({ host: 'p4.com', port: 1004 });

    const res = await startPreview(app, 'all');

    expect(res.status).toBe(202);
    expect(res.body.id).toBeTruthy();
    expect(res.body.mode).toBe('all');
    expect(res.body.status).toBe('running');
    expect(res.body.stage).toBe('queued');
    expect(res.body.checked_count).toBe(0);
    expect(res.body.working_count).toBe(0);
    expect(res.body.failed_count).toBe(0);
    expect(res.body.working_proxy_ids).toEqual([]);
    expect(res.body.truncated).toBe(false);
    // 4 × 10000 / 5 (дефолт) + 60000
    expect(res.body.time_budget_ms).toBe(68000);

    await waitForPreview(app, res.body.id);
  });

  it('повторный POST с тем же id идемпотентен (202 с той же операцией)', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });

    const first = await startPreview(app, 'all');
    const second = await startPreview(app, 'all', first.body.id);

    expect(second.status).toBe(202);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.created_at).toBe(first.body.created_at);

    await waitForPreview(app, first.body.id);
  });

  it('активная операция блокирует новый POST: 409 ALREADY_RUNNING с operation_id', async () => {
    ipifyDelayMs = 80;
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProxy({ host: 'p3.com', port: 1003 });

    const first = await startPreview(app, 'all');
    expect(first.status).toBe(202);

    const conflictRes = await startPreview(app, 'used');
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.code).toBe('ALREADY_RUNNING');
    expect(conflictRes.body.details.operation_id).toBe(first.body.id);

    await waitForPreview(app, first.body.id);
  });

  it('GET списка и GET /:id отдают статус без секретов', async () => {
    ipifyDelayMs = 50;
    insertProxy({ host: 'ok.com', port: 1001, username: 'secret-user', password: 'secret-pass' });
    insertProxy({ host: 'bad.com', port: 1002 });

    const started = await startPreview(app, 'all');
    expect(started.status).toBe(202);

    const list = await request(app).get('/api/proxies/distribute/preview');
    expect(list.status).toBe(200);
    expect(list.body.some(op => op.id === started.body.id)).toBe(true);

    const op = await waitForPreview(app, started.body.id);
    expect(op).not.toHaveProperty('username');
    expect(op).not.toHaveProperty('password');
    expect(op.status).toBe('completed');
    expect(op.checked_count).toBe(2);
    expect(op.working_count).toBe(1);
    expect(op.failed_count).toBe(1);
    expect(op.working_proxy_ids).toEqual([1]);
    expect(op.completed_at).toBeTruthy();
  });

  it('неизвестная операция: GET /:id → 404, stop → 404', async () => {
    const missing = '00000000-0000-4000-8000-000000000000';
    const getRes = await request(app).get(`/api/proxies/distribute/preview/${missing}`);
    expect(getRes.status).toBe(404);
    const stopRes = await request(app).post(`/api/proxies/distribute/preview/${missing}/stop`);
    expect(stopRes.status).toBe(404);
  });

  it('stop завершённой операции → 409', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);
    expect(op.status).toBe('completed');

    const stopRes = await request(app).post(`/api/proxies/distribute/preview/${op.id}/stop`);
    expect(stopRes.status).toBe(409);
  });
});

describe('preview: выборка прокси по режиму', () => {
  it('used: берёт только уникальные прокси, назначенные профилям', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProxy({ host: 'p3.com', port: 1003 });
    insertProfile({ number: 1, proxy_id: 1 });
    insertProfile({ number: 2, proxy_id: 1 });
    insertProfile({ number: 3, proxy_id: 2 });

    const started = await startPreview(app, 'used');
    const op = await waitForPreview(app, started.body.id);

    expect(op.status).toBe('completed');
    expect(op.mode).toBe('used');
    expect(op.checked_count).toBe(2);
    expect(op.working_count).toBe(2);
    expect(op.failed_count).toBe(0);
    expect(op.working_proxy_ids).toEqual([1, 2]);
    expect(ipifyCalls).toBe(2);
  });

  it('all: берёт все прокси из таблицы независимо от использования', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProxy({ host: 'p3.com', port: 1003 });
    insertProfile({ number: 1, proxy_id: 1 });

    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);

    expect(op.checked_count).toBe(3);
    expect(op.working_proxy_ids).toEqual([1, 2, 3]);
    expect(ipifyCalls).toBe(3);
  });

  it('невалидный mode → 400', async () => {
    const res = await request(app).post('/api/proxies/distribute/preview').send({ mode: 'bogus' });
    expect(res.status).toBe(400);
  });
});

describe('preview: проверка и результаты', () => {
  it('нерабочие прокси исключаются из рабочего набора', async () => {
    insertProxy({ host: 'ok1.com', port: 1001 });
    insertProxy({ host: 'bad.com', port: 1002 });
    insertProxy({ host: 'ok3.com', port: 1003 });

    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);

    expect(op.checked_count).toBe(3);
    expect(op.working_count).toBe(2);
    expect(op.failed_count).toBe(1);
    expect(op.working_proxy_ids).toEqual([1, 3]);
  });

  it('ошибка одного check не прерывает остальные', async () => {
    insertProxy({ host: 'ok1.com', port: 1001 });
    insertProxy({ host: 'boom.com', port: 1002, proxy_rotation_url: 'http://10.0.0.1/rotate' });
    insertProxy({ host: 'ok3.com', port: 1003 });

    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);

    expect(op.checked_count).toBe(3);
    expect(op.working_proxy_ids).toEqual([1, 3]);
    expect(op.failed_count).toBe(1);
    expect(ipifyCalls).toBe(2);
  });

  it('ошибка ротации помечает прокси нерабочим (is_active=0)', async () => {
    insertProxy({ host: 'boom.com', port: 1002, proxy_rotation_url: 'http://10.0.0.1/rotate' });

    const started = await startPreview(app, 'all');
    await waitForPreview(app, started.body.id);

    expect(getProxyById(1).is_active).toBe(0);
  });

  it('ротация выполняется до проверки соединения', async () => {
    insertProxy({ host: 'rot.com', port: 1001, proxy_rotation_url: 'https://api.rot.com/rotate' });
    insertProxy({ host: 'plain.com', port: 1002 });

    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);

    expect(op.working_proxy_ids.slice().sort()).toEqual([1, 2]);
    expect(rotationCalls).toEqual(['https://api.rot.com/rotate']);
    expect(https.get.mock.calls[0][0]).toContain('/rotate');
  });

  it('обновляет технические поля проверки; location — только при одиночной проверке', async () => {
    insertProxy({ host: 'ok.com', port: 1001 });
    insertProxy({ host: 'bad.com', port: 1002 });

    const started = await startPreview(app, 'all');
    await waitForPreview(app, started.body.id);

    const ok = getProxyById(1);
    expect(ok.is_active).toBe(1);
    expect(ok.last_ip).toBe('1.2.3.4');
    // timezone в preview пропускается намеренно
    expect(ok.location).toBeNull();

    const bad = getProxyById(2);
    expect(bad.is_active).toBe(0);

    // одиночная проверка по-прежнему обновляет location
    await request(app).post('/api/proxies/1/check');
    expect(getProxyById(1).location).toBe('DE(Germany)');
  });

  it('preview не изменяет proxy_id профилей', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, proxy_id: 1 });
    insertProfile({ number: 2, proxy_id: 2 });
    insertProfile({ number: 3, proxy_id: null });

    const started = await startPreview(app, 'all');
    await waitForPreview(app, started.body.id);

    const profiles = getProfiles();
    expect(profiles.map(p => p.proxy_id)).toEqual([1, 2, null]);
  });

  it('возвращает profiles_count без записей при пустом списке профилей', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });

    const started = await startPreview(app, 'all');
    const op = await waitForPreview(app, started.body.id);

    expect(op.profiles_count).toBe(0);
  });
});

describe('preview: параллелизм и бюджет', () => {
  it('формула бюджета N×10000/parallel+60000', () => {
    expect(proxiesRouter.previewTimeBudgetMs(4, 1)).toBe(100000);
    expect(proxiesRouter.previewTimeBudgetMs(5, 5)).toBe(70000);
    expect(proxiesRouter.previewTimeBudgetMs(3, 2)).toBe(75000);
    expect(proxiesRouter.previewTimeBudgetMs(0, 5)).toBe(60000);
  });

  it('parallel читается из system_config (подмена меняет бюджет следующей операции)', async () => {
    for (let i = 1; i <= 4; i++) insertProxy({ host: `p${i}.com`, port: 1000 + i });

    const defaultOp = await startPreview(app, 'all');
    expect(defaultOp.body.time_budget_ms).toBe(68000); // parallel=5
    await waitForPreview(app, defaultOp.body.id);

    setProxyCheckParallel(2);
    const wideOp = await startPreview(app, 'all');
    expect(wideOp.body.time_budget_ms).toBe(80000); // 4×10000/2+60000
    await waitForPreview(app, wideOp.body.id);
  });

  it('дефолт proxy_check_parallel=5 сеется при инициализации БД', () => {
    const value = createSystemConfigQueries(dbMod.getDatabase()).get('proxy_check_parallel');
    expect(value).toBe('5');
  });

  it('исчерпание бюджета завершает операцию как completed + truncated', async () => {
    vi.useFakeTimers();
    try {
      https.get = vi.fn((url, opts, cb) => {
        setTimeout(() => cb(fakeResponse({ ip: '1.2.3.4' })), 40000);
        return { on: vi.fn() };
      });

      for (let i = 1; i <= 4; i++) insertProxy({ host: `p${i}.com`, port: 1000 + i });
      setProxyCheckParallel(1); // бюджет = 4×10000/1 + 60000 = 100000 мс

      const operation = proxiesRouter.startPreviewOperation('all');
      expect(operation.time_budget_ms).toBe(100000);

      await vi.advanceTimersByTimeAsync(120000);

      const final = proxiesRouter.getPreviewOperations().get(operation.id);
      expect(final.status).toBe('completed');
      expect(final.truncated).toBe(true);
      expect(final.checked_count).toBeLessThan(4);
      expect(final.checked_count).toBe(3);
    } finally {
      proxiesRouter.clearPreviewOperations();
      vi.useRealTimers();
    }
  });
});

describe('preview: остановка', () => {
  it('stop прекращает брать новые прокси; distribute работает с частичным списком', async () => {
    ipifyDelayMs = 60;
    setProxyCheckParallel(1);
    for (let i = 1; i <= 5; i++) insertProxy({ host: `p${i}.com`, port: 1000 + i });
    insertProfile({ number: 1, proxy_id: null });
    insertProfile({ number: 2, proxy_id: null });

    const started = await startPreview(app, 'all');
    expect(started.status).toBe(202);

    // даём первой проверке улететь в сеть
    await new Promise(resolve => setTimeout(resolve, 20));

    const stopRes = await request(app).post(`/api/proxies/distribute/preview/${started.body.id}/stop`);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.status).toBe('stopped');
    expect(stopRes.body.stage).toBe('stop_requested');

    const op = await waitForPreview(app, started.body.id, { waitField: 'completed_at' });
    expect(op.status).toBe('stopped');
    expect(op.stage).toBe('stopped');
    expect(op.checked_count).toBeGreaterThanOrEqual(1);
    expect(op.checked_count).toBeLessThan(5);
    for (const id of op.working_proxy_ids) {
      expect([1, 2, 3, 4, 5]).toContain(id);
    }

    const distribute = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: op.working_proxy_ids,
    });
    expect(distribute.status).toBe(200);
  });

  it('во время дренажа после stop новый preview запрещён (409 ALREADY_RUNNING)', async () => {
    ipifyDelayMs = 80;
    setProxyCheckParallel(1);
    for (let i = 1; i <= 3; i++) insertProxy({ host: `p${i}.com`, port: 1000 + i });

    const started = await startPreview(app, 'all');
    await new Promise(resolve => setTimeout(resolve, 20));

    const stopRes = await request(app).post(`/api/proxies/distribute/preview/${started.body.id}/stop`);
    expect(stopRes.body.status).toBe('stopped');

    // Воркер ещё летит в сеть: новая операция не должна стартовать в это окно.
    const second = await startPreview(app, 'all');
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('ALREADY_RUNNING');
    expect(second.body.details.operation_id).toBe(started.body.id);

    await waitForPreview(app, started.body.id, { waitField: 'completed_at' });

    // После дренажа новая операция разрешена.
    const third = await startPreview(app, 'all');
    expect(third.status).toBe(202);
    await waitForPreview(app, third.body.id);
  });

  it('повторный stop → 409', async () => {
    ipifyDelayMs = 60;
    setProxyCheckParallel(1);
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });

    const started = await startPreview(app, 'all');
    await new Promise(resolve => setTimeout(resolve, 20));

    const first = await request(app).post(`/api/proxies/distribute/preview/${started.body.id}/stop`);
    expect(first.status).toBe(200);
    const second = await request(app).post(`/api/proxies/distribute/preview/${started.body.id}/stop`);
    expect(second.status).toBe(409);

    await waitForPreview(app, started.body.id, { waitField: 'completed_at' });
  });
});

describe('single check: точность сообщений об ошибках', () => {
  it('ошибка ротации → 502 «Ошибка ротации»', async () => {
    insertProxy({ host: 'rot.com', port: 1001, proxy_rotation_url: 'http://10.0.0.1/rotate' });

    const res = await request(app).post('/api/proxies/1/check');

    expect(res.status).toBe(502);
    expect(res.body.error).toBe('Ошибка ротации');
  });

  it('рабочий прокси без ротации → 200 ok:true', async () => {
    insertProxy({ host: 'ok.com', port: 1001 });

    const res = await request(app).post('/api/proxies/1/check');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.ip).toBe('1.2.3.4');
  });

  it('нерабочий прокси без ротации → 200 ok:false (не 502)', async () => {
    insertProxy({ host: 'bad.com', port: 1002 });

    const res = await request(app).post('/api/proxies/1/check');

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(false);
  });
});

describe('distribute: валидация', () => {
  it('рабочие ID не из допустимого источника режима → 400 и назначения не меняются', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, proxy_id: 1 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'used',
      working_proxy_ids: [2],
    });

    expect(res.status).toBe(400);
    expect(getProfiles()[0].proxy_id).toBe(1);
  });

  it('пустой список рабочих прокси → 400 и назначения сохраняются', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProfile({ number: 1, proxy_id: 1 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [],
    });

    expect(res.status).toBe(400);
    expect(getProfiles()[0].proxy_id).toBe(1);
  });

  it('рабочие ID из допустимого источника проходят валидацию', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, proxy_id: 1 });
    insertProfile({ number: 2, proxy_id: 2 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'used',
      working_proxy_ids: [1, 2],
    });

    expect(res.status).toBe(200);
  });
});

describe('distribute: алгоритм распределения', () => {
  it('назначает всем профилям только рабочие прокси, без повторов внутри цикла и с перезапуском цикла', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, proxy_id: null });
    insertProfile({ number: 2, proxy_id: null });
    insertProfile({ number: 3, proxy_id: null });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1, 2],
    });

    expect(res.status).toBe(200);
    const assignments = getProfiles().map(p => p.proxy_id);
    expect(assignments).toEqual([1, 2, 1]);
    for (const id of assignments) {
      expect([1, 2]).toContain(id);
    }
  });

  it('включает профили без прокси и запущенные профили', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, proxy_id: 1 });
    insertProfile({ number: 2, proxy_id: null });
    insertProfile({ number: 3, proxy_id: 2, status: 'running' });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'used',
      working_proxy_ids: [1, 2],
    });

    expect(res.status).toBe(200);
    const profiles = getProfiles();
    expect(profiles.map(p => p.proxy_id)).toEqual([1, 2, 1]);
    expect(profiles[2].status).toBe('running');
  });

  it('успешный ответ содержит итоговые количества', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProxy({ host: 'p3.com', port: 1003 });
    insertProfile({ number: 1, proxy_id: null });
    insertProfile({ number: 2, proxy_id: null });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1, 2, 3],
    });

    expect(res.status).toBe(200);
    expect(res.body.assigned_profiles).toBe(2);
    expect(res.body.used_proxies).toBe(3);
  });
});

describe('distribute: целевая выборка (ТЗ-16 п.10)', () => {
  const uuidA = '11111111-1111-4111-8111-111111111111';
  const uuidB = '22222222-2222-4222-8222-222222222222';
  const uuidC = '33333333-3333-4333-8333-333333333333';
  const uuidMissing = '99999999-9999-4999-8999-999999999999';

  it('preview: profiles_count — размер выборки profile_ids, а не всех профилей', async () => {
    insertProfile({ number: 1, id: uuidA });
    insertProfile({ number: 2, id: uuidB });
    insertProfile({ number: 3, id: uuidC });

    const res = await request(app).post('/api/proxies/distribute/preview').send({
      mode: 'all',
      profile_ids: [uuidA, uuidC],
    });

    expect(res.status).toBe(202);
    expect(res.body.profiles_count).toBe(2);
    expect(res.body.profile_ids).toEqual([uuidA, uuidC]);
    expect(res.body.only_without_proxy).toBe(false);
    await waitForPreview(app, res.body.id, { waitField: 'completed_at' });
  });

  it('preview: only_without_proxy учитывается в profiles_count', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProfile({ number: 1, id: uuidA, proxy_id: null });
    insertProfile({ number: 2, id: uuidB, proxy_id: 1 });

    const res = await request(app).post('/api/proxies/distribute/preview').send({
      mode: 'all',
      only_without_proxy: true,
    });

    expect(res.status).toBe(202);
    expect(res.body.profiles_count).toBe(1);
    expect(res.body.only_without_proxy).toBe(true);
    await waitForPreview(app, res.body.id, { waitField: 'completed_at' });
  });

  it('preview без опций: profiles_count — все профили (поведение прежнее)', async () => {
    insertProfile({ number: 1, id: uuidA });
    insertProfile({ number: 2, id: uuidB });

    const res = await request(app).post('/api/proxies/distribute/preview').send({ mode: 'all' });

    expect(res.status).toBe(202);
    expect(res.body.profiles_count).toBe(2);
    expect(res.body.profile_ids).toBeNull();
    await waitForPreview(app, res.body.id, { waitField: 'completed_at' });
  });

  it('distribute: назначает только profile_ids, остальные аккаунты не трогаются', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, id: uuidA, proxy_id: null });
    insertProfile({ number: 2, id: uuidB, proxy_id: null });
    insertProfile({ number: 3, id: uuidC, proxy_id: 2 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1],
      profile_ids: [uuidA, uuidB],
    });

    expect(res.status).toBe(200);
    expect(res.body.assigned_profiles).toBe(2);
    const byId = Object.fromEntries(getProfiles().map(p => [p.id, p.proxy_id]));
    expect(byId[uuidA]).toBe(1);
    expect(byId[uuidB]).toBe(1);
    expect(byId[uuidC]).toBe(2); // не тронут
  });

  it('distribute: only_without_proxy не переписывает профили с прокси', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, id: uuidA, proxy_id: null });
    insertProfile({ number: 2, id: uuidB, proxy_id: 2 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1, 2],
      only_without_proxy: true,
    });

    expect(res.status).toBe(200);
    expect(res.body.assigned_profiles).toBe(1);
    const byId = Object.fromEntries(getProfiles().map(p => [p.id, p.proxy_id]));
    expect([1, 2]).toContain(byId[uuidA]);
    expect(byId[uuidB]).toBe(2); // с прокси — не тронут
  });

  it('distribute: оба фильтра вместе — пересечение', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProxy({ host: 'p2.com', port: 1002 });
    insertProfile({ number: 1, id: uuidA, proxy_id: null });   // подходит
    insertProfile({ number: 2, id: uuidB, proxy_id: null });   // нет прокси, но не выделен
    insertProfile({ number: 3, id: uuidC, proxy_id: 2 });      // выделен, но с прокси

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1],
      profile_ids: [uuidA, uuidC],
      only_without_proxy: true,
    });

    expect(res.status).toBe(200);
    expect(res.body.assigned_profiles).toBe(1);
    const byId = Object.fromEntries(getProfiles().map(p => [p.id, p.proxy_id]));
    expect(byId[uuidA]).toBe(1);
    expect(byId[uuidB]).toBeNull();
    expect(byId[uuidC]).toBe(2);
  });

  it('distribute: фильтр без совпадений → 400, назначения не меняются', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProfile({ number: 1, id: uuidA, proxy_id: null });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1],
      profile_ids: [uuidMissing],
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/фильтр/);
    expect(getProfiles()[0].proxy_id).toBeNull();
  });

  it('distribute: only_without_proxy, когда у всех есть прокси → 400', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });
    insertProfile({ number: 1, id: uuidA, proxy_id: 1 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1],
      only_without_proxy: true,
    });

    expect(res.status).toBe(400);
    expect(getProfiles()[0].proxy_id).toBe(1);
  });

  it('distribute без фильтров при пустой БД — прежнее поведение: 200, assigned 0', async () => {
    insertProxy({ host: 'p1.com', port: 1001 });

    const res = await request(app).post('/api/proxies/distribute').send({
      mode: 'all',
      working_proxy_ids: [1],
    });

    expect(res.status).toBe(200);
    expect(res.body.assigned_profiles).toBe(0);
  });
});

describe('i18n: ключи распределения есть во всех локалях', () => {
  it.each(['ru', 'en', 'zh'])('%s.json содержит ключи popup и ошибок', (locale) => {
    const file = path.join(__dirname, '..', '..', 'gui', 'src', 'renderer', 'i18n', `${locale}.json`);
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of PROXY_KEYS) {
      expect(json.proxies).toHaveProperty(key);
      expect(typeof json.proxies[key]).toBe('string');
      expect(json.proxies[key].length).toBeGreaterThan(0);
    }
  });
});
