import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { createTables } from '../../src/db/schema';
import { createProfileDataQueries, createProfileQueries } from '../../src/db/queries';
import { createInternalProfileDataRouter } from '../../src/api/internal-profile-data';
import { setToken, authMiddleware } from '../../src/api/auth';

// src/api/internal-profile-data.js — CommonJS и тянет errors.js через нативный
// require; vite-импорт дал бы другую копию класса и instanceof не сработал бы.
const require = createRequire(import.meta.url);
const { ApiError } = require('../../src/api/errors');

function createProfile(db) {
  db.prepare(`INSERT INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','seed1','windows','ua','1920x1080',4,8)`).run();
}

// Продакшн-обработчик ошибок: без err.toJSON() тесты не увидят code/details
function errorMiddleware(err, req, res, next) {
  if (err instanceof ApiError) {
    return res.status(err.status).json(err.toJSON());
  }
  res.status(500).json({ error: 'Внутренняя ошибка сервера', code: 'INTERNAL_ERROR' });
}

describe('Internal profile-data API (KV stAuto0)', () => {
  let db, profileDataQueries, profileQueries, app;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    createTables(db);
    profileDataQueries = createProfileDataQueries(db);
    profileQueries = createProfileQueries(db);
    createProfile(db);

    app = express();
    // Лимит как в проде (1mb) — наша проверка 256 КБ должна срабатывать раньше express
    app.use(express.json({ limit: '1mb' }));
    app.use('/api/internal/profile-data', createInternalProfileDataRouter({
      profileDataQueries,
      profileQueries,
      skipLocalhostCheck: true,
    }));
    app.use(errorMiddleware);
  });

  it('PUT → GET round-trip: тот же JSON (вложенный, с юникодом)', async () => {
    const value = { last_run: '2026-10-12', flags: { a: true, b: [1, 2, 3] }, note: 'данные профиля — 😀 ✓' };
    const put = await request(app).put('/api/internal/profile-data/p1').send({ value });
    expect(put.status).toBe(200);
    expect(put.body.profile_id).toBe('p1');
    expect(put.body.updated_at).toBeTruthy();
    // value в ответе PUT не возвращается
    expect(put.body.value).toBeUndefined();

    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.status).toBe(200);
    expect(get.body.profile_id).toBe('p1');
    expect(get.body.value).toEqual(value);
    expect(get.body.updated_at).toBeTruthy();
  });

  it('PUT → PUT: перезапись целиком, без merge', async () => {
    await request(app).put('/api/internal/profile-data/p1').send({ value: { a: 1, b: 2 } });
    const put2 = await request(app).put('/api/internal/profile-data/p1').send({ value: { a: 3 } });
    expect(put2.status).toBe(200);

    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.body.value).toEqual({ a: 3 });
  });

  it('value: null — валидный JSON, round-trip', async () => {
    await request(app).put('/api/internal/profile-data/p1').send({ value: null });
    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.status).toBe(200);
    expect(get.body.value).toBeNull();
  });

  it('DELETE чистит запись; повторный GET/DELETE → 404 NO_DATA', async () => {
    await request(app).put('/api/internal/profile-data/p1').send({ value: { a: 1 } });

    const del = await request(app).delete('/api/internal/profile-data/p1');
    expect(del.status).toBe(204);

    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.status).toBe(404);
    expect(get.body.code).toBe('NO_DATA');

    const del2 = await request(app).delete('/api/internal/profile-data/p1');
    expect(del2.status).toBe(404);
    expect(del2.body.code).toBe('NO_DATA');
  });

  it('GET без данных → 404 NO_DATA (профиль есть)', async () => {
    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.status).toBe(404);
    expect(get.body.code).toBe('NO_DATA');
  });

  it('несуществующий профиль → 404 NOT_FOUND на GET/PUT/DELETE', async () => {
    const get = await request(app).get('/api/internal/profile-data/nope');
    expect(get.status).toBe(404);
    expect(get.body.code).toBe('NOT_FOUND');
    expect(get.body.error).toBe('Профиль не найден');

    const put = await request(app).put('/api/internal/profile-data/nope').send({ value: { a: 1 } });
    expect(put.status).toBe(404);
    expect(put.body.code).toBe('NOT_FOUND');

    const del = await request(app).delete('/api/internal/profile-data/nope');
    expect(del.status).toBe(404);
    expect(del.body.code).toBe('NOT_FOUND');
  });

  it('PUT без value → 400', async () => {
    const put = await request(app).put('/api/internal/profile-data/p1').send({});
    expect(put.status).toBe(400);
    expect(put.body.details[0].field).toBe('value');
  });

  it('ровно 262144 байта проходит', async () => {
    const filler = 'x'.repeat(262144 - JSON.stringify({ filler: '' }).length);
    const value = { filler };
    expect(Buffer.byteLength(JSON.stringify(value), 'utf8')).toBe(262144);

    const put = await request(app).put('/api/internal/profile-data/p1').send({ value });
    expect(put.status).toBe(200);

    const get = await request(app).get('/api/internal/profile-data/p1');
    expect(get.status).toBe(200);
    expect(get.body.value.filler.length).toBe(filler.length);
  });

  it('262145 байт → 400 VALUE_TOO_LARGE с фактическим размером', async () => {
    const filler = 'x'.repeat(262144 - JSON.stringify({ filler: '' }).length + 1);
    const value = { filler };
    expect(Buffer.byteLength(JSON.stringify(value), 'utf8')).toBe(262145);

    const put = await request(app).put('/api/internal/profile-data/p1').send({ value });
    expect(put.status).toBe(400);
    expect(put.body.code).toBe('VALUE_TOO_LARGE');
    expect(put.body.details.size).toBe(262145);
    expect(put.body.details.limit).toBe(262144);
  });

  it('~300 КБ: срабатывает наш 400 VALUE_TOO_LARGE, а не 413 от express', async () => {
    const value = { filler: 'x'.repeat(300000) };
    const put = await request(app).put('/api/internal/profile-data/p1').send({ value });
    expect(put.status).toBe(400);
    expect(put.body.code).toBe('VALUE_TOO_LARGE');
  });

  it('каскад: удаление профиля удаляет запись profile_data', async () => {
    await request(app).put('/api/internal/profile-data/p1').send({ value: { a: 1 } });
    expect(profileDataQueries.get('p1')).toBeTruthy();

    profileQueries.delete('p1');
    expect(profileDataQueries.get('p1')).toBeUndefined();
  });

  it('auth: без токена → 401, с токеном → 200', async () => {
    setToken('test-token-123');
    const authApp = express();
    authApp.use(express.json());
    authApp.use(authMiddleware);
    authApp.use('/api/internal/profile-data', createInternalProfileDataRouter({
      profileDataQueries,
      profileQueries,
      skipLocalhostCheck: true,
    }));
    authApp.use(errorMiddleware);

    const noToken = await request(authApp).get('/api/internal/profile-data/p1');
    expect(noToken.status).toBe(401);

    await request(app).put('/api/internal/profile-data/p1').send({ value: { a: 1 } });
    const withToken = await request(authApp)
      .get('/api/internal/profile-data/p1')
      .set('Authorization', 'Bearer test-token-123');
    expect(withToken.status).toBe(200);
    expect(withToken.body.value).toEqual({ a: 1 });
  });

  it('localhost-guard: запрос не с localhost → 403', async () => {
    const guardApp = express();
    guardApp.use(express.json());
    // подменяем req.ip до роутера — supertest ходит с 127.0.0.1
    guardApp.use((req, _res, next) => {
      Object.defineProperty(req, 'ip', { value: '203.0.113.10', configurable: true });
      next();
    });
    guardApp.use('/api/internal/profile-data', createInternalProfileDataRouter({
      profileDataQueries,
      profileQueries,
    }));
    guardApp.use(errorMiddleware);

    const res = await request(guardApp).get('/api/internal/profile-data/p1');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Only localhost allowed');
  });
});
