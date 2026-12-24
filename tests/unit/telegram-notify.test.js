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
  createProfileQueries,
} = require('../../src/db/queries');
const telegram = require('../../src/notify/telegram.js');

const TOKEN = '123456789:AAHfaketokenfakefakefakefakefake';
const ALLOWED_CHAT = '555';

let sentMessages;
let queuedUpdates;
let updateWaiters;
let getUpdatesCalls;
let failGetUpdates;
// Вызовы setMyCommands (ТЗ-19 шаг 1) идут в отдельный список, чтобы не
// ломать точные ассерты на sentMessages в существующих тестах.
let syncCommandsCalls;
let failSetCommands;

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
    if (method === 'setMyCommands') {
      syncCommandsCalls.push(body);
      if (failSetCommands) {
        failSetCommands = false;
        return Promise.resolve({
          ok: true,
          json: async () => ({ ok: false, description: 'Bad Request: invalid commands' }),
        });
      }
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
  syncCommandsCalls = [];
  failSetCommands = false;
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

  it('scheduler failed: last_error обрезается до ~500 символов', async () => {
    const longError = 'x'.repeat(2000);
    const { missed } = seedSchedule(database);
    const failed = createScheduledRunQueries(database).getById(missed.id);
    failed.status = 'failed';
    failed.last_error = longError;
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: failed });

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('…');
    expect(msg.payload.text).not.toContain('x'.repeat(501));
  });

  it('упавшая задача не даёт сообщений', async () => {
    const { run, taskId } = seedRun(database, { runStatus: 'running', taskStatus: 'failed', errorMessage: 'connection refused' });
    await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id: taskId, status: 'failed' } });

    expect(sentMessages.filter((m) => m.method === 'sendMessage')).toHaveLength(0);
  });

  it('прогон с несколькими упавшими клетками: одно сообщение финиша, а не по числу клеток', async () => {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    const taskQ = createRunTaskQueries(database);
    const run = runQ.create({ name: 'Run-many', status: 'running' });
    const ids = taskQ.batchInsert(run.id, [
      { project_name: 'proj1', profile_id: 'p1' },
      { project_name: 'proj1', profile_id: 'p1' },
    ]);
    for (const id of ids) {
      taskQ.updateStatus(id, 'failed', 1, null, null, 'boom');
      runQ.incrementCompleted(run.id, false);
    }
    runQ.updateStatus(run.id, 'partial');
    for (const id of ids) {
      await telegram.notify({ type: 'run_task_update', run_id: run.id, task: { id, status: 'failed' } });
    }

    const sends = sentMessages.filter((m) => m.method === 'sendMessage');
    expect(sends).toHaveLength(1);
    expect(sends[0].payload.text).toContain('Прогон завершён');
    expect(sends[0].payload.text).toContain('partial');
  });

  it('секреты (токен бота) не попадают в текст сообщения', async () => {
    const { missed } = seedSchedule(database);
    const failed = createScheduledRunQueries(database).getById(missed.id);
    failed.status = 'failed';
    failed.last_error = `auth failed for bot ${TOKEN} and password hunter2`;
    await telegram.notify({ type: 'scheduled_run_update', scheduled_run: failed });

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

  it('/runs из разрешённого чата отвечает счётчиками', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.chat_id === ALLOWED_CHAT));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Статус');
    expect(msg.payload.text).toContain('Прогонов');
    expect(msg.payload.text).toContain('Расписаний');
    expect(msg.payload.text).toContain('Пропущенных слотов');
  });

  it('сообщение из чужого чата игнорируется', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: '999' }, text: '/runs' } }]);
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
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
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

describe('/runs: последние прогоны и активные расписания', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  // Прогоны с разными created_at (getAll сортирует created_at DESC) и
  // счётчиками: A..E — пять последних не-template, template и самый старый
  // не показываются (template вне пятёрки свежих).
  function seedRunsForStatus() {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    const specs = [
      { key: 'old', name: 'Run-old', status: 'completed', total: 9, success: 9, failed: 0 },
      { key: 'T', name: 'Template-X', status: 'template', total: 2, success: 0, failed: 0 },
      { key: 'A', name: 'Run-A', status: 'running', total: 5, success: 1, failed: 0 },
      { key: 'B', name: 'Run-B', status: 'completed', total: 4, success: 4, failed: 0 },
      { key: 'C', name: 'Run-C', status: 'partial', total: 4, success: 2, failed: 2 },
      { key: 'D', name: 'Run-D', status: 'pending', total: 3, success: 0, failed: 0 },
      { key: 'E', name: 'Run-E', status: 'cancelled', total: 3, success: 0, failed: 3 },
    ];
    const ids = {};
    for (const [i, s] of specs.entries()) {
      const run = runQ.create({ name: s.name, status: s.status });
      database.prepare('UPDATE runs SET created_at = ?, total_tasks = ?, success_tasks = ?, failed_tasks = ? WHERE id = ?')
        .run(`2026-01-${String(i + 1).padStart(2, '0')} 10:00:00`, s.total, s.success, s.failed, run.id);
      ids[s.key] = run.id;
    }
    return ids;
  }

  function seedInactiveSchedule() {
    ensureProfileAndProject(database);
    const r = createScheduleQueries(database).createWithTemplate(
      { name: 'Night', time_of_day: '23:30', days_of_week: [0, 6], is_active: false },
      [{ project_name: 'proj1', profile_id: 'p1' }]
    );
    return r.schedule.id;
  }

  it('список прогонов — это кнопки: строка прогона целиком, без отдельной колонки (ТЗ-13)', async () => {
    const ids = seedRunsForStatus();
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage'));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Статус');
    // в тексте строк списка нет — они живут в кнопках
    for (const key of ['A', 'B', 'C', 'D', 'E']) {
      expect(msg.payload.text).not.toContain(`Run-${key}`);
    }
    // кнопка = строка прогона
    const rows = msg.payload.reply_markup.inline_keyboard;
    const byId = new Map(rows.map((r) => [r[0].callback_data, r[0].text]));
    expect(byId.get(`runmenu:${ids.C}`)).toMatch(/^⚠️ \d{2}\.\d{2} \d{2}:\d{2} Run-C \| 👥4 ✅2 ❌2 🔄0 ⏳4$/);
    expect(byId.get(`runmenu:${ids.D}`)).toMatch(/^⏳ \d{2}\.\d{2} \d{2}:\d{2} Run-D \| 👥3 ✅0 ❌0 🔄0 ⏳3$/);
    expect(byId.size).toBe(6);
    // template и прогон вне лимита не показываются
    expect([...byId.values()].some((t) => t.includes('Template-X'))).toBe(false);
    expect([...byId.values()].some((t) => t.includes('Run-old'))).toBe(true);
  });

  it('/runs: лимит 15 прогонов (лишние режутся, статистика первой)', async () => {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    for (let i = 0; i < 20; i += 1) {
      const run = runQ.create({ name: `Bulk-${i}`, status: 'completed' });
      database.prepare('UPDATE runs SET created_at = ? WHERE id = ?')
        .run(`2026-02-${String(i + 1).padStart(2, '0')} 10:00:00`, run.id);
    }
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage'));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    const labels = msg.payload.reply_markup.inline_keyboard.map((r) => r[0].text);
    expect(labels).toHaveLength(15);
    expect(labels.some((t) => t.includes('Bulk-19'))).toBe(true);
    expect(labels.some((t) => t.includes('Bulk-0 '))).toBe(false);
  });

  it('активные расписания показаны с кнопкой «Запустить», выключенные — нет', async () => {
    const { scheduleId } = seedSchedule(database);
    const inactiveId = seedInactiveSchedule();
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage'));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Morning • 09:00 • дни 1');
    expect(msg.payload.text).not.toContain('Night');

    const buttons = msg.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === 'Запустить' && b.callback_data === `trig:${scheduleId}`)).toBe(true);
    expect(buttons.some((b) => b.callback_data === `trig:${inactiveId}`)).toBe(false);
  });
});

describe('/profiles и /help', () => {
  let database;

  beforeEach(() => {
    database = seedDb();
    telegram.start(database);
  });

  it('/profiles: счётчики и только не-остановленные, без секретов', async () => {
    ensureProfileAndProject(database);
    createProfileQueries(database).create({
      name: 'auto_002', fingerprint_seed: 's2', platform: 'windows', user_agent: 'ua',
      screen_resolution: '1920x1080', hardware_cores: 4, hardware_memory: 8,
      email: 'secret-mail@example.com', wallet_password: 'wallet-secret',
    });
    createProfileQueries(database).updateStatus('p1', 'running');

    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/profiles' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage'));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('Профили');
    expect(msg.payload.text).toContain('Запущено: 1 / Остановлено: 1');
    expect(msg.payload.text).toContain('auto_001 — running');
    // остановленный профиль — только счётчиком; секретов в тексте нет
    expect(msg.payload.text).not.toContain('auto_002');
    expect(msg.payload.text).not.toContain('secret-mail');
    expect(msg.payload.text).not.toContain('wallet-secret');
  });

  it('/help: перечисляет все команды с описаниями', async () => {
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/help' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage'));

    const msg = sentMessages.find((m) => m.method === 'sendMessage');
    expect(msg.payload.text).toContain('/runs');
    expect(msg.payload.text).toContain('/profiles');
    expect(msg.payload.text).toContain('/help');
    expect(msg.payload.text).toContain('/start');
    expect(msg.payload.text).toContain('Кнопки');
  });
});

describe('callback_query → управление прогонами и расписаниями', () => {
  let database;
  let launchCalls;
  let originalLaunchRun;

  beforeEach(() => {
    const launcher = require('../../src/executor/launcher');
    originalLaunchRun = launcher.launchRun;
    launchCalls = [];
    // Мок повторяет контракт launcher: стартует только pending, иначе reject.
    launcher.launchRun = (runId) => {
      const run = createRunQueries(database).getById(runId);
      if (!run || run.status !== 'pending') {
        return Promise.reject(new Error('Only pending runs can be started'));
      }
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

  function pressCallback(cqData, messageText = '📊 Статус MultiManager', messageId = 90) {
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb1',
        data: cqData,
        message: { chat: { id: ALLOWED_CHAT }, message_id: messageId, text: messageText },
      },
    }]);
  }

  // Открыть меню прогона (ТЗ-13): кнопка ⚙️ в списке /runs.
  // Возвращает { messageId, text, rows } присланного сообщения.
  async function openRunMenu(runId) {
    pressCallback(`runmenu:${runId}`, '📊 Статус MultiManager');
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('⚙️ Прогон:')));
    const sent = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');
    return {
      messageId: sent.message_id,
      text: sent.payload.text,
      rows: sent.payload.reply_markup.inline_keyboard,
    };
  }

  it('ctrig: подтверждение создаёт run из шаблона расписания и запускает его', async () => {
    const { scheduleId } = seedSchedule(database);
    pressCallback(`ctrig:${scheduleId}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const runs = createRunQueries(database).getAll(1, 100).items;
    const created = runs.find((r) => r.name.startsWith('Morning') && r.status !== 'template');
    expect(created).toBeTruthy();
    expect(launchCalls).toContain(created.id);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Запуск создан');
  });

  it('trig: первый тап просит подтверждение и ничего не запускает', async () => {
    const { scheduleId } = seedSchedule(database);
    const before = createRunQueries(database).getAll(1, 100).total;
    pressCallback(`trig:${scheduleId}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));

    expect(createRunQueries(database).getAll(1, 100).total).toBe(before);
    expect(launchCalls).toHaveLength(0);
    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    const buttons = markup.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === '✅ Подтвердить' && b.callback_data === `ctrig:${scheduleId}`)).toBe(true);
    expect(buttons.some((b) => b.text === '❌ Отмена' && b.callback_data === 'cancelconfirm')).toBe(true);
    // исходная кнопка запуска из клавиатуры убрана
    expect(buttons.some((b) => b.callback_data === `trig:${scheduleId}`)).toBe(false);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Подтвердите');
  });

  it('trig: выключенное расписание → текст «расписание выключено», run не создаётся', async () => {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    const r = createScheduleQueries(database).createWithTemplate(
      { name: 'Night', time_of_day: '23:30', days_of_week: [0], is_active: false },
      [{ project_name: 'proj1', profile_id: 'p1' }]
    );
    // createWithTemplate уже создал template-run — он не в счёт
    const before = runQ.getAll(1, 100).total;
    pressCallback(`ctrig:${r.schedule.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Расписание выключено');
    expect(launchCalls).toHaveLength(0);
    expect(runQ.getAll(1, 100).total).toBe(before);
  });

  it('cstartrun: подтверждение запускает pending-прогон', async () => {
    const { run } = seedRun(database, { runStatus: 'pending', taskStatus: 'pending' });
    pressCallback(`cstartrun:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    expect(launchCalls).toEqual([run.id]);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Прогон запущен');
  });

  it('runmenu: тап по ⚙️ присылает действия двумя рядами (ТЗ-13)', async () => {
    const { run } = seedRun(database, { runStatus: 'partial', taskStatus: 'failed' });
    const menu = await openRunMenu(run.id);

    expect(menu.text).toContain('Прогон: Run 2026-01-01');
    // ровно два ряда
    expect(menu.rows).toHaveLength(2);
    const row1 = menu.rows[0].map((b) => b.text);
    const row2 = menu.rows[1].map((b) => b.text);
    expect(row1).toContain('Дублировать');
    expect(row1).toContain('Повторить неуспешные');
    expect(row2).toContain('Что упало');
    expect(row2).toContain('Детали');
    expect(row2).toContain('← Назад');
    // длинные подписи необрезанные
    expect(row1.every((t) => !t.includes('…'))).toBe(true);
    expect(row2.every((t) => !t.includes('…'))).toBe(true);
  });

  it('startrun: первый тап в меню просит подтверждение, прогон не запускается', async () => {
    const { run } = seedRun(database, { runStatus: 'pending', taskStatus: 'pending' });
    const menu = await openRunMenu(run.id);

    pressCallback(`startrun:${run.id}`, menu.text, menu.messageId);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));

    expect(launchCalls).toHaveLength(0);
    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    const buttons = markup.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === '✅ Подтвердить' && b.callback_data === `cstartrun:${run.id}`)).toBe(true);
    expect(buttons.some((b) => b.text === '❌ Отмена' && b.callback_data === 'cancelconfirm')).toBe(true);
  });

  it('menuback: возврат из меню пересобирает список /runs', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'success' });
    const menu = await openRunMenu(run.id);

    pressCallback('menuback', menu.text, menu.messageId);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText' && m.payload.text.includes('Статус')));

    const edit = sentMessages.find((m) => m.method === 'editMessageText' && m.payload.text.includes('Статус'));
    expect(edit.payload.message_id).toBe(menu.messageId);
    expect(edit.payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `runmenu:${run.id}`)).toBe(true);
  });

  it('cstartrun: подтверждение не-pending прогона → текст ошибки launcher', async () => {
    const { run } = seedRun(database, { runStatus: 'running', taskStatus: 'running' });
    pressCallback(`cstartrun:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Only pending runs can be started');
    expect(launchCalls).toHaveLength(0);
  });

  it('cancelconfirm: отмена возвращает исходные кнопки /runs', async () => {
    const { scheduleId } = seedSchedule(database);
    // Настоящий текст /runs — на нём проверяется ветка «текст не менялся»:
    // отмена правит только клавиатуру.
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/runs' } }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Статус')));
    const statusText = sentMessages.find((m) => m.method === 'sendMessage').payload.text;

    sentMessages.length = 0;
    queueUpdates([{
      update_id: 2,
      callback_query: {
        id: 'cb-cancel',
        data: 'cancelconfirm',
        message: { chat: { id: ALLOWED_CHAT }, message_id: 90, text: statusText },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));

    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    const buttons = markup.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === 'Запустить' && b.callback_data === `trig:${scheduleId}`)).toBe(true);
    expect(buttons.some((b) => b.callback_data === 'cancelconfirm')).toBe(false);
    // отмена не создаёт run и не запускает ничего
    expect(launchCalls).toHaveLength(0);
  });

  it('dup: создаёт прогон со всеми парами (общая логика с HTTP)', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'failed' });
    const before = createRunQueries(database).getAll(1, 100).total;
    pressCallback(`dup:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const after = createRunQueries(database).getAll(1, 100);
    expect(after.total).toBe(before + 1);
    const created = after.items.find((r) => r.name.startsWith('Run ') && r.status === 'pending');
    expect(created).toBeTruthy();
    // дефолт лимита нового run — default_retry_parallel_limit (ТЗ-8)
    expect(created.parallel_limit).toBe(1);
    expect(launchCalls).toHaveLength(0);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Создан прогон');
  });

  it('retry: пустой набор → текст «нечего повторять», а не молчание', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'success' });
    const before = createRunQueries(database).getAll(1, 100).total;
    pressCallback(`retry:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Нечего повторять');
    expect(createRunQueries(database).getAll(1, 100).total).toBe(before);
  });

  it('retry: создаёт прогон только из неуспешных пар', async () => {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    const taskQ = createRunTaskQueries(database);
    const run = runQ.create({ name: 'Src', status: 'completed' });
    const ids = taskQ.batchInsert(run.id, [
      { project_name: 'proj1', profile_id: 'p1' },
      { project_name: 'proj1', profile_id: 'p1' },
    ]);
    taskQ.updateStatus(ids[0], 'success');
    taskQ.updateStatus(ids[1], 'failed');
    runQ.incrementCompleted(run.id, true);
    runQ.incrementCompleted(run.id, false);

    pressCallback(`retry:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const runs = createRunQueries(database).getAll(1, 100).items;
    const created = runs.find((r) => r.name.startsWith('Run ') && r.status === 'pending');
    expect(created).toBeTruthy();
    const createdTasks = createRunTaskQueries(database).getByRunId(created.id);
    expect(createdTasks).toHaveLength(1);
    expect(createdTasks[0].status).toBe('pending');
  });

  // --- ТЗ-17 п.9: подтверждение запуска после dup/retry (вариант B) ---

  function findCreatedRun() {
    return createRunQueries(database).getAll(1, 100).items
      .find((r) => r.status === 'pending' && r.name.startsWith('Run '));
  }

  async function dupAndWaitFollowUp(runId, action = 'dup') {
    pressCallback(`${action}:${runId}`);
    await waitFor(() => sentMessages.some(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Запустить новый прогон')
    ));
    const followUp = [...sentMessages].reverse().find(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Запустить новый прогон')
    );
    return { created: findCreatedRun(), followUp };
  }

  it('dup: сразу присылает подтверждение запуска нового прогона (ТЗ-17 п.9)', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'failed' });
    const { created, followUp } = await dupAndWaitFollowUp(run.id);

    expect(created).toBeTruthy();
    const buttons = followUp.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === '✅ Подтвердить' && b.callback_data === `cstartrun:${created.id}`)).toBe(true);
    expect(buttons.some((b) => b.text === '❌ Отмена' && b.callback_data === 'cancelconfirm')).toBe(true);
    // подтверждение — только предложение: ничего не запущено
    expect(launchCalls).toHaveLength(0);
  });

  it('retry: подтверждение тоже отправляется (ТЗ-17 п.9)', async () => {
    ensureProfileAndProject(database);
    const runQ = createRunQueries(database);
    const taskQ = createRunTaskQueries(database);
    const run = runQ.create({ name: 'Src', status: 'completed' });
    const ids = taskQ.batchInsert(run.id, [{ project_name: 'proj1', profile_id: 'p1' }]);
    taskQ.updateStatus(ids[0], 'failed');

    const { created, followUp } = await dupAndWaitFollowUp(run.id, 'retry');
    expect(created).toBeTruthy();
    const buttons = followUp.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.callback_data === `cstartrun:${created.id}`)).toBe(true);
  });

  it('cstartrun из подтверждения dup запускает новый прогон (ТЗ-17 п.9)', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'failed' });
    const { created, followUp } = await dupAndWaitFollowUp(run.id);

    pressCallback(`cstartrun:${created.id}`, followUp.payload.text, followUp.message_id);
    await waitFor(() => launchCalls.length === 1);

    expect(launchCalls).toEqual([created.id]);
    const answers = sentMessages.filter((m) => m.method === 'answerCallbackQuery');
    expect(answers[answers.length - 1].payload.text).toContain('Прогон запущен');
  });

  it('cancelconfirm на подтверждении dup снимает кнопки и ничего не запускает (ТЗ-17 п.9)', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'failed' });
    const { followUp } = await dupAndWaitFollowUp(run.id);
    sentMessages.length = 0;

    pressCallback('cancelconfirm', followUp.payload.text, followUp.message_id);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));

    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    expect(markup.payload.message_id).toBe(followUp.message_id);
    expect(markup.payload.reply_markup.inline_keyboard).toHaveLength(0);
    // отмена не трогает текст и не пересобирает статус
    expect(sentMessages.some((m) => m.method === 'editMessageText')).toBe(false);
    expect(launchCalls).toHaveLength(0);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Отменено');
  });

  it('retry без неуспешных задач не отправляет подтверждение (ТЗ-17 п.9)', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'success' });
    pressCallback(`retry:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Нечего повторять');
    expect(sentMessages.some(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Запустить новый прогон')
    )).toBe(false);
  });

  it('stoprun: переводит running в cancelled и валит задачи', async () => {
    const { run } = seedRun(database, { runStatus: 'running', taskStatus: 'running' });
    pressCallback(`stoprun:${run.id}`);
    await waitFor(() => createRunQueries(database).getById(run.id).status === 'cancelled');

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Прогон остановлен');
    expect(createRunQueries(database).getById(run.id).status).toBe('cancelled');
    expect(createRunTaskQueries(database).getByRunId(run.id)[0].status).toBe('failed');
  });

  it('rundetail: присылает матрицу-кнопки аккаунты × проекты (ТЗ-13)', async () => {
    const { run } = seedRun(database, { runStatus: 'running', taskStatus: 'failed', errorMessage: 'connection refused' });
    pressCallback(`rundetail:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Run 2026-01-01')));

    const detail = [...sentMessages].reverse().find((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Run 2026-01-01'));
    expect(detail.payload.text).toContain('▶️ Запуск Run 2026-01-01');
    expect(detail.payload.text).toContain('Аккаунтов: 1');
    expect(detail.payload.text).toContain('proj1');
    expect(detail.message_id).toBeGreaterThan(0);
    // клетка — кнопка со статусом задачи
    const cell = detail.payload.reply_markup.inline_keyboard[0].find((b) => b.callback_data?.startsWith('mxcell:'));
    expect(cell).toBeTruthy();
    expect(['✅', '❌', '🔄', '⏳']).toContain(cell.text);
  });

  it('retry из матрицы: пересоздаёт прогон и перерисовывает матрицу (ТЗ-13)', async () => {
    const { run } = seedRun(database, { runStatus: 'partial', taskStatus: 'failed' });
    pressCallback(`rundetail:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Run')));
    const matrix = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');

    pressCallback(`retry:${run.id}`, matrix.payload.text, matrix.message_id);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText' && m.payload.text.includes('Запуск Run')));

    const edited = [...sentMessages].reverse().find((m) => m.method === 'editMessageText');
    expect(edited.payload.message_id).toBe(matrix.message_id);
    // новый прогон создан только из неуспешных
    const created = createRunQueries(database).getAll(1, 100).items.find((r) => r.name.startsWith('Run ') && r.status === 'pending');
    expect(created).toBeTruthy();
    const answer = [...sentMessages].reverse().find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Создан прогон');
  });

  it('кнопка листания на краю: обе видны, нажатие отвечает «уже в начале/конце» (ТЗ-13)', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `pg${i}`, number: i + 1, name: `auto_${String(i + 1).padStart(3, '0')}` }));
    ensureProfileAndProject(database);
    const insertProfile = database.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES (?,?,?,?,?,?,?,?,?)`);
    for (const acc of many) insertProfile.run(acc.id, acc.number, acc.name, `s${acc.number}`, 'windows', 'ua', '1920x1080', 4, 8);
    const runQ = createRunQueries(database);
    const taskQ = createRunTaskQueries(database);
    createProjectQueries(database).sync([{ name: 'proj1', display_name: 'Proj1' }]);
    const run = runQ.create({ name: 'Pager', status: 'completed' });
    for (const acc of many) taskQ.batchInsert(run.id, [{ project_name: 'proj1', profile_id: acc.id }]);

    pressCallback(`rundetail:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Pager')));
    const matrix = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');

    // первая страница: «вверх» не двигает, но видна
    const kb = matrix.payload.reply_markup.inline_keyboard;
    const upBtn = kb[kb.length - 4][0]; // ряд аккаунтов идёт перед рядом проектов/действиями/«Назад»
    expect(upBtn.text).toContain('Аккаунты');
    pressCallback(upBtn.callback_data, matrix.payload.text, matrix.message_id);
    await waitFor(() => sentMessages.filter((m) => m.method === 'answerCallbackQuery').length > 1);
    let answer = [...sentMessages].reverse().find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toBe('Уже в начале');
    // сообщение не переписывалось
    expect(sentMessages.some((m) => m.method === 'editMessageText')).toBe(false);

    // вниз → вторая страница, затем «вниз» на краю
    pressCallback(`mx:${run.id}:0:10`, matrix.payload.text, matrix.message_id);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText'));
    const second = [...sentMessages].reverse().find((m) => m.method === 'editMessageText');
    expect(second.payload.text).toMatch(/Акк\. 11-20\/25/);

    pressCallback(`mx:${run.id}:0:20`, second.payload.text, second.payload.message_id);
    await waitFor(() => sentMessages.filter((m) => m.method === 'editMessageText').length > 1);
    const third = [...sentMessages].reverse().find((m) => m.method === 'editMessageText');
    expect(third.payload.text).toMatch(/Акк\. 16-25\/25/);

    // на последней странице «вниз» снова видна и ничего не делает
    const kb3 = third.payload.reply_markup.inline_keyboard;
    const downBtn = kb3[kb3.length - 4][1];
    pressCallback(downBtn.callback_data, third.payload.text, third.payload.message_id);
    await waitFor(() => [...sentMessages].reverse().find((m) => m.method === 'answerCallbackQuery')?.payload.text === 'Уже в конце');
    answer = [...sentMessages].reverse().find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toBe('Уже в конце');
  });

  it('mxcell: тап по клетке показывает аккаунт, проект и статус (ТЗ-13)', async () => {
    const { run } = seedRun(database, { runStatus: 'partial', taskStatus: 'failed', errorMessage: 'connection refused' });
    pressCallback(`rundetail:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Run')));
    const matrix = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');

    pressCallback(`mxcell:${run.id}:0:0`, matrix.payload.text, matrix.message_id);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('🔎 Аккаунт')));

    const cellMsg = [...sentMessages].reverse().find((m) => m.method === 'sendMessage' && m.payload.text.includes('🔎 Аккаунт'));
    expect(cellMsg.payload.text).toContain('Аккаунт: 1 (auto_001)');
    expect(cellMsg.payload.text).toContain('Проект: proj1');
    expect(cellMsg.payload.text).toContain('Ошибка: connection refused');
  });

  it('mx: листает проекты и аккаунты, правя то же сообщение (ТЗ-13)', async () => {
    ensureProfileAndProject(database);
    database.prepare(`INSERT OR IGNORE INTO profiles (id, number, name, fingerprint_seed, platform, user_agent, screen_resolution, hardware_cores, hardware_memory) VALUES ('p2',2,'auto_002','s2','windows','ua','1920x1080',4,8)`).run();
    const runQ = createRunQueries(database);
    const taskQ = createRunTaskQueries(database);
    createProjectQueries(database).sync(
      Array.from({ length: 12 }, (_, i) => ({ name: `proj${i}`, display_name: `Proj${i}` }))
    );
    const run = runQ.create({ name: 'Matrix', status: 'completed' });
    for (let pi = 0; pi < 12; pi += 1) {
      for (const pid of ['p1', 'p2']) {
        taskQ.batchInsert(run.id, [{ project_name: `proj${pi}`, profile_id: pid }]);
      }
    }
    const ids = taskQ.getByRunId(run.id).map((t) => t.id);
    for (const id of ids) taskQ.updateStatus(id, 'success');

    pressCallback(`rundetail:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Matrix')));
    const first = [...sentMessages].reverse().find((m) => m.method === 'sendMessage' && m.payload.text.includes('Запуск Matrix'));
    const firstMessageId = first.message_id;
    expect(first.payload.text).toMatch(/Проекты 1-7\/12/);
    expect(first.payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === `mx:${run.id}:5:0`)).toBe(true);

    // сдвиг проектов вправо (последняя полная страница)
    pressCallback(`mx:${run.id}:5:0`, first.payload.text, firstMessageId);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageText' && m.payload.text.includes('Matrix')));

    const edited = [...sentMessages].reverse().find((m) => m.method === 'editMessageText' && m.payload.text.includes('Matrix'));
    expect(edited.payload.message_id).toBe(firstMessageId);
    expect(edited.payload.text).toMatch(/Проекты 6-12\/12/);
    expect(edited.payload.text).toContain('proj11');
    expect(edited.payload.text).not.toContain('proj0 ');
  });

  it('mx: устаревшее сообщение → просьба открыть детали заново', async () => {
    const { run } = seedRun(database, { runStatus: 'completed', taskStatus: 'success' });
    pressCallback(`mx:${run.id}:7:0`, 'старое сообщение', 12345);
    await waitFor(() => sentMessages.some((m) => m.method === 'answerCallbackQuery'));

    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Устарело');
    expect(sentMessages.some((m) => m.method === 'editMessageText')).toBe(false);
  });

  it('runfailed: список упавших клеток с текстами ошибок', async () => {
    const { run } = seedRun(database, { runStatus: 'partial', taskStatus: 'failed', errorMessage: 'connection refused' });
    pressCallback(`runfailed:${run.id}`);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Упавшие клетки')));

    const failed = sentMessages.find((m) => m.method === 'sendMessage' && m.payload.text.includes('Упавшие клетки'));
    expect(failed.payload.text).toContain('proj1 × auto_001');
    expect(failed.payload.text).toContain('connection refused');
  });

  it('callback из чужого чата игнорируется', async () => {
    const { run } = seedRun(database, { runStatus: 'running', taskStatus: 'running' });
    queueUpdates([{
      update_id: 1,
      callback_query: {
        id: 'cb-foreign',
        data: `stoprun:${run.id}`,
        message: { chat: { id: '999' }, message_id: 91, text: 'x' },
      },
    }]);
    await new Promise((r) => setTimeout(r, 200));
    expect(sentMessages).toHaveLength(0);
    expect(createRunQueries(database).getById(run.id).status).toBe('running');
  });
});

describe('ТЗ-17 п.14: /update — git pull с подтверждением', () => {
  const os = require('os');
  let database;
  let cp;
  let originalExecFile;
  let execCalls;
  let execResult;

  beforeEach(() => {
    database = seedDb();
    cp = require('child_process');
    originalExecFile = cp.execFile;
    execCalls = [];
    execResult = { err: null, stdout: '', stderr: '' };
    // telegram.js вызывает require('child_process').execFile в рантайме —
    // паттерн подмены тем же, что launcher.launchRun в других тестах.
    cp.execFile = (cmd, args, opts, cb) => {
      execCalls.push({ cmd, args, opts });
      setImmediate(() => cb(execResult.err, execResult.stdout, execResult.stderr));
    };
    telegram.start(database);
  });

  afterEach(() => {
    cp.execFile = originalExecFile;
  });

  function setUpdatePath(p) {
    createSystemConfigQueries(database).set('stAuto0_path', p);
  }

  async function requestUpdate() {
    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/update' } }]);
    await waitFor(() => sentMessages.some(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Подтвердите обновление')
    ));
    return [...sentMessages].reverse().find(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Подтвердите обновление')
    );
  }

  function confirmUpdate(msg) {
    queueUpdates([{
      update_id: 2,
      callback_query: {
        id: 'cb-upd',
        data: 'cupd',
        message: { chat: { id: ALLOWED_CHAT }, message_id: msg.message_id, text: msg.payload.text },
      },
    }]);
  }

  it('/update отвечает подтверждением с кнопками cupd/cancelconfirm, git не трогается', async () => {
    const msg = await requestUpdate();
    const buttons = msg.payload.reply_markup.inline_keyboard.flat();
    expect(buttons.some((b) => b.text === '✅ Подтвердить' && b.callback_data === 'cupd')).toBe(true);
    expect(buttons.some((b) => b.text === '❌ Отмена' && b.callback_data === 'cancelconfirm')).toBe(true);
    expect(execCalls).toHaveLength(0);
  });

  it('cupd выполняет git pull --ff-only в stAuto0_path и присылает вывод', async () => {
    setUpdatePath(os.tmpdir());
    execResult = { err: null, stdout: 'Updating abc123..def456\nFast-forward\n', stderr: '' };
    const msg = await requestUpdate();
    confirmUpdate(msg);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('✅ Обновлено')));

    expect(execCalls).toHaveLength(1);
    expect(execCalls[0].cmd).toBe('git');
    expect(execCalls[0].args).toEqual(['pull', '--ff-only']);
    expect(execCalls[0].opts.cwd).toBe(os.tmpdir());
    expect(execCalls[0].opts.timeout).toBe(120000);
    const out = [...sentMessages].reverse().find((m) => m.method === 'sendMessage' && m.payload.text.includes('✅ Обновлено'));
    expect(out.payload.text).toContain('Fast-forward');
    // кнопки подтверждения сняты, текст сообщения не тронут
    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    expect(markup.payload.message_id).toBe(msg.message_id);
    expect(markup.payload.reply_markup.inline_keyboard).toHaveLength(0);
    expect(sentMessages.some((m) => m.method === 'editMessageText')).toBe(false);
  });

  it('cupd: Already up to date → «✅ Уже актуально»', async () => {
    setUpdatePath(os.tmpdir());
    execResult = { err: null, stdout: 'Already up to date.\n', stderr: '' };
    const msg = await requestUpdate();
    confirmUpdate(msg);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Уже актуально')));

    const out = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');
    expect(out.payload.text).toContain('✅ Уже актуально');
  });

  it('cupd: ошибка git (не ff-only) → «⚠️ git pull не удался» с выводом', async () => {
    setUpdatePath(os.tmpdir());
    const err = new Error('git failed');
    err.code = 1;
    execResult = { err, stdout: '', stderr: 'fatal: Not possible to fast-forward, aborting.' };
    const msg = await requestUpdate();
    confirmUpdate(msg);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('git pull не удался')));

    const out = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');
    expect(out.payload.text).toContain('fatal: Not possible to fast-forward');
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('не удалось');
  });

  it('cupd: токен в remote URL вывода маскируется', async () => {
    setUpdatePath(os.tmpdir());
    execResult = {
      err: null,
      stdout: 'From https://supersecrettoken123@github.com/user/repo\n   abc..def  main -> main\n',
      stderr: '',
    };
    const msg = await requestUpdate();
    confirmUpdate(msg);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Обновлено')));

    const out = [...sentMessages].reverse().find((m) => m.method === 'sendMessage');
    expect(out.payload.text).toContain('https://[redacted]@github.com');
    expect(out.payload.text).not.toContain('supersecrettoken123');
  });

  it('cupd: каталог stAuto0_path не существует → ошибка без вызова git', async () => {
    setUpdatePath('C:\\nonexistent-stauto0-path-for-test');
    const msg = await requestUpdate();
    confirmUpdate(msg);
    await waitFor(() => sentMessages.some((m) => m.method === 'sendMessage' && m.payload.text.includes('Каталог не найден')));

    expect(execCalls).toHaveLength(0);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('не удалось');
  });

  it('cancelconfirm на сообщении /update снимает кнопки (pendingConfirms)', async () => {
    const msg = await requestUpdate();
    queueUpdates([{
      update_id: 3,
      callback_query: {
        id: 'cb-upd-cancel',
        data: 'cancelconfirm',
        message: { chat: { id: ALLOWED_CHAT }, message_id: msg.message_id, text: msg.payload.text },
      },
    }]);
    await waitFor(() => sentMessages.some((m) => m.method === 'editMessageReplyMarkup'));

    const markup = sentMessages.find((m) => m.method === 'editMessageReplyMarkup');
    expect(markup.payload.message_id).toBe(msg.message_id);
    expect(markup.payload.reply_markup.inline_keyboard).toHaveLength(0);
    expect(execCalls).toHaveLength(0);
    const answer = sentMessages.find((m) => m.method === 'answerCallbackQuery');
    expect(answer.payload.text).toContain('Отменено');
  });
});

describe('ТЗ-19 шаг 1: меню команд из кода (setMyCommands)', () => {
  it('старт включённого модуля → ровно один setMyCommands с 5 командами', async () => {
    telegram.start(seedDb());
    await waitFor(() => syncCommandsCalls.length > 0);

    expect(syncCommandsCalls).toHaveLength(1);
    const commands = syncCommandsCalls[0].commands;
    expect(commands.map((c) => c.command)).toEqual(['runs', 'profiles', 'update', 'help', 'start']);
    for (const c of commands) {
      expect(typeof c.description).toBe('string');
      expect(c.description.length).toBeGreaterThan(0);
    }
  });

  it('выключенный модуль (без токена) — вызова нет вообще', async () => {
    telegram.start(seedDb({ withToken: false }));
    await new Promise((r) => setTimeout(r, 50));

    expect(syncCommandsCalls).toHaveLength(0);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('ok:false от Bot API — warn, но опрос и команды работают', async () => {
    failSetCommands = true;
    telegram.start(seedDb());
    await waitFor(() => syncCommandsCalls.length > 0);

    queueUpdates([{ update_id: 1, message: { chat: { id: ALLOWED_CHAT }, text: '/help' } }]);
    await waitFor(() => sentMessages.some(
      (m) => m.method === 'sendMessage' && m.payload.text.includes('Команды MultiManager'),
    ));
  });

  it('reload() (смена конфига) → setMyCommands уходит повторно', async () => {
    const database = seedDb();
    telegram.start(database);
    await waitFor(() => syncCommandsCalls.length === 1);

    telegram.reload();
    await waitFor(() => syncCommandsCalls.length === 2);
  });
});
