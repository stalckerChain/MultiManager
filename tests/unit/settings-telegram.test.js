import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const { initDatabase, getDatabase } = require('../../src/db');
initDatabase();

const { createSystemConfigQueries } = require('../../src/db/queries');

const app = express();
app.use(express.json());
app.use('/api/settings', require('../../src/api/settings'));

describe('GET /api/settings/automation — Telegram-поля', () => {
  let config;

  beforeAll(() => {
    config = createSystemConfigQueries(getDatabase());
  });

  afterAll(() => {
    config.delete('telegram_enabled');
    config.delete('telegram_bot_token');
    config.delete('telegram_chat_ids');
  });

  it('по умолчанию: выключено, токена нет, чатов нет', async () => {
    config.delete('telegram_enabled');
    config.delete('telegram_bot_token');
    config.delete('telegram_chat_ids');
    const res = await request(app).get('/api/settings/automation');
    expect(res.status).toBe(200);
    expect(res.body.telegramEnabled).toBe(false);
    expect(res.body.telegramHasToken).toBe(false);
    expect(res.body.telegramChatIds).toEqual([]);
  });

  it('сохранённые значения отдаются, токен не возвращается', async () => {
    config.set('telegram_enabled', '1');
    config.set('telegram_bot_token', '123456789:AAHfaketokenfakefakefakefakefake');
    config.set('telegram_chat_ids', JSON.stringify(['555', -1001234567890]));
    const res = await request(app).get('/api/settings/automation');
    expect(res.status).toBe(200);
    expect(res.body.telegramEnabled).toBe(true);
    expect(res.body.telegramHasToken).toBe(true);
    expect(res.body.telegramChatIds).toEqual(['555', '-1001234567890']);
    expect(res.body.telegram_bot_token).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('AAHfaketokenfakefakefakefakefake');
  });
});

describe('PUT /api/settings/automation — Telegram-поля', () => {
  let config;

  beforeAll(() => {
    config = createSystemConfigQueries(getDatabase());
  });

  afterAll(() => {
    config.delete('telegram_enabled');
    config.delete('telegram_bot_token');
    config.delete('telegram_chat_ids');
  });

  it('сохраняет enabled/token/chat_ids', async () => {
    const res = await request(app)
      .put('/api/settings/automation')
      .send({
        telegram_enabled: true,
        telegram_bot_token: '123456789:AAHfaketokenfakefakefakefakefake',
        telegram_chat_ids: ['555', '-1001234567890'],
      });
    expect(res.status).toBe(200);
    expect(config.get('telegram_enabled')).toBe('1');
    expect(config.get('telegram_bot_token')).toBe('123456789:AAHfaketokenfakefakefakefakefake');
    expect(JSON.parse(config.get('telegram_chat_ids'))).toEqual(['555', '-1001234567890']);
  });

  it('400 при некорректном формате токена', async () => {
    const res = await request(app)
      .put('/api/settings/automation')
      .send({ telegram_bot_token: 'not-a-token' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/telegram_bot_token/);
    // прежний токен не затёрт
    expect(config.get('telegram_bot_token')).toBe('123456789:AAHfaketokenfakefakefakefakefake');
  });

  it('400 при нечисловых chat_ids', async () => {
    const res = await request(app)
      .put('/api/settings/automation')
      .send({ telegram_chat_ids: ['abc'] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/telegram_chat_ids/);
  });

  it('400 при неверном telegram_enabled', async () => {
    const res = await request(app)
      .put('/api/settings/automation')
      .send({ telegram_enabled: 'maybe' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/telegram_enabled/);
  });

  it('пустой токен очищает сохранённый', async () => {
    const res = await request(app)
      .put('/api/settings/automation')
      .send({ telegram_bot_token: '' });
    expect(res.status).toBe(200);
    expect(config.get('telegram_bot_token')).toBeNull();
  });

  it('отсутствие токена в запросе не затирает сохранённый', async () => {
    config.set('telegram_bot_token', '123456789:AAHfaketokenfakefakefakefakefake');
    const res = await request(app)
      .put('/api/settings/automation')
      .send({ telegram_enabled: false });
    expect(res.status).toBe(200);
    expect(config.get('telegram_bot_token')).toBe('123456789:AAHfaketokenfakefakefakefakefake');
    expect(config.get('telegram_enabled')).toBe('0');
  });

  it('сид дефолта: telegram_enabled=0 при первичной инициализации схемы', async () => {
    const Database = require('better-sqlite3');
    const { createTables, migrateTables } = require('../../src/db/schema');
    const fresh = new Database(':memory:');
    createTables(fresh);
    migrateTables(fresh);
    const freshConfig = createSystemConfigQueries(fresh);
    expect(freshConfig.get('telegram_enabled')).toBe('0');
    expect(freshConfig.get('telegram_bot_token')).toBeNull();
  });
});
