import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import os from 'os';

const { createTables, migrateTables } = require('../../src/db/schema');
const { createSystemConfigQueries, createScheduleQueries, createScheduledRunQueries, createRunQueries, createRunTaskQueries, createMatrixQueries, createProjectQueries, readIntConfig } = require('../../src/db/queries');
const { createRunsRouter } = require('../../src/api/runs');

function newDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  createTables(db);
  migrateTables(db);
  return db;
}

function seedMatrix(db) {
  const profiles = `INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  db.prepare(profiles).run('p1', 1, 'auto_001', 's1', 'windows', 'ua', '1920x1080', 4, 8);
  db.prepare(profiles).run('p2', 2, 'auto_002', 's2', 'windows', 'ua', '1920x1080', 4, 8);
  const projects = createProjectQueries(db);
  projects.sync([{ name: 'concrete', display_name: 'Concrete' }]);
  const matrix = createMatrixQueries(db);
  matrix.batchUpdate([
    { project_name: 'concrete', profile_id: 'p1', is_enabled: 1 },
    { project_name: 'concrete', profile_id: 'p2', is_enabled: 1 },
  ]);
  return matrix;
}

describe('readIntConfig', () => {
  let db;
  beforeEach(() => { db = newDb(); });

  it('валидное целое → значение', () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', '4');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2)).toBe(4);
  });

  it('пустое/битое значение → fallback', () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', 'x');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2)).toBe(2);
    createSystemConfigQueries(db).set('default_run_parallel_limit', '');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2)).toBe(2);
    createSystemConfigQueries(db).set('default_run_parallel_limit', '2.5');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2)).toBe(2);
    createSystemConfigQueries(db).set('default_run_parallel_limit', '0');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2)).toBe(2);
  });

  it('отсутствующий ключ → fallback', () => {
    expect(readIntConfig(db, 'default_schedule_max_attempts', 3)).toBe(3);
  });

  it('значение выше max → fallback (защита от ручной правки БД)', () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', '99');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2, 20)).toBe(2);
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '99');
    expect(readIntConfig(db, 'default_schedule_max_attempts', 3, 5)).toBe(3);
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '6');
    expect(readIntConfig(db, 'default_schedule_max_attempts', 3, 5)).toBe(3);
  });

  it('значение на границе max допустимо', () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', '20');
    expect(readIntConfig(db, 'default_run_parallel_limit', 2, 20)).toBe(20);
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '5');
    expect(readIntConfig(db, 'default_schedule_max_attempts', 3, 5)).toBe(5);
  });
});

describe('POST /api/runs — default_run_parallel_limit', () => {
  let db, app, runQueries;
  beforeEach(() => {
    db = newDb();
    const matrix = seedMatrix(db);
    runQueries = createRunQueries(db);
    app = express();
    app.use(express.json());
    app.use('/api/runs', createRunsRouter({
      db,
      runQueries,
      runTaskQueries: createRunTaskQueries(db),
      matrixQueries: matrix,
    }));
  });

  it('новый run без лимита берёт дефолт из конфига', async () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', '5');
    const res = await request(app).post('/api/runs').send({ name: 'R' });
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(5);
  });

  it('явный лимит в запросе приоритетнее дефолта', async () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', '5');
    const res = await request(app).post('/api/runs').send({ name: 'R', parallel_limit: 1 });
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(1);
  });

  it('смена дефолта не меняет существующие runs', async () => {
    const res1 = await request(app).post('/api/runs').send({ name: 'R1' });
    expect(runQueries.getById(res1.body.run_id).parallel_limit).toBe(2);
    createSystemConfigQueries(db).set('default_run_parallel_limit', '7');
    const res2 = await request(app).post('/api/runs').send({ name: 'R2' });
    expect(runQueries.getById(res2.body.run_id).parallel_limit).toBe(7);
    expect(runQueries.getById(res1.body.run_id).parallel_limit).toBe(2);
  });

  it('битый конфиг → дефолт 2', async () => {
    createSystemConfigQueries(db).set('default_run_parallel_limit', 'garbage');
    const res = await request(app).post('/api/runs').send({ name: 'R' });
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(2);
  });
});

describe('Создание schedule — default_schedule_parallel_limit', () => {
  let db, sq;
  beforeEach(() => {
    db = newDb();
    sq = createScheduleQueries(db);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    createProjectQueries(db).sync([{ name: 'proj1', display_name: 'Proj1' }]);
  });

  it('новое расписание без лимита берёт дефолт из конфига', () => {
    createSystemConfigQueries(db).set('default_schedule_parallel_limit', '6');
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const tmpl = createRunQueries(db).getById(r.templateRunId);
    expect(tmpl.parallel_limit).toBe(6);
  });

  it('явный лимит приоритетнее дефолта', () => {
    createSystemConfigQueries(db).set('default_schedule_parallel_limit', '6');
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true, parallel_limit: 3 }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const tmpl = createRunQueries(db).getById(r.templateRunId);
    expect(tmpl.parallel_limit).toBe(3);
  });

  it('битый конфиг → дефолт 2', () => {
    createSystemConfigQueries(db).set('default_schedule_parallel_limit', 'zzz');
    const r = sq.createWithTemplate({ name: 'S', time_of_day: '09:00', days_of_week: [1], is_active: true }, [{ project_name: 'proj1', profile_id: 'p1' }]);
    const tmpl = createRunQueries(db).getById(r.templateRunId);
    expect(tmpl.parallel_limit).toBe(2);
  });
});

describe('Ретраи — default_schedule_max_attempts', () => {
  let db, srq;
  beforeEach(() => {
    db = newDb();
    srq = createScheduledRunQueries(db);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
    createProjectQueries(db).sync([{ name: 'proj1', display_name: 'Proj1' }]);
    db.prepare(`INSERT INTO runs (id, name, status, parallel_limit) VALUES ('tmpl-1','Tmpl','template',2)`).run();
    db.prepare(`INSERT INTO run_tasks (run_id, project_name, profile_id, status) VALUES ('tmpl-1','proj1','p1','pending')`).run();
    db.prepare(`INSERT INTO schedules (id, name, template_run_id, time_of_day, days_of_week, is_active) VALUES ('s1','S','tmpl-1','09:00','[1]',1)`).run();
  });

  it('max_attempts = 1 → сразу failed', () => {
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '1');
    const c = srq.create({ schedule_id: 's1', planned_start_at: new Date().toISOString(), status: 'scheduled' });
    const claimed = srq.claim(c.id);
    const r = srq.markRetryOrFailed(claimed.id, 'temp');
    expect(r.status).toBe('failed');
    expect(r.attempt_count).toBe(0);
  });

  it('max_attempts = 5 → до 5 попыток, задержки 1/5/15/15/15', () => {
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '5');
    const c = srq.create({ schedule_id: 's1', planned_start_at: new Date().toISOString(), status: 'scheduled' });
    let current = srq.claim(c.id);
    const delays = [];
    for (let i = 1; i <= 4; i++) {
      const r = srq.markRetryOrFailed(current.id, 'temp');
      expect(r.status).toBe('scheduled');
      expect(r.attempt_count).toBe(i);
      const expectedDelay = [1, 5, 15, 15][i - 1];
      const actual = (new Date(r.next_retry_at) - new Date(r.last_error_at)) / 60000;
      expect(Math.round(actual)).toBe(expectedDelay);
      delays.push(Math.round(actual));
      current = srq.claim(r.id);
      expect(current).not.toBeNull();
    }
    expect(delays).toEqual([1, 5, 15, 15]);
    // пятая попытка: nextAttempt = 5 >= 5 → failed
    const final = srq.markRetryOrFailed(current.id, 'temp');
    expect(final.status).toBe('failed');
    expect(final.attempt_count).toBe(4);
  });

  it('дефолт 3 → прежнее поведение', () => {
    const c = srq.create({ schedule_id: 's1', planned_start_at: new Date().toISOString(), status: 'scheduled' });
    let current = srq.claim(c.id);
    const r1 = srq.markRetryOrFailed(current.id, 'temp');
    expect(r1.status).toBe('scheduled');
    current = srq.claim(r1.id);
    const r2 = srq.markRetryOrFailed(current.id, 'temp');
    expect(r2.status).toBe('scheduled');
    current = srq.claim(r2.id);
    const r3 = srq.markRetryOrFailed(current.id, 'temp');
    expect(r3.status).toBe('failed');
  });

  it('понижение max_attempts на лету: scheduled-строка с attempt_count >= max закрывается в failed', () => {
    // строка с 2 попытками висит в scheduled (retry отложен)
    const c = srq.create({ schedule_id: 's1', planned_start_at: new Date().toISOString(), status: 'scheduled' });
    let current = srq.claim(c.id);
    current = srq.markRetryOrFailed(current.id, 'temp'); // attempt 1
    current = srq.claim(current.id);
    current = srq.markRetryOrFailed(current.id, 'temp'); // attempt 2, scheduled
    expect(current.status).toBe('scheduled');
    expect(current.attempt_count).toBe(2);

    // пользователь понизил лимит до 1
    createSystemConfigQueries(db).set('default_schedule_max_attempts', '1');

    // свип закрывает осиротевшую строку
    const closed = srq.closeOrphanedAtAttemptLimit(1);
    expect(closed.length).toBe(1);
    expect(closed[0].id).toBe(current.id);
    expect(closed[0].status).toBe('failed');
    expect(srq.getById(current.id).status).toBe('failed');

    // повторный свип идемпотентен
    expect(srq.closeOrphanedAtAttemptLimit(1).length).toBe(0);
  });

  it('свип не трогает строки в пределах лимита', () => {
    const c = srq.create({ schedule_id: 's1', planned_start_at: new Date().toISOString(), status: 'scheduled' });
    const current = srq.claim(c.id);
    const r = srq.markRetryOrFailed(current.id, 'temp'); // attempt 1, лимит 3
    expect(r.status).toBe('scheduled');
    expect(srq.closeOrphanedAtAttemptLimit(3).length).toBe(0);
    expect(srq.getById(r.id).status).toBe('scheduled');
  });
});

describe('GET/PUT /api/settings/automation — дефолты создания', () => {
  let tmpDir, origDataDir, app;

  beforeEach(() => {
    origDataDir = process.env.MULTIMANAGER_DATA_DIR;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-default-limits-'));
    process.env.MULTIMANAGER_DATA_DIR = tmpDir;
    const { initDatabase } = require('../../src/db');
    initDatabase();
    app = express();
    app.use(express.json());
    app.use('/api/settings', require('../../src/api/settings'));
  });

  afterEach(() => {
    const { closeDatabase } = require('../../src/db');
    closeDatabase();
    if (origDataDir === undefined) delete process.env.MULTIMANAGER_DATA_DIR;
    else process.env.MULTIMANAGER_DATA_DIR = origDataDir;
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('GET отдаёт дефолты 2/2/3 и дефолт retry 1 при чистой БД', async () => {
    const res = await request(app).get('/api/settings/automation');
    expect(res.status).toBe(200);
    expect(res.body.defaultRunParallelLimit).toBe(2);
    expect(res.body.defaultScheduleParallelLimit).toBe(2);
    expect(res.body.defaultScheduleMaxAttempts).toBe(3);
    expect(res.body.defaultRetryParallelLimit).toBe(1);
  });

  it('GET отдаёт сохранённые значения', async () => {
    const cfg = createSystemConfigQueries(require('../../src/db').getDatabase());
    cfg.set('default_run_parallel_limit', '4');
    cfg.set('default_schedule_parallel_limit', '6');
    cfg.set('default_schedule_max_attempts', '5');
    cfg.set('default_retry_parallel_limit', '8');
    const res = await request(app).get('/api/settings/automation');
    expect(res.body.defaultRunParallelLimit).toBe(4);
    expect(res.body.defaultScheduleParallelLimit).toBe(6);
    expect(res.body.defaultScheduleMaxAttempts).toBe(5);
    expect(res.body.defaultRetryParallelLimit).toBe(8);
  });

  it('PUT сохраняет все три поля', async () => {
    const res = await request(app).put('/api/settings/automation').send({
      stAuto0Path: 'C:\\fake\\stAuto0',
      pythonPath: 'C:\\fake\\python.exe',
      default_run_parallel_limit: 4,
      default_schedule_parallel_limit: 7,
      default_schedule_max_attempts: 2,
      default_retry_parallel_limit: 6,
    });
    expect(res.status).toBe(200);
    const cfg = createSystemConfigQueries(require('../../src/db').getDatabase());
    expect(cfg.get('default_run_parallel_limit')).toBe('4');
    expect(cfg.get('default_schedule_parallel_limit')).toBe('7');
    expect(cfg.get('default_schedule_max_attempts')).toBe('2');
    expect(cfg.get('default_retry_parallel_limit')).toBe('6');
  });

  it('PUT вне диапазона → 400 без записи', async () => {
    for (const bad of [0, 21, 'x']) {
      const res = await request(app).put('/api/settings/automation').send({
        stAuto0Path: 'C:\\fake\\stAuto0',
        pythonPath: 'C:\\fake\\python.exe',
        default_run_parallel_limit: bad,
      });
      expect(res.status).toBe(400);
    }
    const res2 = await request(app).put('/api/settings/automation').send({
      stAuto0Path: 'C:\\fake\\stAuto0',
      pythonPath: 'C:\\fake\\python.exe',
      default_schedule_max_attempts: 6,
    });
    expect(res2.status).toBe(400);
    for (const bad of [0, 21, 'x']) {
      const res = await request(app).put('/api/settings/automation').send({
        stAuto0Path: 'C:\\fake\\stAuto0',
        pythonPath: 'C:\\fake\\python.exe',
        default_retry_parallel_limit: bad,
      });
      expect(res.status).toBe(400);
    }
    const cfg = createSystemConfigQueries(require('../../src/db').getDatabase());
    expect(cfg.get('default_run_parallel_limit')).toBe('2');
    expect(cfg.get('default_schedule_max_attempts')).toBe('3');
    expect(cfg.get('default_retry_parallel_limit')).toBe('1');
  });

  it('каждое поле опционально независимо', async () => {
    const res = await request(app).put('/api/settings/automation').send({
      stAuto0Path: 'C:\\fake\\stAuto0',
      pythonPath: 'C:\\fake\\python.exe',
      default_schedule_parallel_limit: 9,
    });
    expect(res.status).toBe(200);
    const cfg = createSystemConfigQueries(require('../../src/db').getDatabase());
    expect(cfg.get('default_run_parallel_limit')).toBe('2');
    expect(cfg.get('default_schedule_max_attempts')).toBe('3');
    expect(cfg.get('default_schedule_parallel_limit')).toBe('9');
    expect(cfg.get('default_retry_parallel_limit')).toBe('1');
  });
});

describe.each([
  ['retry', 'retry'],
  ['duplicate', 'duplicate'],
])('POST /api/runs/:id/%s — default_retry_parallel_limit', (_label, mode) => {
  let db, app, runQueries;

  function seedSourceRun() {
    // исходный прогон с двумя pending-задачами: retry возьмёт их как
    // не-success, duplicate — все; режимы расходятся только этим
    return runQueries.createWithTasks(
      { name: 'Src', parallel_limit: 4 },
      [
        { project_name: 'concrete', profile_id: 'p1' },
        { project_name: 'concrete', profile_id: 'p2' },
      ]
    );
  }

  beforeEach(() => {
    db = newDb();
    const matrix = seedMatrix(db);
    runQueries = createRunQueries(db);
    app = express();
    app.use(express.json());
    app.use('/api/runs', createRunsRouter({
      db,
      runQueries,
      runTaskQueries: createRunTaskQueries(db),
      matrixQueries: matrix,
    }));
  });

  it(`${mode} без лимита берёт дефолт из конфига`, async () => {
    createSystemConfigQueries(db).set('default_retry_parallel_limit', '7');
    const src = seedSourceRun();
    const res = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(7);
  });

  it('явный лимит в запросе приоритетнее дефолта', async () => {
    createSystemConfigQueries(db).set('default_retry_parallel_limit', '7');
    const src = seedSourceRun();
    const res = await request(app).post(`/api/runs/${src.id}/${mode}`).send({ parallel_limit: 3 });
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(3);
  });

  it('смена дефолта влияет только на новые прогоны', async () => {
    createSystemConfigQueries(db).set('default_retry_parallel_limit', '3');
    const src = seedSourceRun();
    const first = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(runQueries.getById(first.body.run_id).parallel_limit).toBe(3);
    createSystemConfigQueries(db).set('default_retry_parallel_limit', '9');
    const second = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(runQueries.getById(second.body.run_id).parallel_limit).toBe(9);
    expect(runQueries.getById(first.body.run_id).parallel_limit).toBe(3);
  });

  it('битый конфиг → дефолт 1', async () => {
    createSystemConfigQueries(db).set('default_retry_parallel_limit', 'garbage');
    const src = seedSourceRun();
    const res = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(1);
  });

  it('значение выше 20 в конфиге → дефолт 1 (защита от ручной правки БД)', async () => {
    createSystemConfigQueries(db).set('default_retry_parallel_limit', '50');
    const src = seedSourceRun();
    const res = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(1);
  });

  it('дефолт 1 → прежнее поведение', async () => {
    const src = seedSourceRun();
    const res = await request(app).post(`/api/runs/${src.id}/${mode}`).send({});
    expect(res.status).toBe(201);
    expect(runQueries.getById(res.body.run_id).parallel_limit).toBe(1);
  });
});
