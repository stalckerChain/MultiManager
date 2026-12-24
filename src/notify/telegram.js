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
// Сколько последних прогонов показывать в /runs.
const RUN_LIST_LIMIT = 15;
// Матрица деталей прогона: всего 8 колонок (№ + 7 проектов) — Telegram
// обрезает более широкие таблицы, поэтому проекты листаются страницами.
const MATRIX_TOTAL_COLUMNS = 8;
const MATRIX_PROJECTS_PER_PAGE = MATRIX_TOTAL_COLUMNS - 1;
// Сколько аккаунтов на странице: ширину и высоту сетки задаёт Telegram,
// поэтому фиксированное значение читается предсказуемо.
const MATRIX_ACCOUNTS_PER_PAGE = 10;
// Ширина колонок таблицы в символах (эмодзи считаем как 2).
const MATRIX_ACCOUNT_WIDTH = 4;
const MATRIX_PROJECT_WIDTH = 8;

// Справка по командам бота (единый язык сообщений — как остальные тексты модуля).
const HELP_TEXT = [
  '🤖 Команды MultiManager:',
  '/runs — статистика, последние прогоны и активные расписания с кнопками управления;',
  '/profiles — статусы профилей (запущено / остановлено);',
  '/update — обновить код (git pull) с подтверждением;',
  '/help — эта справка;',
  '/start — краткое приветствие.',
  '',
  'Кнопки: /runs — каждая строка прогона открывает его действия (запуск/стоп, дублирование, повтор, детали, упавшие); у расписаний — «Запустить»; в уведомлении о пропущенном слоте — «Выполнить» / «Отклонить».',
].join('\n');

// Меню команд «/» в чате (Bot API setMyCommands). Полная замена списка
// default-scope — deleteMyCommands не нужен; меню всегда соответствует
// обрабатываемым командам, ручная настройка BotFather не требуется.
const BOT_COMMANDS = [
  { command: 'runs', description: 'Статистика и управление прогонами' },
  { command: 'profiles', description: 'Статусы профилей' },
  { command: 'update', description: 'Обновить код (git pull) с подтверждением' },
  { command: 'help', description: 'Справка по командам' },
  { command: 'start', description: 'Краткое приветствие' },
];

// Синхронизация меню команд при старте модуля. Fire-and-forget: вызывается
// без await из start() (не блокирует опрос); сбой — warn, модуль продолжает
// работать. Повторный вызов идемпотентен (setMyCommands заменяет список).
async function syncCommands() {
  const cfg = readConfig();
  if (!cfg || !cfg.enabled || !cfg.token) return;
  try {
    const data = await callApi(cfg.token, 'setMyCommands', { commands: BOT_COMMANDS });
    if (!data || data.ok !== true) {
      logger.warn({ err: (data && data.description) || 'unknown' }, 'telegram: setMyCommands отклонён');
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'telegram: setMyCommands не удался');
  }
}

// Модуль держит состояние процесса: БД, флаг остановки, контроллер abort
// для long-polling и множество идемпотентности уведомлений.
let db = null;
let stopped = true;
let abortController = null;
let stopDeferred = null;
let backoff = BACKOFF_MIN_MS;
const notified = new Set();
// Открытые интерактивные сообщения: меню прогона и матрица деталей.
// chatId -> { messageId, runId }; правятся по мере листания/действий.
const runMenus = new Map();
const matrixPages = new Map();
// Сообщения-подтверждения (после dup/retry — запуск нового прогона, /update):
// chatId -> { messageId }. «❌ Отмена» снимает кнопки только с такого сообщения;
// статус и меню пересобираются как раньше (сверка по messageId).
const pendingConfirms = new Map();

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
// Дополнительно маскирует креды в git-URL (`https://token@host`, п.14: вывод
// git pull может содержать remote с токеном).
const GIT_CRED_RE = /(https?:\/\/)[^@\s]+@/g;
function redactSecrets(text) {
  return String(text).replace(BOT_TOKEN_RE, '[redacted]').replace(GIT_CRED_RE, '$1[redacted]@');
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

// Дата/время для строки списка запусков: ДД.ММ ЧЧ:ММ (локальное время).
// created_at приходит из SQLite (UTC без зоны) или ISO с Z — приводим к UTC,
// иначе Node на Windows парсит «ГГГГ-ММ-ДД ЧЧ:ММ:СС» как локальное время.
function parseDbTimestamp(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const str = String(value).trim();
  const naive = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(str);
  const normalized = naive ? `${naive[1]}-${naive[2]}-${naive[3]}T${naive[4]}:${naive[5]}:${naive[6]}Z` : str;
  const t = new Date(normalized).getTime();
  return Number.isFinite(t) ? t : null;
}

function formatShortDateTime(value) {
  const ms = parseDbTimestamp(value);
  if (ms == null) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Ширина строки в терминале/Telegram: эмодзи и CJK занимают 2 колонки,
// остальные символы — 1. Нужно, чтобы таблица не «разъезжалась».
function displayWidth(str) {
  let width = 0;
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    width += (cp >= 0x1100 && (
      cp <= 0x115f
      || cp === 0x2329 || cp === 0x232a
      || (cp >= 0x2e80 && cp <= 0xa4cf)
      || (cp >= 0xac00 && cp <= 0xd7a3)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe6f)
      || (cp >= 0xff00 && cp <= 0xff60)
      || (cp >= 0xffe0 && cp <= 0xffe6)
      || (cp >= 0x1f300 && cp <= 0x1faff)
      || (cp >= 0x2600 && cp <= 0x27bf)
      || (cp >= 0x1f000 && cp <= 0x1f2ff)
    )) ? 2 : 1;
  }
  return width;
}

function padEndWidth(str, width) {
  const s = String(str == null ? '' : str);
  const pad = width - displayWidth(s);
  return pad > 0 ? s + ' '.repeat(pad) : s;
}

// Обрезка по ширине (в колонках), а не по числу code units.
function truncateWidth(str, width) {
  const s = String(str == null ? '' : str);
  if (displayWidth(s) <= width) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = displayWidth(ch);
    if (w + cw > width - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

// Иконки статусов прогона и задачи.
const RUN_STATUS_ICONS = {
  completed: '✅',
  partial: '⚠️',
  cancelled: '⛔',
  running: '▶️',
  pending: '⏳',
  template: '🧩',
};

const TASK_STATUS_ICONS = {
  success: '✅',
  failed: '❌',
  pending: '⏳',
  queued: '⏳',
  running: '🔄',
  // Пары аккаунт×проект может не быть вовсе — отличать «не запускалось»
  // от «ожидает» иначе путается.
  missing: '⚫',
};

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

// Строка прогона в списке /runs: одна строка, «сам запуск» и «детали»
// разделены `|`. Подписи счётчиков — эмодзи, место не тратится.
function buildRunLine(run, taskCounts) {
  const counts = taskCounts || {};
  const icon = RUN_STATUS_ICONS[run.status] || '▫️';
  const name = run.name || run.id;
  const date = formatShortDateTime(run.created_at);
  const total = run.total_tasks ?? 0;
  const success = counts.success ?? run.success_tasks ?? 0;
  const failed = counts.failed ?? run.failed_tasks ?? 0;
  const queued = counts.queued ?? 0;
  const pending = counts.pending ?? Math.max(0, total - (run.completed_tasks ?? 0));
  const head = [icon, date].filter(Boolean).join(' ');
  return `${head} ${name} | 👥${total} ✅${success} ❌${failed} 🔄${queued} ⏳${pending}`;
}

function buildScheduleLine(schedule) {
  const days = Array.isArray(schedule.days_of_week) ? schedule.days_of_week.join(', ') : String(schedule.days_of_week || '');
  return `• ${schedule.name || schedule.id} • ${schedule.time_of_day} • дни ${days}`;
}

// Кнопка-строка прогона: сама строка списка и есть кнопка, отдельной колонки
// кнопок нет — так и читается, и нажимается.
function buildRunMenuButton(run, taskCounts) {
  return { text: buildRunLine(run, taskCounts), callback_data: `runmenu:${run.id}` };
}

// Действия прогона двумя рядами: ряд 1 — запуск/стоп, дублирование, повтор;
// ряд 2 — упавшие (только partial), детали, возврат.
function buildRunMenuRows(run) {
  if (!run) return [];
  const row1 = [];
  if (run.status === 'pending') {
    row1.push({ text: '▶️ Запустить', callback_data: `startrun:${run.id}` });
  } else if (run.status === 'running') {
    row1.push({ text: '⏹ Остановить', callback_data: `stoprun:${run.id}` });
  }
  row1.push({ text: 'Дублировать', callback_data: `dup:${run.id}` });
  row1.push({ text: 'Повторить неуспешные', callback_data: `retry:${run.id}` });

  const row2 = [];
  if (run.status === 'partial') {
    row2.push({ text: 'Что упало', callback_data: `runfailed:${run.id}` });
  }
  row2.push({ text: 'Детали', callback_data: `rundetail:${run.id}` });
  row2.push({ text: '← Назад', callback_data: 'menuback' });
  return [row1, row2];
}

function buildRunMenuText(run) {
  return [
    `⚙️ Прогон: ${run.name || run.id}`,
    `Статус: ${run.status}`,
    `Всего ${run.total_tasks ?? 0} / успешно ${run.success_tasks ?? 0} / неуспешно ${run.failed_tasks ?? 0}`,
  ].join('\n');
}

// Матрица прогона: строки — аккаунты (по profiles.number), колонки — проекты.
// Возвращает { run, accounts, projects, cells, counts } или null.
function buildRunMatrix(runId) {
  const run = createRunQueries(db).getById(runId);
  if (!run) return null;
  const tasks = createRunTaskQueries(db).getByRunId(runId);

  const accounts = [];
  const accountIndex = new Map();
  const projects = [];
  const projectIndex = new Map();
  const cells = new Map();
    // Сами задачи — для деталей клетки (ошибка, попытки, время).
    const taskMap = new Map();
    const counts = { success: 0, failed: 0, pending: 0, running: 0, queued: 0 };

    for (const task of tasks) {
    let ai = accountIndex.get(task.profile_id);
    if (ai === undefined) {
      ai = accounts.length;
      accountIndex.set(task.profile_id, ai);
      accounts.push({
        id: task.profile_id,
        number: Number.isFinite(Number(task.profile_number)) ? Number(task.profile_number) : null,
        name: task.profile_name || task.profile_id,
      });
    }
    let pi = projectIndex.get(task.project_name);
    if (pi === undefined) {
      pi = projects.length;
      projectIndex.set(task.project_name, pi);
      projects.push(task.project_name);
    }
    cells.set(`${ai}|${pi}`, task.status);
    taskMap.set(`${ai}|${pi}`, task);
    if (Object.prototype.hasOwnProperty.call(counts, task.status)) counts[task.status] += 1;
  }

  accounts.sort((a, b) => {
    if (a.number == null && b.number == null) return String(a.name).localeCompare(String(b.name));
    if (a.number == null) return 1;
    if (b.number == null) return -1;
    return a.number - b.number;
  });

  return { run, accounts, projects, cells, tasks: taskMap, counts };
}

// Страница матрицы. Таблицы символами больше нет: каждая клетка — кнопка,
// поэтому сетка не разъезжается (ширину задаёт сам Telegram), а нажатие на
// клетку показывает аккаунт, проект и статус.
function renderMatrixPage(data, projOffset, acctOffset) {
  const { run, accounts, projects, cells } = data;
  const totalProjects = projects.length;
  // Кламп к последней полной странице, а не к «последней строке».
  const projStart = Math.min(Math.max(0, projOffset), Math.max(0, totalProjects - MATRIX_PROJECTS_PER_PAGE));
  const projEnd = Math.min(totalProjects, projStart + MATRIX_PROJECTS_PER_PAGE);
  const shownProjects = projects.slice(projStart, projEnd);

  const cellIcon = (ai, pi) => TASK_STATUS_ICONS[cells.get(`${ai}|${pi}`)] || TASK_STATUS_ICONS.missing;
  const accountLabel = (acc) => (acc.number == null ? '—' : String(acc.number).padStart(2, '0'));

  const headerLines = [
      `${RUN_STATUS_ICONS[run.status] || ''} Запуск ${run.name || run.id}`.trim(),
      `Аккаунтов: ${accounts.length} · ✅ ${data.counts.success} · ⏳ ${data.counts.pending + data.counts.queued} · ❌ ${data.counts.failed} · 🔄 ${data.counts.running}`,
      '✅ Успешно · ⏳ Ожидает · ❌ Ошибка · 🔄 Выполняется · ⚫ Не выбрано',
    ];
  // Имена проектов видны под номерами колонок: без них кнопки нечитаемы.
  const legend = `Проекты: ${shownProjects.map((p, i) => `${projStart + i + 1}. ${truncateWidth(p, MATRIX_PROJECT_WIDTH)}`).join(' · ')}`;

  const accStart = Math.min(Math.max(0, acctOffset), Math.max(0, accounts.length - MATRIX_ACCOUNTS_PER_PAGE));
  const accEnd = Math.min(accounts.length, accStart + MATRIX_ACCOUNTS_PER_PAGE);

  const rows = [];
  for (let ai = accStart; ai < accEnd; ai += 1) {
    const row = [{ text: accountLabel(accounts[ai]), callback_data: `mxacc:${run.id}:${ai}` }];
    for (let pi = projStart; pi < projEnd; pi += 1) {
      row.push({ text: cellIcon(ai, pi), callback_data: `mxcell:${run.id}:${pi}:${ai}` });
    }
    rows.push(row);
  }

  const range = `Проекты ${projStart + 1}-${projEnd}/${totalProjects} · Акк. ${accStart + 1}-${accEnd}/${accounts.length}`;
  const hint = 'Нажмите на ячейку, чтобы увидеть аккаунт, проект и статус. Для остальных аккаунтов и проектов используйте переключатели страниц.';
  let text = [...headerLines, '', legend, '', hint, '', range].join('\n');
  if (text.length > TG_MESSAGE_LIMIT) {
    text = truncate(text, TG_MESSAGE_LIMIT);
  }

  // Следующая страница — тоже полная: не прыгаем на «хвост» из 1-2 колонок.
  const nextProjStart = Math.min(projEnd, Math.max(0, totalProjects - MATRIX_PROJECTS_PER_PAGE));
  const nextAccStart = Math.min(accEnd, Math.max(0, accounts.length - MATRIX_ACCOUNTS_PER_PAGE));

  const navKeyboard = [
    [
      { text: '⬆ Аккаунты', callback_data: `mx:${run.id}:${projStart}:${Math.max(0, accStart - MATRIX_ACCOUNTS_PER_PAGE)}` },
      { text: 'Аккаунты ⬇', callback_data: `mx:${run.id}:${projStart}:${nextAccStart}` },
      { text: `Акк. ${accStart + 1}-${accEnd}/${accounts.length}`, callback_data: 'noop' },
    ],
    [
      { text: '◀ Проекты', callback_data: `mx:${run.id}:${Math.max(0, projStart - MATRIX_PROJECTS_PER_PAGE)}:${accStart}` },
      { text: 'Проекты ▶', callback_data: `mx:${run.id}:${nextProjStart}:${accStart}` },
      { text: `Проекты ${projStart + 1}-${projEnd}/${totalProjects}`, callback_data: 'noop' },
    ],
    [
      { text: '↻ Повторить ошибки', callback_data: `retry:${run.id}` },
      { text: '↻ Перезапустить всё', callback_data: `dup:${run.id}` },
    ],
    [{ text: '← Назад', callback_data: 'menuback' }],
  ].filter((row) => row.length > 0);

  return {
    text,
    keyboard: [...rows, ...navKeyboard],
    projStart,
    projEnd,
    accStart,
    accEnd,
    totalProjects,
    totalAccounts: accounts.length,
    perPage: MATRIX_ACCOUNTS_PER_PAGE,
  };
}

// Детали клетки: аккаунт, проект, статус (+ошибка/время, если есть).
function buildCellMessage(runId, projIndex, acctIndex) {
  const data = buildRunMatrix(runId);
  if (!data) return '⚠️ Прогон не найден';
  const account = data.accounts[acctIndex];
  const project = data.projects[projIndex];
  if (!account || !project) return '⚠️ Пара не найдена — откройте детали заново';
  const task = data.tasks.get(`${acctIndex}|${projIndex}`);
  const status = task ? task.status : 'missing';
  const lines = [
    `🔎 Аккаунт: ${account.number == null ? '—' : account.number} (${account.name})`,
    `Проект: ${project}`,
    `Статус: ${TASK_STATUS_ICONS[status] || ''} ${status === 'missing' ? 'не выбрано' : status}`,
  ];
  if (task) {
    if (task.error_message) lines.push(`Ошибка: ${truncate(task.error_message, ERROR_MESSAGE_LIMIT)}`);
    if (task.attempts != null) lines.push(`Попытки: ${task.attempts}`);
    if (task.started_at) lines.push(`Начало: ${formatLocal(task.started_at)}`);
    if (task.completed_at) lines.push(`Конец: ${formatLocal(task.completed_at)}`);
  }
  return lines.join('\n');
}

// Сообщение /runs: статистика, последние прогоны и активные расписания
// с кнопками управления. Возвращает { text, keyboard }.
function buildStatusMessage() {
  const { total: runsTotal, items: runItems } = createRunQueries(db).getAll(1, 1000);
  const running = runItems.filter((r) => r.status === 'running').length;
  const schedules = createScheduleQueries(db).getAll();
  const activeSchedules = schedules.filter((s) => s.is_active);
  const missed = createScheduledRunQueries(db).getMissed().length;
  // template-прогоны служебные — в список не попадают.
  const runs = runItems.slice(0, RUN_LIST_LIMIT).filter((r) => r.status !== 'template');

  let countsByRun = {};
  try {
    countsByRun = createRunTaskQueries(db).countStatusesByRunIds(runs.map((r) => r.id));
  } catch (_e) { /* БД без таблиц run_tasks — счётчики берём из runs */ }

  // Строки прогонов не дублируем в тексте: они же являются кнопками ниже.
  let text = [
    '📊 Статус MultiManager',
    `Прогонов: ${runsTotal} (выполняется: ${running})`,
    `Расписаний: ${schedules.length} (активных: ${activeSchedules.length})`,
    `Пропущенных слотов: ${missed}`,
    '',
    `🏃 Прогоны: ${runs.length}. Нажмите на строку, чтобы открыть действия:`,
    '',
    '⏰ Активные расписания',
    ...activeSchedules.map(buildScheduleLine),
  ].join('\n');
  if (text.length > TG_MESSAGE_LIMIT) {
    text = truncate(text, TG_MESSAGE_LIMIT);
  }

  const keyboard = [
    ...runs.map((r) => [buildRunMenuButton(r, countsByRun[r.id])]),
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

// Детали прогона: матрица аккаунты × проекты (первая страница).
function buildRunDetailMessage(runId) {
  const data = buildRunMatrix(runId);
  if (!data) return { text: '⚠️ Прогон не найден', keyboard: [] };
  const page = renderMatrixPage(data, 0, 0);
  return { text: page.text, keyboard: page.keyboard };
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

// Правка исходного сообщения /runs: пересобирает текст и клавиатуру из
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
function buildConfirmKeyboard(callbackData, baseKeyboard) {
  const keyboard = baseKeyboard || buildStatusMessage().keyboard;
  const confirmRow = [
    { text: '✅ Подтвердить', callback_data: `c${callbackData}` },
    { text: '❌ Отмена', callback_data: 'cancelconfirm' },
  ];
  const next = keyboard.map((row) => (
    row.some((b) => b.callback_data === callbackData) ? confirmRow : row
  ));
  return next.some((row) => row === confirmRow) ? next : null;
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

// П.14: git pull --ff-only в каталоге stAuto0_path (дефолт как в launcher).
// Только --ff-only — рабочий код не ломаем (конфликт = отказ без изменений);
// git берётся из PATH, таймаут 120 с. В stdout+stderr может быть remote с
// токеном — редактируется через redactSecrets при отправке.
function runGitPull() {
  return new Promise((resolve) => {
    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const cwd = createSystemConfigQueries(db).get('stAuto0_path') || path.join(os.homedir(), 'AI', 'stAuto0');
    if (!fs.existsSync(cwd)) {
      resolve({ ok: false, text: `⚠️ Каталог не найден: ${cwd}` });
      return;
    }
    require('child_process').execFile(
      'git', ['pull', '--ff-only'],
      { cwd, timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = `${stdout || ''}${stderr || ''}`.trim();
        if (err) {
          if (err.killed || err.code === 'ETIMEDOUT') {
            resolve({ ok: false, text: '⚠️ git pull: таймаут (120 с)' });
          } else {
            resolve({ ok: false, text: `⚠️ git pull не удался:\n${truncate(out || err.message, 800)}` });
          }
          return;
        }
        if (/Already up to date/i.test(out)) {
          resolve({ ok: true, text: '✅ Уже актуально' });
          return;
        }
        resolve({ ok: true, text: `✅ Обновлено:\n${truncate(out || 'ok', 800)}` });
      }
    );
  });
}

async function handleMessage(message, cfg) {
  const chatId = String(message.chat?.id ?? '');
  if (!isAllowedChat(chatId, cfg)) {
    logger.warn('telegram: сообщение из чата вне allowlist проигнорировано');
    return;
  }
  const text = (message.text || '').trim();
  if (text === '/runs' || text.startsWith('/runs')) {
    const status = buildStatusMessage();
    await sendMessage(cfg, chatId, status.text, {
      reply_markup: { inline_keyboard: status.keyboard },
    });
  } else if (text === '/start' || text.startsWith('/start')) {
    await sendMessage(cfg, chatId, 'MultiManager: бот мониторинга автоматизации. Команда: /runs');
  } else if (text === '/profiles' || text.startsWith('/profiles')) {
    await sendMessage(cfg, chatId, buildProfilesText());
  } else if (text === '/help' || text.startsWith('/help')) {
    await sendMessage(cfg, chatId, HELP_TEXT);
  } else if (text === '/update' || text.startsWith('/update')) {
    // П.14: подтверждение по паттерну trig → ctrig; выполнение — по cupd.
    const sent = await sendMessage(cfg, chatId, '☝️ Подтвердите обновление (git pull)', {
      reply_markup: { inline_keyboard: [[
        { text: '✅ Подтвердить', callback_data: 'cupd' },
        { text: '❌ Отмена', callback_data: 'cancelconfirm' },
      ]] },
    });
    if (sent?.message_id) pendingConfirms.set(chatId, { messageId: sent.message_id });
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
  const actionMatch = /^(trig|startrun|dup|retry|stoprun|rundetail|runfailed|runmenu):([^:\s]+)$/.exec(data);
  const confirmMatch = /^(ctrig|cstartrun):([^:\s]+)$/.exec(data);
  const matrixMatch = /^mx:([^:\s]+):(\d+):(\d+)$/.exec(data);
  const cellMatch = /^mxcell:([^:\s]+):(\d+):(\d+)$/.exec(data);
  const accMatch = /^mxacc:([^:\s]+):(\d+)$/.exec(data);
  if (!missedMatch && !actionMatch && !confirmMatch && !matrixMatch && !cellMatch && !accMatch && data !== 'cancelconfirm' && data !== 'menuback' && data !== 'noop' && data !== 'cupd') return;
  const action = missedMatch ? missedMatch[1]
    : actionMatch ? actionMatch[1]
    : confirmMatch ? confirmMatch[1]
    : matrixMatch ? 'mx'
    : cellMatch ? 'mxcell'
    : accMatch ? 'mxacc'
    : data;
  const targetId = missedMatch ? missedMatch[2]
    : actionMatch ? actionMatch[2]
    : confirmMatch ? confirmMatch[2]
    : matrixMatch || cellMatch ? (matrixMatch || cellMatch)[1]
    : accMatch ? accMatch[1]
    : null;
  const matrixProjOffset = matrixMatch ? Number(matrixMatch[2]) : null;
  const matrixAcctOffset = matrixMatch ? Number(matrixMatch[3]) : null;
  const cellProjIndex = cellMatch ? Number(cellMatch[2]) : null;
  const cellAcctIndex = cellMatch ? Number(cellMatch[3]) : (accMatch ? Number(accMatch[2]) : null);
  const scheduledRunId = missedMatch ? missedMatch[3] : null;

  // editOriginal — правка исходного сообщения /runs после действия;
  // followUpText — ответ новым сообщением (меню / детали / упавшие клетки);
  // editKeyboard — правка только клавиатуры (подтверждение / его отмена).
  let resultText = '';
  let editOriginal = false;
  let followUpText = null;
  let editKeyboard = null;
  let followUpExtra = null;
  let editMatrixMessage = null;
  let refreshMenu = null;
  let refreshMatrix = null;
  let openMatrixRunId = null;
  const messageId = cq.message?.message_id;
  const original = cq.message?.text || '';
  // Сообщение меню прогона (открыто кнопкой ⚙️ в списке) — действия правят его,
  // а не /runs. Так длинные подписи не обрезаются и список не мигает.
  const menuSlot = runMenus.get(chatId);
  const fromMenu = !!(menuSlot && menuSlot.messageId === messageId);
  const fromMatrix = !!(matrixPages.get(chatId)?.messageId === messageId);
  const menuKeyboard = (() => {
    const run = createRunQueries(db).getById(menuSlot?.runId);
    return run ? buildRunMenuRows(run) : [];
  })();

  try {
    if (action === 'exec') {
      const result = schedulesApi.executeMissedRun(db, targetId, scheduledRunId);
      resultText = result.ok ? '▶️ Запуск создан' : `⚠️ Не выполнено: ${truncate(result.error, 150)}`;
    } else if (action === 'dismiss') {
      const result = schedulesApi.dismissMissedRun(db, targetId, scheduledRunId);
      resultText = result.ok ? '🚫 Слот отклонён' : `⚠️ Не отклонено: ${truncate(result.error, 150)}`;
    } else if (action === 'runmenu') {
      const run = createRunQueries(db).getById(targetId);
      if (!run) {
        resultText = '⚠️ Прогон не найден';
      } else {
        resultText = '⚙️ Действия по прогону';
        followUpText = buildRunMenuText(run);
        followUpExtra = { reply_markup: { inline_keyboard: buildRunMenuRows(run) } };
      }
    } else if (action === 'menuback') {
      resultText = '↩️ К списку запусков';
      if (menuSlot) runMenus.delete(chatId);
      editOriginal = true;
    } else if (action === 'mx') {
          // Листаем матрицу: правим то же сообщение, новое не плодим.
          const slot = matrixPages.get(chatId);
          if (!slot || slot.runId !== targetId) {
            resultText = '⚠️ Устарело — откройте детали заново';
          } else {
            const data2 = buildRunMatrix(targetId);
            if (!data2) {
              resultText = '⚠️ Прогон не найден';
            } else {
              const page = renderMatrixPage(data2, matrixProjOffset, matrixAcctOffset);
              const prevProj = slot.projOffset ?? 0;
              const prevAcc = slot.acctOffset ?? 0;
              // Кнопка нажата на краю списка: страница не сдвинулась — правку не
                        // делаем (TG отклонил бы «message is not modified»), отвечаем текстом.
                        if (page.projStart === prevProj && page.accStart === prevAcc) {
                          let direction;
                          if (matrixAcctOffset !== prevAcc) direction = matrixAcctOffset < prevAcc ? 'up' : 'down';
                          else if (matrixProjOffset !== prevProj) direction = matrixProjOffset < prevProj ? 'left' : 'right';
                          else direction = (prevAcc === 0 && prevProj === 0) ? 'up' : 'right';
                          resultText = direction === 'up' || direction === 'left' ? 'Уже в начале' : 'Уже в конце';
                        } else {
                matrixPages.set(chatId, { messageId: slot.messageId, runId: targetId, projOffset: page.projStart, acctOffset: page.accStart });
                resultText = '🔎 Детали прогона';
                editMatrixMessage = { messageId: slot.messageId, text: page.text, keyboard: page.keyboard };
              }
            }
          }
        } else if (action === 'noop') {
      // Диапазон страницы — некликабельная подпись, отвечаем пустым уведомлением.
      resultText = '';
    } else if (action === 'mxcell' || action === 'mxacc') {
      // Тап по клетке/номеру аккаунта: показываем аккаунт, проект и статус.
      const data2 = buildRunMatrix(targetId);
      if (!data2) {
        resultText = '⚠️ Прогон не найден';
      } else {
        let text2;
        if (action === 'mxacc') {
          const acc = data2.accounts[cellAcctIndex];
          text2 = acc ? `👤 Аккаунт: ${acc.number == null ? '—' : acc.number} (${acc.name})` : '⚠️ Аккаунт не найден';
        } else {
          text2 = buildCellMessage(targetId, cellProjIndex, cellAcctIndex);
        }
        resultText = '🔎 Детали клетки';
        followUpText = text2;
      }
    } else if (action === 'trig' || action === 'startrun') {
      // Первый тап не выполняет действие: показываем двухшаговое
      // подтверждение. Выполнение — по ctrig:/cstartrun:.
      const keyboard = buildConfirmKeyboard(`${action}:${targetId}`, fromMenu ? menuKeyboard : null);
      if (!keyboard) {
        resultText = '⚠️ Устарело — отправьте /runs заново';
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
      if (fromMatrix) refreshMatrix = menuSlot?.runId || targetId;
      else if (fromMenu) refreshMenu = menuSlot.runId;
      else editOriginal = true;
    } else if (action === 'cstartrun') {
      const { launchRun } = require('../executor/launcher');
      await launchRun(targetId, { db });
      if (pendingConfirms.get(chatId)?.messageId === messageId) {
        pendingConfirms.delete(chatId);
      }
      resultText = '▶️ Прогон запущен';
      if (fromMatrix) refreshMatrix = targetId;
      else if (fromMenu) refreshMenu = targetId;
      else editOriginal = true;
    } else if (action === 'cancelconfirm') {
      const pending = pendingConfirms.get(chatId);
      if (pending && pending.messageId === messageId) {
        // Отмена сообщения-подтверждения (dup/retry, /update): снимаем кнопки,
        // текст и статус/меню не трогаем.
        pendingConfirms.delete(chatId);
        resultText = '🚫 Отменено';
        editKeyboard = [];
      } else {
        resultText = '🚫 Отменено';
        // Пересборка исходного сообщения той же функцией, что пост-экшен
        // обновление; при неизменившемся тексте правим только клавиатуру.
        if (fromMenu) {
          editKeyboard = buildRunMenuRows(createRunQueries(db).getById(menuSlot.runId) || null).filter(Boolean);
        } else {
          const status = buildStatusMessage();
          if (status.text === original) {
            editKeyboard = status.keyboard;
          } else {
            editOriginal = true;
          }
        }
      }
    } else if (action === 'cupd') {
      // П.14: подтверждение /update — выполняем git pull --ff-only в
      // stAuto0_path. Кнопки снимаются сразу, полный вывод уходит новым
      // сообщением (redactSecrets маскирует креды remote).
      const pending = pendingConfirms.get(chatId);
      if (pending && pending.messageId === messageId) pendingConfirms.delete(chatId);
      editKeyboard = [];
      const outcome = await runGitPull();
      followUpText = outcome.text;
      resultText = outcome.ok ? '✅ Обновление выполнено' : '⚠️ Обновление не удалось';
    } else if (action === 'dup' || action === 'retry') {
      const mode = action === 'dup' ? 'duplicate' : 'retry';
      const result = require('../api/runs').cloneRun(targetId, mode, { db });
      if (result.ok) {
        resultText = `▶️ Создан прогон: ${truncate(result.run.name, 100)}`;
        // П.9 (вариант B): сразу — подтверждение запуска нового прогона.
        // Вместо меню → «Запустить» → «Подтвердить» (4 тапа) — один тап
        // «✅ Подтвердить» (`cstartrun`). Клавиатура собирается тем же
        // механизмом двухшагового подтверждения, что trig/startrun.
        const confirmKeyboard = buildConfirmKeyboard(`startrun:${result.run.id}`, [
          [{ text: '▶️ Запустить прогон', callback_data: `startrun:${result.run.id}` }],
        ]);
        followUpText = '☝️ Запустить новый прогон?';
        followUpExtra = { reply_markup: { inline_keyboard: confirmKeyboard } };
      } else if (result.status === 404) {
        resultText = '⚠️ Прогон не найден';
      } else if (result.status === 400) {
        resultText = mode === 'retry' ? '⚠️ Нечего повторять' : '⚠️ Нечего дублировать';
      } else {
        resultText = '⚠️ Не удалось создать прогон';
      }
      if (fromMatrix) refreshMatrix = targetId;
      else if (fromMenu) refreshMenu = targetId;
      else editOriginal = true;
    } else if (action === 'stoprun') {
      const result = require('../api/runs').cancelRun(targetId, { db });
      if (result.ok) {
        resultText = '⏹ Прогон остановлен';
      } else if (result.status === 404) {
        resultText = '⚠️ Прогон не найден';
      } else {
        resultText = '⚠️ Не удалось остановить прогон';
      }
      if (fromMatrix) refreshMatrix = targetId;
      else if (fromMenu) refreshMenu = targetId;
      else editOriginal = true;
    } else if (action === 'rundetail') {
      resultText = '⬇️ Детали прогона';
      const detail = buildRunDetailMessage(targetId);
      followUpText = detail.text;
      followUpExtra = { reply_markup: { inline_keyboard: detail.keyboard } };
      openMatrixRunId = targetId;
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
    const sent = await sendMessage(cfg, chatId, followUpText, followUpExtra);
    // followUp с подтверждением запуска (dup/retry) — запоминаем сообщение,
    // чтобы «❌ Отмена» сняла именно его кнопки.
    if (sent?.message_id && (action === 'dup' || action === 'retry')) {
      pendingConfirms.set(chatId, { messageId: sent.message_id });
    }
    if (openMatrixRunId && sent?.message_id) {
      matrixPages.set(chatId, { messageId: sent.message_id, runId: openMatrixRunId });
    }
    if (action === 'runmenu' && sent?.message_id && targetId) {
      runMenus.set(chatId, { messageId: sent.message_id, runId: targetId });
    }
  }

  if (!messageId) return;
  if (editMatrixMessage) {
    try {
      await callApi(cfg.token, 'editMessageText', {
        chat_id: chatId,
        message_id: editMatrixMessage.messageId,
        text: redactSecrets(editMatrixMessage.text),
        reply_markup: { inline_keyboard: editMatrixMessage.keyboard },
      });
    } catch (err) {
      logger.warn({ err: err.message }, 'telegram: editMessageText (матрица) не удался');
    }
  } else if (editKeyboard) {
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
  } else if (refreshMatrix) {
    // Действие (повтор/перезапуск) нажато из матрицы — перерисовываем её же.
    const slot = matrixPages.get(chatId);
    if (slot && slot.runId === refreshMatrix) {
      const data2 = buildRunMatrix(refreshMatrix);
      if (data2) {
        const page = renderMatrixPage(data2, slot.projOffset || 0, slot.acctOffset || 0);
        try {
          await callApi(cfg.token, 'editMessageText', {
            chat_id: chatId,
            message_id: slot.messageId,
            text: redactSecrets(page.text),
            reply_markup: { inline_keyboard: page.keyboard },
          });
        } catch (err) {
          logger.warn({ err: err.message }, 'telegram: editMessageText (матрица) не удался');
        }
      }
    }
  } else if (refreshMenu) {
    await editRunMenu(cfg, chatId, messageId, refreshMenu);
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

// Правка сообщения меню прогона: пересобирает текст и ряды кнопок из текущего
// состояния БД. Идентичный текст не правим — TG отклоняет «message is not modified».
async function editRunMenu(cfg, chatId, messageId, runId) {
const run = createRunQueries(db).getById(runId);
if (!run) return;
const text = buildRunMenuText(run);
const keyboard = buildRunMenuRows(run);
try {
  await callApi(cfg.token, 'editMessageText', {
    chat_id: chatId,
    message_id: messageId,
    text: redactSecrets(text),
    reply_markup: { inline_keyboard: keyboard },
  });
} catch (err) {
  logger.warn({ err: err.message }, 'telegram: editMessageText (меню) не удался');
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
  syncCommands(); // без await — меню команд синхронизируется в фоне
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
    runMenus.clear();
    matrixPages.clear();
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
  // Чистая геометрия матрицы — тестируется без Telegram.
    displayWidth,
    padEndWidth,
    truncateWidth,
    renderMatrixPage,
  };
