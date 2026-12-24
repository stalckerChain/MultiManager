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
const { createRunsRouter } = require('../../src/api/runs.js');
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
    if (method === 'setMyCommands') {
      // ТЗ-19: меню команд — не сообщение чату, в sentMessages не попадает.
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, result: { ok: true } }) });
    }
    sentMessages.push({ method, payload: body, message_id: 100 + sentMessages.length + 1 });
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
    app.use('/api/runs', createRunsRouter());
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

  function cleanupRuns(runIds) {
    for (const runId of runIds) {
      if (!runId) continue;
      db.pragma('foreign_keys = OFF');
      db.prepare('DELETE FROM run_tasks WHERE run_id = ?').run(runId);
      db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
      db.pragma('foreign_keys = ON');
    }
  }

  function ensureSecondProfile() {
    db.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('tg_p2',2,'tg_auto_002','s2','windows','ua','1920x1080',4,8)`).run();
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

  it('callback «Запустить»: подтверждение создаёт run из шаблона и запускает его', async () => {
    const { scheduleId } = seed();

    // 1) первый тап только просит подтверждение и ничего не запускает
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-trig',
        data: `trig:${scheduleId}`,
        message: { chat: { id: CHAT }, message_id: 50, text: '📊 Статус MultiManager' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));
    expect(runQ.getAll(1, 100).items.find((r) => r.name.startsWith('TgSched #'))).toBeUndefined();
    expect(launchCalls).toHaveLength(0);
    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    const confirmButtons = markup.payload.reply_markup.inline_keyboard.flat();
    expect(confirmButtons.some((b) => b.callback_data === `ctrig:${scheduleId}`)).toBe(true);
    expect(confirmButtons.some((b) => b.callback_data === 'cancelconfirm')).toBe(true);

    // 2) подтверждение выполняет запуск
    queueUpdates([{
      update_id: 2,
      callback_query: {
        id: 'cb-int-ctrig',
        data: `ctrig:${scheduleId}`,
        message: { chat: { id: CHAT }, message_id: 50, text: '📊 Статус MultiManager' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery' && m.payload.text.includes('Запуск создан')));

    const created = runQ.getAll(1, 100).items.find((r) => r.name.startsWith('TgSched #'));
    expect(created).toBeTruthy();
    expect(created.status).toBe('pending');
    expect(created.total_tasks).toBe(1);
    expect(launchCalls).toContain(created.id);

    cleanup(scheduleId, created.id);
  });

  it('callback Run: подтверждение стартует pending-прогон', async () => {
    const run = runQ.create({ name: 'TgPending', status: 'pending' });

    // 1) первый тап только просит подтверждение (из меню прогона, ТЗ-13)
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-start',
        data: `runmenu:${run.id}`,
        message: { chat: { id: CHAT }, message_id: 51, text: '📊 Статус MultiManager' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('⚙️ Прогон:')));
    const menu = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');
    const menuMessageId = menu.message_id;

    queueUpdates([{
      update_id: 2,
      callback_query: {
        id: 'cb-int-start2',
        data: `startrun:${run.id}`,
        message: { chat: { id: CHAT }, message_id: menuMessageId, text: menu.payload.text },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));
    expect(launchCalls).toHaveLength(0);

    // 2) подтверждение запускает прогон
    queueUpdates([{
      update_id: 3,
      callback_query: {
        id: 'cb-int-cstart',
        data: `cstartrun:${run.id}`,
        message: { chat: { id: CHAT }, message_id: menuMessageId, text: menu.payload.text },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery' && m.payload.text.includes('Прогон запущен')));

    expect(launchCalls).toContain(run.id);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery' && m.payload.text.includes('Прогон запущен'));
    expect(answer).toBeTruthy();

    cleanupRuns([run.id]);
  });

  for (const [label, cqAction, httpMode] of [['retry', 'retry', 'retry'], ['duplicate', 'dup', 'duplicate']]) {
    it(`${label}: колбэк и HTTP дают одинаковый результат`, async () => {
      ensureSecondProfile();
      const src = runQ.createWithTasks({ name: 'TgSrc', parallel_limit: 2 }, [
        { project_name: 'tg_proj1', profile_id: 'tg_p1' },
        { project_name: 'tg_proj1', profile_id: 'tg_p2' },
      ]);
      const tasks = db.prepare('SELECT id FROM run_tasks WHERE run_id = ? ORDER BY id').all(src.id);
      db.prepare("UPDATE run_tasks SET status = 'success' WHERE id = ?").run(tasks[0].id);
      db.prepare("UPDATE run_tasks SET status = 'failed' WHERE id = ?").run(tasks[1].id);

      // 1) через колбэк
      const beforeIds = new Set(runQ.getAll(1, 100).items.map((r) => r.id));
      queueUpdates([{
        update_id: 1,
        callback_query: {
          id: 'cb-int-clone',
          data: `${cqAction}:${src.id}`,
          message: { chat: { id: CHAT }, message_id: 52, text: '📊 Статус MultiManager' },
        },
      }]);
      await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery' && m.payload.text.includes('Создан прогон')));
      const cbRun = runQ.getAll(1, 100).items.find((r) => !beforeIds.has(r.id));
      expect(cbRun).toBeTruthy();

      // 2) через HTTP
      const res = await request(app).post(`/api/runs/${src.id}/${httpMode}`).send({});
      expect(res.status).toBe(201);
      const httpRun = runQ.getById(res.body.run_id);

      // одинаковый результат: тот же дефолт лимита и те же задачи
      expect(httpRun.parallel_limit).toBe(cbRun.parallel_limit);
      const selectTasks = (runId) => db.prepare('SELECT project_name, profile_id, status FROM run_tasks WHERE run_id = ? ORDER BY id').all(runId);
      expect(selectTasks(httpRun.id)).toEqual(selectTasks(cbRun.id));
      // retry берёт только неуспешные, duplicate — все
      expect(selectTasks(cbRun.id)).toHaveLength(httpMode === 'retry' ? 1 : 2);

      cleanupRuns([src.id, cbRun.id, httpRun.id]);
    });
  }

  it('callback «Стоп» переводит running в cancelled и валит задачи', async () => {
    ensureSecondProfile();
    const run = runQ.createWithTasks({ name: 'TgRunning', parallel_limit: 1 }, [
      { project_name: 'tg_proj1', profile_id: 'tg_p1' },
    ]);
    db.prepare("UPDATE runs SET status = 'running' WHERE id = ?").run(run.id);
    db.prepare("UPDATE run_tasks SET status = 'running' WHERE run_id = ?").run(run.id);

    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-int-stop',
        data: `stoprun:${run.id}`,
        message: { chat: { id: CHAT }, message_id: 53, text: '📊 Статус MultiManager' },
      },
    }]);
    await waitFor(() => runQ.getById(run.id).status === 'cancelled');

    expect(runQ.getById(run.id).status).toBe('cancelled');
    expect(db.prepare('SELECT status FROM run_tasks WHERE run_id = ?').get(run.id).status).toBe('failed');
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Прогон остановлен');

    cleanupRuns([run.id]);
  });

  it('callback «Детали» (матрица) и «Что упало» соответствуют БД', async () => {
      ensureSecondProfile();
      const run = runQ.createWithTasks({ name: 'TgPartial', parallel_limit: 1 }, [
        { project_name: 'tg_proj1', profile_id: 'tg_p1' },
        { project_name: 'tg_proj1', profile_id: 'tg_p2' },
      ]);
      db.prepare("UPDATE runs SET status = 'partial' WHERE id = ?").run(run.id);
      const tasks = db.prepare('SELECT id FROM run_tasks WHERE run_id = ? ORDER BY id').all(run.id);
      db.prepare("UPDATE run_tasks SET status = 'failed', error_message = 'boom' WHERE id = ?").run(tasks[0].id);
      db.prepare("UPDATE run_tasks SET status = 'success' WHERE id = ?").run(tasks[1].id);

      // детали: матрица аккаунты × проекты (ТЗ-13)
      queueUpdates([{
        update_id: 1,
        callback_query: {
          id: 'cb-int-detail',
          data: `rundetail:${run.id}`,
          message: { chat: { id: CHAT }, message_id: 54, text: '📊 Статус MultiManager' },
        },
      }]);
      await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск TgPartial')));

      const detail = [...sentMessages].reverse().find((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск TgPartial'));
      expect(detail.payload.text).toContain('Аккаунтов: 2');
      // имя проекта видно в легенде (обрезается до ширины колонки)
      expect(detail.payload.text).toMatch(/Проекты: 1\. tg_proj1/);
      const cell = detail.payload.reply_markup.inline_keyboard[0].find((b) => b.callback_data?.startsWith('mxcell:'));
      expect(cell).toBeTruthy();
      expect(['✅', '❌']).toContain(cell.text);
      expect(detail.payload.reply_markup.inline_keyboard.length).toBeGreaterThan(0);

    // упавшие: только failed с текстом ошибки
    queueUpdates([{
      update_id: 2,
      callback_query: {
        id: 'cb-int-failed',
        data: `runfailed:${run.id}`,
        message: { chat: { id: CHAT }, message_id: 55, text: '📊 Статус MultiManager' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Упавшие клетки')));

    const failedMsg = sentMessages.find((m) => m.method === 'sendMessage' && m.payload.text.includes('Упавшие клетки'));
    expect(failedMsg.payload.text).toContain('tg_proj1 × tg_auto_001');
    expect(failedMsg.payload.text).toContain('boom');
    expect(failedMsg.payload.text).not.toContain('tg_auto_002');

    cleanupRuns([run.id]);
  });

  it('/profiles: счётчики и только запущенные, без секретов', async () => {
    ensureSecondProfile();
    db.prepare("UPDATE profiles SET status = 'running', email = 'secret-mail@example.com', wallet_password = 'wallet-secret' WHERE id = 'tg_p1'").run();

    queueUpdates([{ update_id: 1, message: { chat: { id: CHAT }, text: '/profiles' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Профили')));

    const msg = sentMessages.find((m) => m.method === 'sendMessage' && m.payload.text.includes('Профили'));
    expect(msg.payload.text).toContain('Запущено: 1 / Остановлено: 1');
    expect(msg.payload.text).toContain('tg_auto_001 — running');
    // остановленный — только счётчиком; секретов в выводе нет
    expect(msg.payload.text).not.toContain('tg_auto_002');
    expect(msg.payload.text).not.toContain('secret-mail');
    expect(msg.payload.text).not.toContain('wallet-secret');

    db.prepare("UPDATE profiles SET status = 'stopped', email = NULL, wallet_password = NULL WHERE id = 'tg_p1'").run();
  });

  it('/help: перечисляет все команды с описаниями', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: CHAT }, text: '/help' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Команды')));

    const msg = sentMessages.find((m) => m.method === 'sendMessage' && m.payload.text.includes('Команды'));
    for (const cmd of ['/runs', '/profiles', '/help', '/start']) {
      expect(msg.payload.text).toContain(cmd);
    }
    expect(msg.payload.text).toContain('Кнопки');
  });
});
