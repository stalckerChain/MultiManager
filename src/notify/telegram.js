const { logger } = require('../logger');
const { onBroadcast, offBroadcast } = require('../core/websocket');
const {
  createSystemConfigQueries,
  createScheduleQueries,
  createScheduledRunQueries,
  createRunQueries,
  createRunTaskQueries,
  createProfileQueries,
} = require('../db/queries');
const schedulesApi = require('../api/schedules');

const API_BASE = 'https://api.telegram.org/bot';
const POLL_TIMEOUT_S = 30;
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 60000;
const ERROR_MESSAGE_LIMIT = 500;
// Bot API: токен имеет вид <digits>:<secret>. Используется для маскирования
// секретов в исходящих текстах и логах.
const BOT_TOKEN_RE = /\d{6,}:[A-Za-z0-9_-]{20,}/g;

// Модуль держит состояние процесса: БД, флаг остановки, контроллер abort
// для long-polling и множество идемпотентности уведомлений.
let db = null;
let stopped = true;
let abortController = null;
let stopDeferred = null;
let backoff = BACKOFF_MIN_MS;
const notified = new Set();

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function getDatabaseSafe() {
  try {
    return require('../db').getDatabase();
  } catch (_e) {
    return null;
  }
}

function readConfig() {
  if (!db) return null;
  try {
    const cfg = createSystemConfigQueries(db);
    const token = (cfg.get('telegram_bot_token') || '').trim();
    const enabled = (cfg.get('telegram_enabled') || '0') === '1';
    let chatIds = [];
    try {
      const raw = cfg.get('telegram_chat_ids');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          chatIds = parsed
            .map((v) => String(v).trim())
            .filter((v) => /^-?\d+$/.test(v));
        }
      }
    } catch (_e) {
      chatIds = [];
    }
    return { token, enabled, chatIds };
  } catch (err) {
    logger.warn({ err: err.message }, 'telegram: не удалось прочитать конфиг');
    return null;
  }
}

function isEnabled() {
  const cfg = readConfig();
  return !!(cfg && cfg.enabled && cfg.token);
}

function isAllowedChat(chatId, cfg) {
  return cfg.chatIds.includes(String(chatId));
}

// Убирает bot-токеноподобные последовательности из любого исходящего текста.
function redactSecrets(text) {
  return String(text).replace(BOT_TOKEN_RE, '[redacted]');
}

function truncate(text, limit) {
  const str = String(text == null ? '' : text);
  return str.length > limit ? `${str.slice(0, limit)}…` : str;
}

function formatLocal(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  return d.toLocaleString();
}

function buildMissedText(scheduledRun, schedule) {
  return [
    '⏰ Пропущен слот расписания',
    `Расписание: ${schedule?.name || scheduledRun.schedule_id}`,
    `План: ${formatLocal(scheduledRun.planned_start_at)}`,
  ].join('\n');
}

function buildRunFinishedText(run) {
  return [
    '✅ Прогон завершён',
    `Прогон: ${run.name || run.id}`,
    `Статус: ${run.status}`,
    `Успешно: ${run.success_tasks ?? 0}, ошибок: ${run.failed_tasks ?? 0}, всего: ${run.total_tasks ?? 0}`,
  ].join('\n');
}

function buildTaskFailedText(task, profileName) {
  return [
    '❌ Задача провалена',
    `Проект: ${task.project_name}`,
    `Профиль: ${profileName || task.profile_id}`,
    `Ошибка: ${truncate(task.error_message || 'детали недоступны', ERROR_MESSAGE_LIMIT)}`,
  ].join('\n');
}

function buildSchedulerFailedText(scheduledRun, schedule) {
  return [
    '⚠️ Шедулер: запуск расписания не удался',
    `Расписание: ${schedule?.name || scheduledRun.schedule_id}`,
    `Слот: ${formatLocal(scheduledRun.planned_start_at)}`,
    `Ошибка: ${truncate(scheduledRun.last_error || 'детали недоступны', ERROR_MESSAGE_LIMIT)}`,
  ].join('\n');
}

function buildStatusText() {
  const { total: runsTotal, items: runItems } = createRunQueries(db).getAll(1, 1000);
  const running = runItems.filter((r) => r.status === 'running').length;
  const schedules = createScheduleQueries(db).getAll();
  const activeSchedules = schedules.filter((s) => s.is_active).length;
  const missed = createScheduledRunQueries(db).getMissed().length;
  return [
    '📊 Статус MultiManager',
    `Прогонов: ${runsTotal} (выполняется: ${running})`,
    `Расписаний: ${schedules.length} (активных: ${activeSchedules})`,
    `Пропущенных слотов: ${missed}`,
  ].join('\n');
}

async function callApi(token, method, payload) {
  const res = await fetch(`${API_BASE}${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: abortController ? abortController.signal : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_e) {
    data = null;
  }
  return data;
}

async function sendMessage(cfg, chatId, text, extra = {}) {
  const data = await callApi(cfg.token, 'sendMessage', {
    chat_id: chatId,
    text: redactSecrets(text),
    ...extra,
  });
  if (!data || data.ok !== true) {
    logger.warn({ err: data?.description || 'unknown' }, 'telegram: sendMessage отклонён');
    return null;
  }
  return data.result;
}

async function sendToAllowed(cfg, text, extra) {
  if (!cfg.chatIds.length) return null;
  let lastMessageId = null;
  for (const chatId of cfg.chatIds) {
    const result = await sendMessage(cfg, chatId, text, extra);
    if (result && result.message_id) lastMessageId = result.message_id;
  }
  return lastMessageId;
}

async function handleScheduledRunUpdate(scheduledRun, cfg) {
  if (!scheduledRun) return;
  if (scheduledRun.status === 'missed') {
    const key = `missed:${scheduledRun.id}:${scheduledRun.status}`;
    if (notified.has(key)) return;
    const schedule = createScheduleQueries(db).getByIdRaw(scheduledRun.schedule_id);
    await sendToAllowed(cfg, buildMissedText(scheduledRun, schedule), {
      reply_markup: {
        inline_keyboard: [[
          { text: 'Выполнить', callback_data: `exec:${scheduledRun.schedule_id}:${scheduledRun.id}` },
          { text: 'Отклонить', callback_data: `dismiss:${scheduledRun.schedule_id}:${scheduledRun.id}` },
        ]],
      },
    });
    notified.add(key);
  } else if (scheduledRun.status === 'failed') {
    const key = `schedfail:${scheduledRun.id}`;
    if (notified.has(key)) return;
    const schedule = createScheduleQueries(db).getByIdRaw(scheduledRun.schedule_id);
    await sendToAllowed(cfg, buildSchedulerFailedText(scheduledRun, schedule));
    notified.add(key);
  }
}

const TERMINAL_RUN_STATUSES = ['completed', 'partial', 'cancelled'];

async function handleRunTaskUpdate(event, cfg) {
  const runId = event.run_id;
  if (!runId) return;
  const run = createRunQueries(db).getById(runId);
  if (!run) return;
  if (TERMINAL_RUN_STATUSES.includes(run.status)) {
    const key = `run:${runId}:${run.status}`;
    if (!notified.has(key)) {
      notified.add(key);
      await sendToAllowed(cfg, buildRunFinishedText(run));
    }
  }
  const task = event.task;
  if (task && task.status === 'failed') {
    const key = `task:${task.id}:failed`;
    if (!notified.has(key)) {
      notified.add(key);
      const taskRow = createRunTaskQueries(db).getByRunId(runId).find((t) => t.id === task.id) || task;
      let profileName = taskRow.profile_name;
      if (!profileName && taskRow.profile_id) {
        profileName = createProfileQueries(db).getById(taskRow.profile_id)?.name;
      }
      await sendToAllowed(cfg, buildTaskFailedText(taskRow, profileName));
    }
  }
}

async function notify(event) {
  if (!event || typeof event !== 'object') return;
  if (event.type !== 'scheduled_run_update' && event.type !== 'run_task_update') return;
  const cfg = readConfig();
  if (!cfg || !cfg.enabled || !cfg.token) return;
  try {
    if (event.type === 'scheduled_run_update') {
      await handleScheduledRunUpdate(event.scheduled_run, cfg);
    } else {
      await handleRunTaskUpdate(event, cfg);
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'telegram: обработка события не удалась');
  }
}

async function handleMessage(message, cfg) {
  const chatId = String(message.chat?.id ?? '');
  if (!isAllowedChat(chatId, cfg)) {
    logger.warn('telegram: сообщение из чата вне allowlist проигнорировано');
    return;
  }
  const text = (message.text || '').trim();
  if (text === '/status' || text.startsWith('/status')) {
    await sendMessage(cfg, chatId, buildStatusText());
  } else if (text === '/start' || text.startsWith('/start')) {
    await sendMessage(cfg, chatId, 'MultiManager: бот мониторинга автоматизации. Команда: /status');
  }
}

async function handleCallbackQuery(cq, cfg) {
  const chatId = String(cq.message?.chat?.id ?? '');
  if (!isAllowedChat(chatId, cfg)) {
    logger.warn('telegram: callback из чата вне allowlist проигнорирован');
    return;
  }
  const match = /^(exec|dismiss):([^:\s]+):([^:\s]+)$/.exec(String(cq.data || ''));
  if (!match) return;
  const [, action, scheduleId, scheduledRunId] = match;

  let resultText;
  try {
    if (action === 'exec') {
      const result = schedulesApi.executeMissedRun(db, scheduleId, scheduledRunId);
      resultText = result.ok ? '▶️ Запуск создан' : `⚠️ Не выполнено: ${truncate(result.error, 150)}`;
    } else {
      const result = schedulesApi.dismissMissedRun(db, scheduleId, scheduledRunId);
      resultText = result.ok ? '🚫 Слот отклонён' : `⚠️ Не отклонено: ${truncate(result.error, 150)}`;
    }
  } catch (err) {
    resultText = `⚠️ Ошибка: ${truncate(err.message, 150)}`;
  }

  try {
    await callApi(cfg.token, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: resultText.slice(0, 190),
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'telegram: answerCallbackQuery не удался');
  }

  const messageId = cq.message?.message_id;
  if (messageId) {
    const original = cq.message?.text || '';
    try {
      await callApi(cfg.token, 'editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: redactSecrets(`${original}\n\n${resultText}`),
        reply_markup: { inline_keyboard: [] },
      });
    } catch (err) {
      logger.warn({ err: err.message }, 'telegram: editMessageText не удался');
    }
  }
}

async function handleUpdate(update, cfg) {
  if (update.message) {
    await handleMessage(update.message, cfg);
  } else if (update.callback_query) {
    await handleCallbackQuery(update.callback_query, cfg);
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (stopDeferred) {
      stopDeferred.promise.then(() => {
        clearTimeout(timer);
        resolve();
      });
    }
  });
}

async function getUpdates(cfg) {
  const data = await callApi(cfg.token, 'getUpdates', {
    offset,
    timeout: POLL_TIMEOUT_S,
    allowed_updates: ['message', 'callback_query'],
  });
  if (!data || data.ok !== true) {
    throw new Error(data?.description || 'getUpdates failed');
  }
  return data.result || [];
}

let offset = 0;

async function pollLoop() {
  while (!stopped) {
    const cfg = readConfig();
    if (!cfg || !cfg.enabled || !cfg.token) {
      // Токен удалён или модуль выключен — опрос прекращается.
      break;
    }
    try {
      const updates = await getUpdates(cfg);
      for (const update of updates) {
        if (stopped) break;
        offset = update.update_id + 1;
        try {
          await handleUpdate(update, cfg);
        } catch (err) {
          logger.warn({ err: err.message }, 'telegram: обработка update не удалась');
        }
      }
      backoff = BACKOFF_MIN_MS;
    } catch (err) {
      if (stopped) break;
      logger.warn({ err: err.message }, 'telegram: getUpdates не удался');
      await sleep(backoff);
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    }
  }
}

function start(database) {
  db = database || getDatabaseSafe();
  if (!db) {
    logger.warn('telegram: БД недоступна, модуль выключен');
    return;
  }
  if (!isEnabled()) {
    logger.info('telegram: модуль выключен (нет токена или telegram_enabled=0)');
    return;
  }
  stopped = false;
  backoff = BACKOFF_MIN_MS;
  offset = 0;
  abortController = new AbortController();
  stopDeferred = deferred();
  onBroadcast(notify);
  pollLoop().catch((err) => {
    logger.error({ err: err.message }, 'telegram: цикл опроса упал');
  });
  logger.info('telegram: модуль запущен (long polling)');
}

function stop() {
  stopped = true;
  offBroadcast(notify);
  if (abortController) {
    try {
      abortController.abort();
    } catch (_e) { /* ignore */ }
    abortController = null;
  }
  if (stopDeferred) {
    stopDeferred.resolve();
    stopDeferred = null;
  }
  notified.clear();
  db = null;
}

// Перечитывает конфиг и перезапускает модуль (смена/удаление токена, включение
// или выключение в Settings без перезапуска Core). Идемпотентен: повторный
// вызов без изменений конфигурации не дублирует подписчиков и опрос.
function reload() {
  const currentDb = db;
  if (!currentDb) return;
  stop();
  start(currentDb);
}

module.exports = {
  start,
  stop,
  reload,
  notify,
  isEnabled,
  readConfig,
  redactSecrets,
  truncate,
  buildMissedText,
  buildRunFinishedText,
  buildTaskFailedText,
  buildSchedulerFailedText,
};
