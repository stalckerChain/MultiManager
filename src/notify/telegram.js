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
// Лимит длины сообщения TG (~4096): длинные списки режем до него.
const TG_MESSAGE_LIMIT = 4096;
// Сколько последних прогонов показывать в /status.
const RUN_LIST_LIMIT = 5;
// Сколько клеток матрицы показывать в деталях прогона.
const RUN_DETAIL_CELLS_LIMIT = 30;

// Справка по командам бота (единый язык сообщений — как остальные тексты модуля).
const HELP_TEXT = [
  '🤖 Команды MultiManager:',
  '/status — статистика, последние прогоны и активные расписания с кнопками управления;',
  '/profiles — статусы профилей (запущено / остановлено);',
  '/help — эта справка;',
  '/start — краткое приветствие.',
  '',
  'Кнопки: в /status — запуск расписания, старт/дублирование/повтор/стоп прогона, детали и упавшие клетки; в уведомлении о пропущенном слоте — «Выполнить» / «Отклонить».',
].join('\n');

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

function buildSchedulerFailedText(scheduledRun, schedule) {
  return [
    '⚠️ Шедулер: запуск расписания не удался',
    `Расписание: ${schedule?.name || scheduledRun.schedule_id}`,
    `Слот: ${formatLocal(scheduledRun.planned_start_at)}`,
    `Ошибка: ${truncate(scheduledRun.last_error || 'детали недоступны', ERROR_MESSAGE_LIMIT)}`,
  ].join('\n');
}

function buildRunLine(run) {
  return `• ${run.name || run.id} • ${run.status} • всего ${run.total_tasks ?? 0} / успешно ${run.success_tasks ?? 0} / неуспешно ${run.failed_tasks ?? 0}`;
}

function buildScheduleLine(schedule) {
  const days = Array.isArray(schedule.days_of_week) ? schedule.days_of_week.join(', ') : String(schedule.days_of_week || '');
  return `• ${schedule.name || schedule.id} • ${schedule.time_of_day} • дни ${days}`;
}

// Кнопки прогона: pending — Run; любой другой статус — дублирование/повтор;
// running — ещё и стоп; partial — список упавших. Детали — у всех.
function buildRunButtons(run) {
  if (run.status === 'pending') {
    return [
      { text: 'Run', callback_data: `startrun:${run.id}` },
      { text: 'Детали', callback_data: `rundetail:${run.id}` },
    ];
  }
  const row = [];
  if (run.status === 'running') {
    row.push({ text: 'Стоп', callback_data: `stoprun:${run.id}` });
  }
  row.push({ text: 'Дублировать', callback_data: `dup:${run.id}` });
  row.push({ text: 'Повторить неуспешные', callback_data: `retry:${run.id}` });
  if (run.status === 'partial') {
    row.push({ text: 'Что упало', callback_data: `runfailed:${run.id}` });
  }
  row.push({ text: 'Детали', callback_data: `rundetail:${run.id}` });
  return row;
}

// Сообщение /status: статистика, последние прогоны и активные расписания
// с кнопками управления. Возвращает { text, keyboard }.
function buildStatusMessage() {
  const { total: runsTotal, items: runItems } = createRunQueries(db).getAll(1, 1000);
  const running = runItems.filter((r) => r.status === 'running').length;
  const schedules = createScheduleQueries(db).getAll();
  const activeSchedules = schedules.filter((s) => s.is_active);
  const missed = createScheduledRunQueries(db).getMissed().length;
  // template-прогоны служебные — в список не попадают.
  const runs = runItems.slice(0, RUN_LIST_LIMIT).filter((r) => r.status !== 'template');

  const buildText = (runList) => [
    '📊 Статус MultiManager',
    `Прогонов: ${runsTotal} (выполняется: ${running})`,
    `Расписаний: ${schedules.length} (активных: ${activeSchedules.length})`,
    `Пропущенных слотов: ${missed}`,
    '',
    '🏃 Последние прогоны',
    ...runList.map(buildRunLine),
    '',
    '⏰ Активные расписания',
    ...activeSchedules.map(buildScheduleLine),
  ].join('\n');

  // Лимит TG ~4096: режем список прогонов, статистика первой.
  let visibleRuns = runs;
  let text = buildText(visibleRuns);
  while (text.length > TG_MESSAGE_LIMIT && visibleRuns.length > 0) {
    visibleRuns = visibleRuns.slice(0, -1);
    text = buildText(visibleRuns);
  }
  if (text.length > TG_MESSAGE_LIMIT) {
    text = truncate(text, TG_MESSAGE_LIMIT);
  }

  const keyboard = [
    ...visibleRuns.map(buildRunButtons),
    ...activeSchedules.map((s) => [{ text: 'Запустить', callback_data: `trig:${s.id}` }]),
  ];
  return { text, keyboard };
}

// /profiles: счётчики запущенных/остановленных + полный список только
// не-остановленных (running/starting с именами); остановленные — счётчиком.
// В сообщение попадают только имя и статус профиля — секретов нет.
function buildProfilesText() {
  const profiles = createProfileQueries(db).getAll();
  const running = profiles.filter((p) => p.status === 'running').length;
  const stopped = profiles.filter((p) => p.status === 'stopped').length;
  const notStopped = profiles.filter((p) => p.status !== 'stopped');
  const lines = [
    '👤 Профили',
    `Запущено: ${running} / Остановлено: ${stopped}`,
  ];
  if (notStopped.length > 0) {
    lines.push('', 'Не остановлены:');
    for (const p of notStopped) {
      lines.push(`• ${p.name} — ${p.status}`);
    }
  }
  return truncate(lines.join('\n'), TG_MESSAGE_LIMIT);
}

// Детали прогона: клетки матрицы (проект × профиль со статусами), длинные
// списки резать до RUN_DETAIL_CELLS_LIMIT + счётчик остатка.
function buildRunDetailText(runId) {
  const run = createRunQueries(db).getById(runId);
  if (!run) return '⚠️ Прогон не найден';
  const tasks = createRunTaskQueries(db).getByRunId(runId);
  const shown = tasks.slice(0, RUN_DETAIL_CELLS_LIMIT);
  const lines = [
    `🔎 Прогон: ${run.name || run.id}`,
    `Статус: ${run.status}`,
    `Клеток: ${tasks.length}`,
    '',
    ...shown.map((t) => `• ${t.project_name} × ${t.profile_name || t.profile_id} — ${t.status}`),
  ];
  if (tasks.length > shown.length) {
    lines.push(`…и ещё ${tasks.length - shown.length}`);
  }
  return truncate(lines.join('\n'), TG_MESSAGE_LIMIT);
}

// Список упавших клеток partial-прогона с текстами ошибок (обрезка как в пушах).
function buildRunFailedText(runId) {
  const run = createRunQueries(db).getById(runId);
  if (!run) return '⚠️ Прогон не найден';
  const failed = createRunTaskQueries(db).getByRunId(runId).filter((t) => t.status === 'failed');
  if (failed.length === 0) return '✅ Ошибок нет';
  const lines = [`❌ Упавшие клетки прогона ${run.name || run.id} (${failed.length})`, ''];
  for (const t of failed) {
    lines.push(`• ${t.project_name} × ${t.profile_name || t.profile_id}`);
    lines.push(`  ${truncate(t.error_message || 'детали недоступны', ERROR_MESSAGE_LIMIT)}`);
  }
  return truncate(lines.join('\n'), TG_MESSAGE_LIMIT);
}

// Правка исходного сообщения /status: пересобирает текст и клавиатуру из
// текущего состояния БД (обновляет строки прогонов, убирает кнопки
// завершённых переходов). Идентичный текст не правится — TG отклоняет.
async function editStatusMessage(cfg, chatId, messageId, originalText) {
  const status = buildStatusMessage();
  if (status.text === originalText) return;
  try {
    await callApi(cfg.token, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: redactSecrets(status.text),
      reply_markup: { inline_keyboard: status.keyboard },
    });
  } catch (err) {
    logger.warn({ err: err.message }, 'telegram: editMessageText не удался');
  }
}

// Двухшаговое подтверждение запуска: первый тап по «Запустить» (`trig`) или
// «Run» (`startrun`) не выполняет действие, а заменяет ряд кнопок на
// «✅ Подтвердить» (`ctrig:<id>` / `cstartrun:<id>`) + «❌ Отмена»
// (`cancelconfirm`) — защита от случайного тапа на телефоне. Состояния на
// сервере нет: колбэки подтверждения выполняют действие как обычные нажатия.
// Клавиатура пересобирается из текущего состояния БД; если кнопки в ней уже
// нет (стало неактуально), возвращает null.
function buildConfirmKeyboard(callbackData) {
  const status = buildStatusMessage();
  const confirmRow = [
    { text: '✅ Подтвердить', callback_data: `c${callbackData}` },
    { text: '❌ Отмена', callback_data: 'cancelconfirm' },
  ];
  const keyboard = status.keyboard.map((row) => (
    row.some((b) => b.callback_data === callbackData) ? confirmRow : row
  ));
  return keyboard.some((row) => row === confirmRow) ? keyboard : null;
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

// Хендлер run_task_update: прогон даёт единственное уведомление — финиш по
// терминальному статусу (провалы отдельных клеток не пушятся: на прогоне
// из ~800 клеток это сотни сообщений; ошибки смотрятся в деталях прогона
// и кнопке «Что упало»).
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
    const status = buildStatusMessage();
    await sendMessage(cfg, chatId, status.text, {
      reply_markup: { inline_keyboard: status.keyboard },
    });
  } else if (text === '/start' || text.startsWith('/start')) {
    await sendMessage(cfg, chatId, 'MultiManager: бот мониторинга автоматизации. Команда: /status');
  } else if (text === '/profiles' || text.startsWith('/profiles')) {
    await sendMessage(cfg, chatId, buildProfilesText());
  } else if (text === '/help' || text.startsWith('/help')) {
    await sendMessage(cfg, chatId, HELP_TEXT);
  }
}

async function handleCallbackQuery(cq, cfg) {
  const chatId = String(cq.message?.chat?.id ?? '');
  if (!isAllowedChat(chatId, cfg)) {
    logger.warn('telegram: callback из чата вне allowlist проигнорирован');
    return;
  }
  const data = String(cq.data || '');
  const missedMatch = /^(exec|dismiss):([^:\s]+):([^:\s]+)$/.exec(data);
  const actionMatch = /^(trig|startrun|dup|retry|stoprun|rundetail|runfailed):([^:\s]+)$/.exec(data);
  const confirmMatch = /^(ctrig|cstartrun):([^:\s]+)$/.exec(data);
  if (!missedMatch && !actionMatch && !confirmMatch && data !== 'cancelconfirm') return;
  const action = missedMatch ? missedMatch[1]
    : actionMatch ? actionMatch[1]
    : confirmMatch ? confirmMatch[1]
    : 'cancelconfirm';
  const targetId = missedMatch ? missedMatch[2]
    : actionMatch ? actionMatch[2]
    : confirmMatch ? confirmMatch[2]
    : null;
  const scheduledRunId = missedMatch ? missedMatch[3] : null;

  // editOriginal — правка исходного сообщения /status после действия;
  // followUpText — ответ новым сообщением (детали / упавшие клетки);
  // editKeyboard — правка только клавиатуры (подтверждение / его отмена).
  let resultText = '';
  let editOriginal = false;
  let followUpText = null;
  let editKeyboard = null;
  const messageId = cq.message?.message_id;
  const original = cq.message?.text || '';

  try {
    if (action === 'exec') {
      const result = schedulesApi.executeMissedRun(db, targetId, scheduledRunId);
      resultText = result.ok ? '▶️ Запуск создан' : `⚠️ Не выполнено: ${truncate(result.error, 150)}`;
    } else if (action === 'dismiss') {
      const result = schedulesApi.dismissMissedRun(db, targetId, scheduledRunId);
      resultText = result.ok ? '🚫 Слот отклонён' : `⚠️ Не отклонено: ${truncate(result.error, 150)}`;
    } else if (action === 'trig' || action === 'startrun') {
      // Первый тап не выполняет действие: показываем двухшаговое
      // подтверждение. Выполнение — по ctrig:/cstartrun:.
      const keyboard = buildConfirmKeyboard(`${action}:${targetId}`);
      if (!keyboard) {
        resultText = '⚠️ Устарело — отправьте /status заново';
      } else {
        resultText = '☝️ Подтвердите запуск';
        editKeyboard = keyboard;
      }
    } else if (action === 'ctrig') {
      const result = schedulesApi.triggerScheduleNow(db, targetId);
      if (result.ok) {
        resultText = '▶️ Запуск создан';
      } else if (result.code === 'SCHEDULE_INACTIVE') {
        resultText = '⚠️ Расписание выключено';
      } else {
        resultText = `⚠️ Не запущено: ${truncate(result.error, 150)}`;
      }
      editOriginal = true;
    } else if (action === 'cstartrun') {
      const { launchRun } = require('../executor/launcher');
      await launchRun(targetId, { db });
      resultText = '▶️ Прогон запущен';
      editOriginal = true;
    } else if (action === 'cancelconfirm') {
      resultText = '🚫 Отменено';
      // Пересборка исходного /status той же функцией, что пост-экшен
      // обновление (ТЗ-9); при неизменившемся тексте правим только клавиатуру.
      const status = buildStatusMessage();
      if (status.text === original) {
        editKeyboard = status.keyboard;
      } else {
        editOriginal = true;
      }
    } else if (action === 'dup' || action === 'retry') {
      const mode = action === 'dup' ? 'duplicate' : 'retry';
      const result = require('../api/runs').cloneRun(targetId, mode, { db });
      if (result.ok) {
        resultText = `▶️ Создан прогон: ${truncate(result.run.name, 100)}`;
      } else if (result.status === 404) {
        resultText = '⚠️ Прогон не найден';
      } else if (result.status === 400) {
        resultText = mode === 'retry' ? '⚠️ Нечего повторять' : '⚠️ Нечего дублировать';
      } else {
        resultText = '⚠️ Не удалось создать прогон';
      }
      editOriginal = true;
    } else if (action === 'stoprun') {
      const result = require('../api/runs').cancelRun(targetId, { db });
      if (result.ok) {
        resultText = '⏹ Прогон остановлен';
      } else if (result.status === 404) {
        resultText = '⚠️ Прогон не найден';
      } else {
        resultText = '⚠️ Не удалось остановить прогон';
      }
      editOriginal = true;
    } else if (action === 'rundetail') {
      resultText = '⬇️ Детали прогона';
      followUpText = buildRunDetailText(targetId);
    } else if (action === 'runfailed') {
      resultText = '⬇️ Ошибки прогона';
      followUpText = buildRunFailedText(targetId);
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

  if (followUpText) {
    await sendMessage(cfg, chatId, followUpText);
  }

  if (!messageId) return;
  if (editKeyboard) {
    // Правка только клавиатуры: текст сообщения не менялся (двухшаговое
    // подтверждение и его отмена).
    try {
      await callApi(cfg.token, 'editMessageReplyMarkup', {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: editKeyboard },
      });
    } catch (err) {
      logger.warn({ err: err.message }, 'telegram: editMessageReplyMarkup не удался');
    }
  } else if (missedMatch) {
    // Прежнее поведение missed-кнопок: итог добавляется к сообщению,
    // кнопки убираются.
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
  } else if (editOriginal) {
    await editStatusMessage(cfg, chatId, messageId, original);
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
  buildSchedulerFailedText,
};
