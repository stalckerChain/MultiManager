# TASK — ТЗ-4. ТГ-клиент мониторинга автоматизации (модуль MM Core)

## 1. Цель
Модуль Core шлёт в Telegram события автоматизации и зеркалит десктопное окно пропущенных слотов: `missed`-уведомление с кнопками «Выполнить / Отклонить». Кейс: света не было → сервер поднялся, время шедулера прошло → в ТГ то же уведомление, что в десктопе.

В очереди это последняя несделанная задача (ТЗ-2, 3, 5, 6, 7 выполнены; версия 1.7.3 выпущена). В этой задаче делаем только ТЗ-4.

## 2. Исходное состояние (подтверждено кодом)
- ТГ-кода нет вообще (поиск `telegram|bot` пуст); в зависимостях его тоже нет (`package.json`: express, ws, better-sqlite3, zod...). Новую npm-зависимость НЕ тянем — Bot API дёргать raw HTTPS через глобальный `fetch` (Node ≥ 20).
- События уже рассылаются внутри процесса через `broadcast(data)` (`src/core/websocket.js:40-47`) — это чистый fan-out на WS-клиенты, подписаться изнутри нельзя. Типы: `run_task_update`, `scheduled_run_update`, `schedule_update`.
- `missed`-слоты рождаются в `src/scheduler/index.js:78-144` (`markScheduledAsMissedIfOverdue`, `updatePlannedAsMissed` → `broadcastScheduledRun`), список — `GET /api/schedules/missed`; ручные действия — `POST /:sid/runs/:rid/execute|dismiss` (`src/api/schedules.js:267-324`).
- Старты: `scheduler.start()` в `src/index.js:66-73` (строго после БД/бэкапа, ошибки глушатся в лог). ТГ-модуль стартовать там же, тем же паттерном: любая ошибка — лог, Core работает дальше.
- Настройки автоматизации: `GET/PUT /api/settings/automation` (`src/api/settings.js:37-147`) + GUI Automation — туда же лягут поля ТГ.

## 3. Архитектура модуля
- Новый `src/notify/telegram.js`: `start(db?)`, `stop()`, `notify(event)`, `isEnabled()`. Без токена модуль молча выключен (ни одного сетевого вызова, ошибок в Core нет).
- Подписка на события: добавить в `websocket.js` реестр подписчиков `onBroadcast(fn)`/`offBroadcast` (только in-process, WS-клиентам ничего нового не шлётся). `notify` фильтрует типы (п.4), остальное игнорирует. Прямые вызовы `notify` из мест, где broadcast нет (если такие найдутся при реализации — зафиксировать в PR).
- Transport: long polling `getUpdates` (`offset`, `timeout=30`), цикл с backoff при сетевых ошибках (1с → max 60с), `stop()` прерывает цикл флагом. Никаких webhook (десктоп за NAT, входящие извне невозможны).
- Кнопки missed: inline-клавиатура `Выполнить / Отклонить` с `callback_data = "exec:<schedule_id>:<run_id>"` / `"dismiss:..."`; `callback_query` → те же операции, что эндпоинты `execute|dismiss` (вынести общую логику из `schedules.js` в переиспользуемые функции query+launcher слоя, НЕ ходить в собственный HTTP). После действия — `answerCallbackQuery` + правка сообщения (убрать кнопки, показать итог).
- Доступ: allowlist `chat_id` из конфига; чужой chat и чужие callback — игнор + лог warn без содержимого. Команды минимум: `/status` (счётчики runs/schedules/missed), остальные по желанию — не раздувать.

## 4. Какие события пушить (согласовано: всё + шедулер)
1. `missed`-слот создан/найден при старте → текст (название расписания, `planned_start_at` в локальном времени GUI-форматом) + кнопки. Идемпотентность по `scheduled_run.id + status`: один слот — одно сообщение (хранить `Map<runId, messageId>` в памяти; после рестарта Core повтор допустим, дубль в сутки — нет).
2. `run finished` (`completed/partial/cancelled` + цифры success/failed/total, имя run).
3. `task failed` (проект, профиль, `error_message` — обрезанное до ~500 символов).
4. `scheduler failed` (битый шаблон, ошибка `launchRun`, исчерпание ретраев → `failed`).
- Без секретов: токены, пароли, сид-фразы, proxy credentials в тексте/логам запрещены (проверить каждый шаблон сообщения; покрыть `logging-redaction`-стилем тестом).

## 5. Конфиг (`system_config` + Settings)
- `telegram_enabled` (`0/1`, дефолт `0`), `telegram_bot_token` (строка, пусто = выключено), `telegram_chat_ids` (JSON-массив чисел/строк, пусто = никому не шлём).
- Сид дефолтов по образцу `ensureProxyCheckParallelDefault`; чтение через `readIntConfig`-стиль хелперы (для token/chat_ids — свои геттеры, в `readIntConfig` не пихать).
- `GET/PUT /api/settings/automation`: отдать/принять три поля; токен в GET **не возвращать** (только `has_token: true/false`), PUT валидирует формат (`^\d+:[\w-]+$`, иначе 400), `chat_ids` — массив. GUI Automation: тоггл + поле токена (password) + поле чатов + hint про `/status` и allowlist. i18n `ru/en/zh`.
- Токен в логах/ответах/бэкап-отчётах не светить (маскировать `1234...abcd`).

## 6. Тесты (обязательно)
- unit с моком `fetch` (или `nock`, уже в devDeps): формирование текстов (все 4 типа), обрезка `error_message`, отсутствие секретов в payload, allowlist (чужой chat игнор), идемпотентность missed (один слот — одно сообщение), кнопки → вызов execute/dismiss-логики, backoff при сетевых ошибках, без токена — ноль вызовов `fetch`.
- integration: `missed → execute через callback` меняет статус слота и создаёт run (мокать `launchRun`); слоты `scheduled_runs` корректны.
- Существующие тесты scheduler/schedules/settings — зелёные без правок.

## 7. Документация
- `docs/API.md` (+ `en/zh`): новые поля settings, команды бота, формат кнопок, allowlist, пометка «без токена модуль выключен».
- Новый короткий `docs/TELEGRAM.md` (ru; en/zh — по желанию): как создать бота, куда вставить токен/chat_id, что приходит, команды.
- `CHANGELOG.md`: одна строка в `Unreleased` (релизной секции не создавать).

## 8. Критерии приёмки
- [x] Без токена — ноль сетевых вызовов, Core стартует и работает как раньше.
- [x] `missed`-слот → одно сообщение с кнопками; «Выполнить» создаёт run и чистит кнопки; «Отклонить» отклоняет; чужой chat игнорируется.
- [x] `run finished / task failed / scheduler failed` приходят с цифрами и без секретов.
- [x] Понижение/повышение лимитов и рестарт Core не ломают модуль (дубль максимум один на рестарт).
- [x] Версия 1.8.0 во всех местах (манифесты, lock-корни, `TS.md`); `git diff --check` чист; unit+integration зелёные.

## 9. Риски и запреты
- Не добавлять npm-зависимости (только глобальный `fetch`); не открывать входящие порты/webhook.
- Не слать секреты и полные тексты ошибок без обрезки; токен не логировать и не отдавать в GET.
- Не менять поведение шедулера, `execute/dismiss`, broadcast для WS-GUI; подписчик ТГ — только читатель событий.
- Long polling цикл обязан завершаться по `stop()` (иначе зависший хендл удержит процесс при выходе — пример остановки: `scheduler.stop()` в `index.js:83-88`).
