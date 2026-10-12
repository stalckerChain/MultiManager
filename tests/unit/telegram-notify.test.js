import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { createTables } = require('../../src/db/schema');
const {
  createSystemConfigQueries,
  createScheduleQueries,
  createScheduledRunQueries,
  createRunQueries,
  createRunTaskQueries,
  createProjectQueries,
} = require('../../src/db/queries');
const telegram = require('../../src/notify/telegram.js');

const TOKEN = '123456789:AAHfaketokenfakefakefakefakefake';
const ALLOWED_CHAT = '555';

let sentMessages;
let queuedUpdates;
let updateWaiters;
let getUpdatesCalls;
let failGetUpdates;

function makeFetchMock() {
  return vi.fn((url, opts) => {
    const method = String(url).split('/').pop();
    const body = opts?.body ? JSON.parse(opts.body) : {};
    if (method === 'getUpdates') {
      getUpdatesCalls++;
      if (failGetUpdates) {
        failGetUpdates = false;
        return Promise.reject(new Error('network down'));
      }
      // Эмуляция long polling: висим, пока не придут апдейты (или abort).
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

function seedDb({ withToken = true, chatIds = [ALLOWED_CHAT] } = {}) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  createTables(database);
  const config = createSystemConfigQueries(database);
  config.set('telegram_enabled', '1');
  if (withToken) config.set('telegram_bot_token', TOKEN);
  config.set('telegram_chat_ids', JSON.stringify(chatIds));
  return database;
}

function ensureProfileAndProject(database) {
  database.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p1',1,'auto_001','s','windows','ua','1920x1080',4,8)`).run();
  createProjectQueries(database).sync([{ name: 'proj1', display_name: 'Proj1' }]);
}

function seedSchedule(database, opts = {}) {
  ensureProfileAndProject(database);
  const sq = createScheduleQueries(database);
  const srq = createScheduledRunQueries(database);
  const r = sq.createWithTemplate(
    { name: opts.name || 'Morning', time_of_day: '09:00', days_of_week: [1], is_active: true },
    [{ project_name: 'proj1', profile_id: 'p1' }]
  );
  const missed = srq.create({
    schedule_id: r.schedule.id,
    planned_start_at: new Date(Date.now() - 86400000).toISOString(),
    status: 'missed',
  });
  return { scheduleId: r.schedule.id, templateRunId: r.templateRunId, missed };
}

function seedRun(database, { runStatus = 'completed', taskStatus = 'failed', errorMessage = null } = {}) {
  ensureProfileAndProject(database);
  const runQ = createRunQueries(database);
  const taskQ = createRunTaskQueries(database);
  const run = runQ.create({ name: 'Run 2026-01-01', status: runStatus });
  const taskIds = taskQ.batchInsert(run.id, [{ project_name: 'proj1', profile_id: 'p1' }]);
  if (taskStatus) {
    taskQ.updateStatus(taskIds[0], taskStatus, taskStatus === 'failed' ? 1 : 0, null, null, errorMessage);
    runQ.incrementCompleted(run.id, taskStatus === 'success');
  }
  return { run, taskId: taskIds[0] };
}

beforeEach(() => {
  sentMessages = [];
  queuedUpdates = [];
  updateWaiters = [];
  getUpdatesCalls = 0;
  failGetUpdates = false;
  global.fetch = makeFetchMock();
});

afterEach(() => {
  telegram.stop();
});

describe('telegram notify — выключен без токена', () => {
  it('start без токена не делает ни одного сетевого вызова', () => {
    const database = seedDb({ withToken: false });
    telegram.start(database);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(telegram.isEnabled()).toBe(false);
  });

  it('notify без токена не делает ни одного сетевого вызова', async () => {
    const database = seedDb({ withToken: false });
    const { run } = seedRun(database);
    telegram.start(database);
    await telegram.notify({ type: 'run_task_update', run_id: run.id });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('форматы сообщений (4 типа событий)', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  it('missed: расписание, план и кнопки Выполнить / Отклонить', async () => {
    const { missed } = seedSchedule(database);
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: missed });

    expect(sentMessages).toHaveLength(1);
    const msg = sentMessages[0];
    expect(msg.method).toBe('sendMessage');
    expect(msg.payload.chat_id).toBe(ALLOWED_CHAT);
    expect(msg.payload.text).toContain('Пропущен слот');
    expect(msg.payload.text).toContain('Morning');
    const buttons = msg.payload.reply_markup.inline_keyboard[0];
    expect(buttons[0].text).toBe('Выполнить');
    expect(buttons[0].callback_data).toBe(`exec:${missed.schedule_id}:${missed.id}`);
    expect(buttons[1].text).toBe('Отклонить');
    expect(buttons[1].callback_data).toBe(`dismiss:${missed.schedule_id}:${missed.id}`);
  });

  it('run finished: статус и цифры success/failed/total', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'success' });
    await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id: 't1', status: 'success' } });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Прогон завершён');
    expect(msg.payload.text).toContain('Run 2026-01-01');
    expect(msg.payload.text).toContain('completed');
    expect(msg.payload.text).toContain('Успешно: 1, ошибок: 0, всего: 1');
  });

  it('task failed: проект, профиль и error_message', async () => {
    const { run, taskId } = seedRun(database, { runStatus: 'running', taskStatus: 'failed', errorMessage: 'connection refused' });
    await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id: taskId, status: 'failed' } });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Задача провалена');
    expect(msg.payload.text).toContain('proj1');
    expect(msg.payload.text).toContain('auto_001');
    expect(msg.payload.text).toContain('connection refused');
  });

  it('scheduler failed: расписание и last_error', async () => {
    const { scheduleId, missed } = seedSchedule(database);
    const failed = createScheduledRunQueries(database).getById(missed.id);
    failed.status = 'failed';
    failed.last_error = 'launchRun failed: spawn error';
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: failed });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Шедулер');
    expect(msg.payload.text).toContain('Morning');
    expect(msg.payload.text).toContain('launchRun failed: spawn error');
  });

  it('error_message обрезается до ~500 символов', async () => {
    const longError = 'x'.repeat(2000);
    const { run, taskId } = seedRun(database, { runStatus: 'running', taskStatus: 'failed', errorMessage: longError });
    await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id: taskId, status: 'failed' } });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('…');
    expect(msg.payload.text).not.toContain('x'.repeat(501));
  });

  it('секреты (токен бота) не попадают в текст сообщения', async () => {
    const { run, taskId } = seedRun(database, {
      runStatus: 'running',
      taskStatus: 'failed',
      errorMessage: `auth failed for bot ${TOKEN} and password hunter2`,
    });
    await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id: taskId, status: 'failed' } });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('[redacted]');
    expect(msg.payload.text).not.toContain(TOKEN);
    expect(JSON.stringify(msg.payload)).not.toContain(TOKEN);
  });

  it('идемпотентность missed: один слот — одно сообщение', async () => {
    const { missed } = seedSchedule(database);
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: missed });
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: missed });
    expect(sentMessages.filter((m) => m.method === 'sendMessage')).toHaveLength(1);
  });
});

describe('allowlist и команды', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  it('/status из разрешённого чата отвечает счётчиками', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/status' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.chat_id === ALLOWED_CHAT));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Статус');
    expect(msg.payload.text).toContain('Прогонов');
    expect(msg.payload.text).toContain('Расписаний');
    expect(msg.payload.text).toContain('Пропущенных слотов');
  });

  it('сообщение из чужого чата игнорируется', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: '999' }, text: '/status' } }]);
    await new Promise((r) => setTimeout(r, 200));
    expect(sentMessages.filter((m) => m.payload.chat_id === '999')).toHaveLength(0);
  });

  it('callback из чужого чата игнорируется', async () => {
    const { scheduleId, missed } = seedSchedule(database);
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-foreign',
        data: `exec:${scheduleId}:${missed.id}`,
        message: { chat: { id: '999' }, message_id: 5, text: 'x' },
      },
    }]);
    await new Promise((r) => setTimeout(r, 200));
    expect(sentMessages).toHaveLength(0);
    expect(createScheduledRunQueries(database).getById(missed.id).status).toBe('missed');
  });
});

describe('backoff long polling', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  it('сетевая ошибка getUpdates: цикл повторяет запрос после backoff', async () => {
    failGetUpdates = true;
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/status' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.chat_id === ALLOWED_CHAT), 8000);
    expect(getUpdatesCalls).toBeGreaterThanOrEqual(2);
  });
});

describe('callback_query → execute/dismiss (общая логика schedules.js)', () => {
  let database;
  let launchCalls;
  let originalLaunchRun;

  beforeEach(() => {
    const launcher = require('../../src/executor/launcher');
    originalLaunchRun = launcher.launchRun;
    launchCalls = [];
    launcher.launchRun = (runId) => {
      launchCalls.push(runId);
      return Promise.resolve({ status: 'started' });
    };
    database = seedDb();
    telegram.start(database);
  });

  afterEach(() => {
    const launcher = require('../../src/executor/launcher');
    launcher.launchRun = originalLaunchRun;
  });

  it('exec: создаёт run, запускает launcher, убирает кнопки', async () => {
    const { scheduleId, missed } = seedSchedule(database);
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb1',
        data: `exec:${scheduleId}:${missed.id}`,
        message: { chat: { id: ALLOWED_CHAT }, message_id: 77, text: '⏰ Пропущен слот' },
      },
    }]);

    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));

    const slot = createScheduledRunQueries(database).getById(missed.id);
    expect(slot.status).toBe('executed');
    expect(slot.actual_run_id).toBeTruthy();
    expect(launchCalls).toEqual([slot.actual_run_id]);

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.callback_query_id).toBe('cb1');
    expect(answer.payload.text).toContain('Запуск создан');

    const edit = sentMessages.find((m) => m.method === 'editMessageText');
    expect(edit.payload.message_id).toBe(77);
    expect(edit.payload.reply_markup.inline_keyboard).toEqual([]);
    expect(edit.payload.text).toContain('Запуск создан');
  });

  it('dismiss: отклоняет слот, run не создаётся', async () => {
    const { scheduleId, missed } = seedSchedule(database);
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb2',
        data: `dismiss:${scheduleId}:${missed.id}`,
        message: { chat: { id: ALLOWED_CHAT }, message_id: 78, text: '⏰ Пропущен слот' },
      },
    }]);

    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));

    expect(createScheduledRunQueries(database).getById(missed.id).status).toBe('dismissed');
    expect(launchCalls).toHaveLength(0);
    const edit = sentMessages.find((m) => m.method === 'editMessageText');
    expect(edit.payload.reply_markup.inline_keyboard).toEqual([]);
    expect(edit.payload.text).toContain('отклонён');
  });

  it('повторный exec по тому же слоту не создаёт второй run', async () => {
    const { scheduleId, missed } = seedSchedule(database);
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb3',
        data: `exec:${scheduleId}:${missed.id}`,
        message: { chat: { id: ALLOWED_CHAT }, message_id: 79, text: '⏰ Пропущен слот' },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));

    const firstRunId = createScheduledRunQueries(database).getById(missed.id).actual_run_id;
    const direct = require('../../src/api/schedules.js').executeMissedRun(database, scheduleId, missed.id);
    expect(direct.ok).toBeFalsy();
    expect(direct.status).toBe(409);
    expect(createScheduledRunQueries(database).getById(missed.id).actual_run_id).toBe(firstRunId);
    expect(launchCalls).toHaveLength(1);
  });
});

describe('reload: настройки применяются без перезапуска Core', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  it('повторный reload не дублирует подписчиков', async () => {
    telegram.reload();
    telegram.reload();
    // notify зарегистрирован один раз: иначе missed-уведомление ушло бы дважды
    const { missed } = seedSchedule(database);
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: missed });
    expect(sentMessages.filter((m) => m.method === 'sendMessage')).toHaveLength(1);
  });

  it('удаление токена выключает модуль без сетевых вызовов', async () => {
    createSystemConfigQueries(database).delete('telegram_bot_token');
    telegram.reload();
    expect(telegram.isEnabled()).toBe(false);
    // ждём, пока старый цикл опроса действительно остановится
    await new Promise((r) => setTimeout(r, 100));
    const callsAfterReload = global.fetch.mock.calls.length;
    const { run } = seedRun(database);
    await telegram.notify({ type: 'run_task_update', run_id: run.id });
    expect(global.fetch.mock.calls.length).toBe(callsAfterReload);
  });

  it('смена токена применяется: новые сообщения уходят с новым конфигом', async () => {
    createSystemConfigQueries(database).set('telegram_bot_token', '987654321:BBnewtokennewtokennewtokennewtoken');
    telegram.reload();
    expect(telegram.isEnabled()).toBe(true);
    // ждём старта нового цикла опроса и берём его вызовы (со старым токеном — из прошлого цикла)
    await waitFor(() => global.fetch.mock.calls.some((c) => String(c[0]).includes('987654321:BB')));
    const newCycleCalls = global.fetch.mock.calls.filter((c) => String(c[0]).includes('987654321:BB'));
    expect(newCycleCalls.length).toBeGreaterThan(0);
    const { missed } = seedSchedule(database);
    sentMessages.length = 0;
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: missed });
    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Morning');
    expect(String(global.fetch.mock.calls[global.fetch.mock.calls.length - 1][0])).toContain('987654321:BB');
  });

  it('выключение тогглом останавливает опрос', async () => {
    createSystemConfigQueries(database).set('telegram_enabled', '0');
    telegram.reload();
    expect(telegram.isEnabled()).toBe(false);
    const callsBefore = getUpdatesCalls;
    await new Promise((r) => setTimeout(r, 100));
    expect(getUpdatesCalls).toBe(callsBefore);
  });
});
