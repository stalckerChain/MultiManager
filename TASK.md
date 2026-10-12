# TASK — ТЗ-5. Ручной запуск шедулера из списка расписаний

## 1. Цель
Добавить в список расписаний кнопку «Старт» на каждом schedule: в неурочное время (например расписание на 06:00, сейчас 19:20) пользователь нажимает и получает запущенный раннер с задачами из шаблона этого шедулера. Плановые слоты (`scheduled`/`missed`) при этом не трогаются.

Очередь остальных согласованных ТЗ — в начале `ToDo.md` (ТЗ-3, ТЗ-4, ТЗ-6; ТЗ-2 выполнено). В этой задаче делаем только ТЗ-5.

## 2. Исходное состояние (подтверждено кодом)
- Ручное выполнение есть только для `missed`-слотов: `POST /api/schedules/:schedule_id/runs/:scheduled_run_id/execute|dismiss` (`src/api/schedules.js:267-324`). Запустить сам schedule досрочно нельзя.
- Исполнение `missed`: `executeMissedToProcessing` → `createRunFromTemplateAtomically(scheduled_run_id, template_run_id)` → `launchRun(runId)` → `ensureFutureSlots` (`schedules.js:284-300`). Авто-поллинг шедулера — `src/scheduler/index.js:243-260`.
- Важно: `createRunFromTemplateAtomically` (`src/db/queries.js:1087-1116`) жёстко связан со строкой `scheduled_runs` в статусе `processing` (читает её, в конце пишет `executed` + `actual_run_id`). Для ручного старта такой строки нет — нужен новый метод без `scheduled_runs` (см. п.4).
- GUI списка: `gui/src/renderer/views/AutomationScheduler.vue:1-91` — таблица (`name/time/days/tasks/next/active/actions`), в `actions` сейчас только edit/delete. Стор `gui/src/renderer/stores/automation.js` (`fetchSchedules`, `updateSchedule`).

## 3. Граница задачи
Входит: новый эндпоинт ручного старта, метод создания run из шаблона без `scheduled_runs`, кнопка в строке списка + тост со ссылкой на run, тесты, доки.
Не входит: изменение авто-поллинга, `missed`-логики, `execute/dismiss`, ТЗ-3/ТЗ-4/ТЗ-6.

## 4. Бэкенд
1. Новый query-метод (напр. `createRunQueries.createRunFromTemplate(templateRunId)` в `src/db/queries.js`, рядом с `insertRunWithLimitStmt`):
   - в одной транзакции: прочитать задачи шаблона, оставить только валидные пары (проект активен + профиль существует — та же фильтрация, что в `createRunFromTemplateAtomically:1091-1099`);
   - пустой набор → `throw new Error('template has no valid tasks')` (ту же строку, чтобы переиспользовать обработку 409);
   - создать `runs` (имя как в `1107`: `"${templateName} #YYYY-MM-DD"`, `parallel_limit` из шаблона, `total_tasks = validPairs.length`) + `run_tasks` в `pending` (те же `insertRunWithLimitStmt`/`insertRunTaskPendingStmt`);
   - вернуть `{ runId }`. Никаких записей/чтений `scheduled_runs`, никакого `ensureFutureSlots`.
2. Новый роут `POST /api/schedules/:id/trigger-now` в `src/api/schedules.js` (до `/:schedule_id/runs/...`, чтобы не было конфликтов матчинга):
   - schedule нет → `404 {error:'Schedule not found'}`;
   - `is_active = 0` → `409 {error, code:'SCHEDULE_INACTIVE'}` (ручной старт неактивного запрещён — иначе рассинхрон с авто-логикой, которая не исполняет неактивные, `scheduler/index.js:200-203`);
   - `template_run_id` ведёт в несуществующий run → `404`;
   - `template has no valid tasks` → `409 {code:'INVALID_TEMPLATE'}`;
   - успех: `launchRun(runId, {db})` **после коммита** fire-and-forget с `.catch` в лог (как `schedules.js:289`), ответ `201 {run_id, schedule_id}`;
   - `broadcast` нового run не требуется (runs уже рассылаются executor/websocket существующим путём — проверить и не дублировать).
3. Проверки, которых НЕ делаем: запрет при висящем `processing` не нужен (ручной run независим от слотов); повторный старт разрешён всегда (каждый раз новый `run`).

## 5. Фронтенд
- `AutomationScheduler.vue`: в колонке `actions` кнопка Старт (play-иконка, `size="small"`, `loading` на время запроса) на каждой строке; по успеху — `message.success` с именем/ID run и переход/ссылка на страницу ранов (какой роут показывает runs — уточнить по роутеру GUI, использовать существующий); по `409/404` — `message.error` с текстом сервера.
- Стор `automation.js`: метод `triggerSchedule(id)` → `client.post('/api/schedules/${id}/trigger-now')`.
- i18n `ru/en/zh`: ключи `automation.triggerRun`, `triggerSuccess`, `triggerInactive`, `triggerNoTasks` (русский обязателен).

## 6. Контракт API
- `POST /api/schedules/:id/trigger-now` (тело пустое) → `201 {run_id, schedule_id}`;
- `404` — schedule или template run не найден;
- `409 {code:'SCHEDULE_INACTIVE'}` — расписание выключено;
- `409 {code:'INVALID_TEMPLATE'}` — в шаблоне нет валидных задач (все проекты неактивны/профили удалены).
- Авторизация — общий `authMiddleware` (как остальные `/api/schedules`).

## 7. Тесты (обязательно)
- integration `tests/integration/api-schedules.test.js` дополнить: trigger создаёт run с задачами шаблона (сверить `total_tasks` и пары), слоты `scheduled_runs` не меняются (сверить до/после), повторный trigger даёт второй run, неактивный schedule → 409, пустой/битый шаблон → 409, несуществующий id → 404.
- Мок `launchRun` (не запускать реальный executor в тесте), но проверить, что вызван с созданным `runId`.
- Ручная приёмка: schedule на 06:00 → в 19:20 кнопка Старт → run появился и выполняется, next-слот расписания на месте.

## 8. Документация
- `docs/API.md` (+ `en/zh` тем же патчем): раздел `POST /api/schedules/:id/trigger-now`, пример ответа, коды 404/409, пометка «слоты не трогает, внеплановый run».
- `CHANGELOG.md`: одна поведенческая строка.

## 9. Критерии приёмки
- [ ] Кнопка Старт есть на каждой строке списка расписаний; повторный старт работает (новый run каждый раз).
- [ ] Ручной run содержит ровно валидные пары шаблона (неактивные проекты/удалённые профили отфильтрованы); имя/parallel_limit как у шаблонного механизма.
- [ ] Future/missed-слоты и `nextRun` расписания не изменились после ручного старта.
- [ ] Неактивный schedule → 409 с понятным текстом; битый шаблон → 409, а не 500; чужой id → 404.
- [ ] Executor реально запускается (не только запись в БД); ошибка `launchRun` не роняет запрос (ответ уже отдан, ошибка в логе).
- [ ] `git diff --check` чист; unit+integration зелёные; секретов в ответах/логах нет.

## 10. Риски и запреты
- Не переиспользовать `createRunFromTemplateAtomically` с фиктивной строкой `scheduled_runs` — только новый метод без побочных записей.
- Не вызывать `ensureFutureSlots`/пересоздание слотов из ручного старта.
- Не менять поведение `execute missed` и авто-поллинга.

## 11. Бамп версии 1.7.0 → 1.7.1 (в составе этой задачи)
- `package.json` (корень) и `gui/package.json`: `version` → `1.7.1`. Версия GUI читается Electron через `app.getVersion()` (`gui/src/main/index.js:20-23`), отдельного места версии приложения нет.
- `package-lock.json` (корень) и `gui/package-lock.json`: поменять **только** корневые поля `version` (верх объекта и `packages[""]`), версии зависимостей не трогать.
- `TS.md:4`: `**Версия системы:** 1.7.1`, дату ревизии — на день релиза.
- `CHANGELOG.md`: новая секция `## v1.7.1` с датой; перенести в неё из `Unreleased` запись про фоновую проверку прокси (ТЗ-2) и добавить запись про ручной старт шедулера (эта задача, 1–2 строки поведения). Историю старых версий не трогать. Запись про очистку документации остаётся в `Unreleased`.
- Приёмка: `npm start`/сборка показывает 1.7.1; `git diff` по lock-файлам содержит только корневые `version`-строки.
