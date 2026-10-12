import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { initDatabase, getDatabase } = require('../../src/db');
const {
  createSystemConfigQueries,
  createScheduleQueries,
  createScheduledRunQueries,
  createRunQueries,
  createProjectQueries,
} = require('../../src/db/queries');
const { createSchedulesRouter } = require('../../src/api/schedules.js');
const telegram = require('../../src/notify/telegram.js');

const TOKEN = '123456789:AAHfaketokenfakefakefakefakefake';
const CHAT = '555';

let db, app, sq, srq, runQ;
let launchCalls;
let originalLaunchRun;
let sentMessages;
let queuedUpdates;
let updateWaiters;

function makeFetchMock() {
  return vi.fn((url, opts) => {
    const method = String(url).split('/').pop();
    const body = opts?.body ? JSON.parse(opts.body) : {};
    if (method === 'getUpdates') {
      return new Promise((resolve, reject) => {
        const respond = () => {
          if (queuedUpdates.length === 0) return false;
          const result = queuedUpdates.splice(0);
          resolve({ ok: true, json: async () => ({ ok: true, result }) });
          return true;
        };
        if (respond()) return;
        updateWaiters.push(respond);
        if (opts?.signal) {
          opts.signal.addEventListener('abort', () => reject(new Error('This operation was aborted')));
        }
      });
    }
    sentMessages.push({ method, payload: body });
    return Promise.resolve({
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 100 + sentMessages.length, chat: { id: body.chat_id } } }),
    });
  });
}

function queueUpdates(updates) {
  queuedUpdates.push(...updates);
  const waiters = updateWaiters.splice(0);
  for (const w of waiters) w();
}

async function waitFor(fn, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor timeout');
}

describe('Telegram callback: missed → execute (integration)', () => {
  beforeAll(() => {
    const launcher = require('../../src/executor/launcher');
    originalLaunchRun = launcher.launchRun;
    launchCalls = [];
    launcher.launchRun = (runId) => {
      launchCalls.push(runId);
      return Promise.resolve({ status: 'started' });
    };

    db = initDatabase();
    db.pragma('foreign_keys = ON');
    app = express();
    app.use(express.json());
    app.use('/api/schedules', createSchedulesRouter());
    sq = createScheduleQueries(db);
    srq = createScheduledRunQueries(db);
    runQ = createRunQueries(db);
  });

  afterAll(() => {
    const launcher = require('../../src/executor/launcher');
    launcher.launchRun = originalLaunchRun;
  });

  beforeEach(() => {
    sentMessages = [];
    queuedUpdates = [];
    updateWaiters = [];
    launchCalls.length = 0;
    global.fetch = makeFetchMock();
    const config = createSystemConfigQueries(db);
    config.set('telegram_enabled', '1');
    config.set('telegram_bot_token', TOKEN);
    config.set('telegram_chat_ids', JSON.stringify([CHAT]));
    createProjectQueries(db).sync([{ name: 'tg_proj1', display_name: 'TgProj1' }]);
    db.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('tg_p1',1,'tg_auto_001','s','windows','ua','1920x1080',4,8)`).run();
    telegram.start(db);
  });

  afterEach(() => {
    telegram.stop();
    const config = createSystemConfigQueries(db);
    config.delete('telegram_enabled');
    config.delete('telegram_bot_token');
    config.delete('telegram_chat_ids');
  });

  function seed() {
    const r = sq.createWithTemplate(
      { name: 'TgSched', time_of_day: '09:00', days_of_week: [1], is_active: true },
      [{ project_name: 'tg_proj1', profile_id: 'tg_p1' }]
    );
    const missed = srq.create({
      schedule_id: r.schedule.id,
      planned_start_at: new Date(Date.now() - 86400000).toISOString(),
      status: 'missed',
    });
    return { scheduleId: r.schedule.id, missed };
  }

  function cleanup(scheduleId, runId) {
    if (runId) {
      db.pragma('foreign_keys = OFF');
      db.prepare('DELETE FROM run_tasks WHERE run_id = ?').run(runId);
      db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
      db.prepare('DELETE FROM scheduled_runs WHERE actual_run_id = ?').run(runId);
      db.pragma('foreign_keys = ON');
    }
    if (scheduleId) {
      db.pragma('foreign_keys = OFF');
      db.prepare('DELETE FROM scheduled_runs WHERE schedule_id = ?').run(scheduleId);
      db.prepare('DELETE FROM schedules WHERE id = ?').run(scheduleId);
      db.pragma('foreign_keys = ON');
    }
  }

  it('callback «Выполнить» меняет статус слота, создаёт run и чистит кнопки', async () => {
    const { scheduleId, missed } = seed();

    // 1) missed-уведомление с кнопками приходит по событию broadcast
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: srq.getById(missed.id) });
    const notification = sentMessages.find((m) => m.method === 'sendMessage');
    expect(notification.payload.text).toContain('TgSched');
    expect(notification.payload.reply_markup.inline_keyboard[0][0].callback_data).toBe(`exec:${scheduleId}:${missed.id}`);

    // 2) нажатие «Выполнить» выполняет ту же логику, что HTTP execute
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-1',
        data: `exec:${scheduleId}:${missed.id}`,
        message: { chat: { id: CHAT }, message_id: 42, text: '⏰ Пропущен слот' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));

    const slot = srq.getById(missed.id);
    expect(slot.status).toBe('executed');
    expect(slot.actual_run_id).toBeTruthy();
    const run = runQ.getById(slot.actual_run_id);
    expect(run.status).toBe('pending');
    expect(run.total_tasks).toBe(1);
    const tasks = db.prepare('SELECT project_name, profile_id, status FROM run_tasks WHERE run_id = ?').all(run.id);
    expect(tasks).toEqual([{ project_name: 'tg_proj1', profile_id: 'tg_p1', status: 'pending' }]);
    expect(launchCalls).toEqual([run.id]);

    // кнопки убраны, итог показан
    const edit = sentMessages.find((m) => m.method === 'editMessageText');
    expect(edit.payload.message_id).toBe(42);
    expect(edit.payload.reply_markup.inline_keyboard).toEqual([]);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Запуск создан');

    // 3) слот больше не в списке missed; HTTP-контракт не изменён
    const missedRes = await request(app).get('/api/schedules/missed');
    expect(missedRes.status).toBe(200);
    expect(missedRes.body.items.find((i) => i.id === missed.id)).toBeUndefined();

    // 4) следующий будущий слот создан
    const slots = srq.getByScheduleId(scheduleId);
    expect(slots.some((s) => s.status === 'scheduled' && s.planned_start_at > new Date().toISOString())).toBe(true);

    cleanup(scheduleId, run.id);
  });

  it('callback «Отклонить» отклоняет слот, run не создаётся', async () => {
    const { scheduleId, missed } = seed();

    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-2',
        data: `dismiss:${scheduleId}:${missed.id}`,
        message: { chat: { id: CHAT }, message_id: 43, text: '⏰ Пропущен слот' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));

    const slot = srq.getById(missed.id);
    expect(slot.status).toBe('dismissed');
    expect(launchCalls).toHaveLength(0);
    const edit = sentMessages.find((m) => m.method === 'editMessageText');
    expect(edit.payload.reply_markup.inline_keyboard).toEqual([]);

    const missedRes = await request(app).get('/api/schedules/missed');
    expect(missedRes.body.items.find((i) => i.id === missed.id)).toBeUndefined();

    cleanup(scheduleId, null);
  });

  it('HTTP execute и кнопка используют одну логику: повторный execute по executed-слоту даёт 409', async () => {
    const { scheduleId, missed } = seed();

    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-3',
        data: `exec:${scheduleId}:${missed.id}`,
        message: { chat: { id: CHAT }, message_id: 44, text: '⏰ Пропущен слот' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));
    const runId = srq.getById(missed.id).actual_run_id;

    const res = await request(app).post(`/api/schedules/${scheduleId}/runs/${missed.id}/execute`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INVALID_STATUS');
    expect(launchCalls).toHaveLength(1);

    cleanup(scheduleId, runId);
  });
});
