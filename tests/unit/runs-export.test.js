import { describe, it, expect, beforeEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createTables } from '../../src/db/schema';
import { createProjectQueries, createRunQueries, createRunTaskQueries, createMatrixQueries, createProfileQueries } from '../../src/db/queries';
import { createRunsRouter } from '../../src/api/runs';
import { getRunLogsDir, sanitizeLogName } from '../../src/logger';

// ТЗ-14 шаг 4: экспорт отчёта и лог задачи
describe('GET /api/runs/:id/export и /tasks/:taskId/log', () => {
  let db, app, runQueries, runTaskQueries, runId, runDir, logPath;

  beforeAll(() => {
    // каталоги логов создаются setup-ом в изолированном temp
    fs.mkdirSync(getRunLogsDir(), { recursive: true });
  });

  afterAll(() => {
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  });

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    createTables(db);

    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('p1', 7, 'auto_001', 's1', 'windows', 'ua', '1920x1080', 4, 8);
    db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('p2', 8, 'auto_002', 's2', 'windows', 'ua', '1920x1080', 4, 8);

    const projects = createProjectQueries(db);
    projects.sync([{ name: 'concrete', display_name: 'Concrete' }]);

    const matrix = createMatrixQueries(db);
    runQueries = createRunQueries(db);
    runTaskQueries = createRunTaskQueries(db);

    const run = runQueries.create({ name: 'Report Run', parallel_limit: 2 });
    runId = run.id;
    runTaskQueries.batchInsert(runId, [
      { project_name: 'concrete', profile_id: 'p1' },
      { project_name: 'concrete', profile_id: 'p2' },
    ]);
    // p1: лог есть; p2: log_file_path не заполнен (лог отсутствует)
    runDir = path.join(getRunLogsDir(), sanitizeLogName(runId, 'run'));
    fs.mkdirSync(runDir, { recursive: true });
    logPath = path.join(runDir, 'auto_001.log');
    fs.writeFileSync(logPath, 'line one\r\nline two\r\n', 'utf8');
    db.prepare('UPDATE run_tasks SET log_file_path = ?, error_message = ?, attempts = 2 WHERE profile_id = ? AND run_id = ?')
      .run(logPath, 'boom: something failed', 'p1', runId);

    app = express();
    app.use(express.json());
    app.use('/api/runs', createRunsRouter({
      db,
      runQueries,
      runTaskQueries,
      matrixQueries: matrix,
      projectQueries: projects,
      profileQueries: createProfileQueries(db),
    }));
  });

  describe('export', () => {
    it('404 для несуществующего ранса', async () => {
      const res = await request(app).get('/api/runs/nope/export');
      expect(res.status).toBe(404);
    });

    it('отдаёт text/plain: шапка, таблица задач, разделители логов', async () => {
      const res = await request(app).get(`/api/runs/${runId}/export`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/plain/);

      const text = res.text;
      // шапка: имя, статус, даты, счётчики
      expect(text).toContain('=== MULTI MANAGER - RUN REPORT ===');
      expect(text).toContain('Name:      Report Run');
      expect(text).toMatch(/Status:\s+\w+/);
      expect(text).toMatch(/Progress:\s+\d+\/\d+/);
      // таблица задач
      expect(text).toContain('=== TASKS ===');
      expect(text).toContain('auto_001');
      expect(text).toContain('concrete');
      expect(text).toContain('boom: something failed');
      // разделитель лога: === <профиль> (ID <n>) ===
      expect(text).toContain('=== auto_001 (ID 7) ===');
      expect(text).toContain('line one');
      expect(text).toContain('line two');
      // отсутствующий лог — пометка
      expect(text).toContain('=== auto_002 (ID 8) ===');
      expect(text).toContain('[лог отсутствует]');
    });

    it('путь log_file_path вне каталога ранса не читается (path traversal)', async () => {
      const outside = path.join(getRunLogsDir(), '..', 'secret.txt');
      fs.writeFileSync(outside, 'TOP SECRET', 'utf8');
      try {
        db.prepare('UPDATE run_tasks SET log_file_path = ? WHERE profile_id = ? AND run_id = ?')
          .run(outside, 'p2', runId);
        const res = await request(app).get(`/api/runs/${runId}/export`);
        expect(res.status).toBe(200);
        expect(res.text).not.toContain('TOP SECRET');
        expect(res.text).toContain('[лог отсутствует]');
      } finally {
        fs.rmSync(outside, { force: true });
      }
    });
  });

  describe('task log', () => {
    it('404 для несуществующего ранса', async () => {
      const res = await request(app).get('/api/runs/nope/tasks/1/log');
      expect(res.status).toBe(404);
    });

    it('404 для задачи из другого ранса', async () => {
      const other = runQueries.create({ name: 'Other' });
      const tasks = runTaskQueries.getByRunId(runId);
      const res = await request(app).get(`/api/runs/${other.id}/tasks/${tasks[0].id}/log`);
      expect(res.status).toBe(404);
    });

    it('возвращает содержимое лога', async () => {
      const tasks = runTaskQueries.getByRunId(runId);
      const task = tasks.find(t => t.profile_id === 'p1');
      const res = await request(app).get(`/api/runs/${runId}/tasks/${task.id}/log`);
      expect(res.status).toBe(200);
      expect(res.body.missing).toBe(false);
      expect(res.body.content).toContain('line one');
    });

    it('нет log_file_path или файла → missing: true', async () => {
      const tasks = runTaskQueries.getByRunId(runId);
      const task = tasks.find(t => t.profile_id === 'p2');
      const res = await request(app).get(`/api/runs/${runId}/tasks/${task.id}/log`);
      expect(res.status).toBe(200);
      expect(res.body.missing).toBe(true);
    });

    it('путь вне каталога ранса → 400 (отказ)', async () => {
      const outside = path.join(getRunLogsDir(), '..', 'secret2.txt');
      fs.writeFileSync(outside, 'TOP SECRET 2', 'utf8');
      try {
        db.prepare('UPDATE run_tasks SET log_file_path = ? WHERE profile_id = ? AND run_id = ?')
          .run(outside, 'p1', runId);
        const tasks = runTaskQueries.getByRunId(runId);
        const task = tasks.find(t => t.profile_id === 'p1');
        const res = await request(app).get(`/api/runs/${runId}/tasks/${task.id}/log`);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Invalid log path');
      } finally {
        fs.rmSync(outside, { force: true });
      }
    });
  });
});
