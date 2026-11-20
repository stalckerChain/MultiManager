# TASK — ТЗ-11. Пути хранения, UX ошибок runs, параллельный запуск, ускорение окон и авто-master

Программа из 6 шагов + финальный бамп версии. Шаги выполняются строго по порядку, каждый шаг: реализация → тесты → документация. Сборка портабл+инсталлер и гейт №3 — после всех шагов. Коммиты только после одобрения пользователя (утренняя проверка). Версия бампается один раз в финале (шаг 7) по явному указанию пользователя: **1.8.3 → 1.9.0**.

## Согласованные решения (гейт №1, зафиксированы пользователем)

1. Смена папки профилей: **просто переключить путь, данные пользователь переносит руками**. Автопереноса нет. Смена запрещена при запущенных профилях. В GUI — предупреждение о ручном переносе.
2. CloakBrowser: настройка — **путь к chrome.exe**; если указанный файл пропал — **понятная ошибка запуска**, без молчаливого отката на автопоиск.
3. Массовый запуск профилей: **новая настройка** в Settings → Automation, 1..10, дефолт 3.
4. Ускорение раскладки/фокусировки окон (Windows): **koffi WinAPI напрямую**, fallback на существующий PowerShell при недоступности koffi.
5. Модалка ошибки по клику на красный квадрат: **в обеих сетках — AutomationRuns и AutomationHistory**.
6. Авто-передача master: преемник — окно справа от закрытого master; если справа нет — самое левое окно следующей строки ниже; если и ниже нет — **самое верхнее-левое из оставшихся** (синхронизация продолжается всегда, пока есть slave). Авто-передача срабатывает и при смерти процесса, и при остановке master через MM.
7. Кнопка Sync: hover открывает dropdown выбора master; **клик по кнопке сразу запускает синхронизацию** с master = самое верхнее-левое окно.
8. Обе настройки путей (папка профилей, CloakBrowser) имеют кнопку **«По умолчанию»** в Settings. Настройки хранятся в `system_config` (БД `%APPDATA%\MultiManager\app.db`) и переживают переустановку приложения (NSIS не трогает AppData).

## Исходное состояние (подтверждено кодом)

- Путь профилей: `src/core/profile-path.js` `getDefaultProfileDir()` = `getDataDir()/profiles/<id>`; `getBrowserDataDir()` уважает индивидуальный `profile_path`. `src/api/internal.js:168` (`/api/internal/profile-storage`) строит путь независимо — оба места должны читать настройку.
- CloakBrowser: `getBrowserPath()` `src/api/browser.js:236` сканирует только `~/.cloakbrowser/chromium-*`.
- Runs: `AutomationRuns.vue:122` — tooltip уже показывает ПОЛНЫЙ `error_message`, клик открывает лог внешней программой. `error_message` приходит в `GET /api/runs/:id` (`run_tasks.*`). Та же сетка в `AutomationHistory.vue`.
- Запуск: `RunExecutor` уже параллелен (globalQueue, `global_parallel_limit` 1..20 дефолт 2, `run.parallel_limit`). Последователен только ручной массовый старт: `Profiles.vue:453 bulkStart()` — `for…await`.
- Раскладка: `src/api/window-arranger.js` — `moveWindow`/`focusWindow`/`getScreenSize`/`getRunningWindows` spawn'ят PowerShell с `Add-Type` на каждое действие; grid/cascade вызывают `moveWindow` последовательно per-window.
- Старт синхронизации: `gui/src/renderer/stores/sync.js:41` — последовательный `slave/add`; `/focus-windows` (`src/api/multi-control.js:1327`) — последовательный `focusWindowByPid` (PowerShell per-window) + паузы 100/150 мс.
- Смерть master: `cleanupProfile()` (`src/api/browser.js:177`) и stop не уведомляют multi-control; синхронизация молча умирает. Wiring событий в `/start` замкнут на `const masterId`.
- Кнопка Sync: `WindowArranger.vue:11` — `a-dropdown`, клик только открывает меню. Ответ `/api/window-arranger/windows` не содержит `profileId` (есть `name` из PID-lookup).
- Расхождение docs: `API.md` описывает `/grid/grouped` и `/cascade/grouped`, которых в коде нет — убрать из docs (шаг 5), код не добавлять.
- koffi уже в зависимостях корня (`^3.0.2`), используется в `src/os-input/hook-worker.js` (user32 через koffi.load). Core работает под Electron ABI (fork из main) — koffi совместим.
- Паттерны репо: `readIntConfig(db,key,fallback,max)`; seed `ensure*Default` вызывается из хвоста `migrateTables` И обеих веток `ensureSchedulerSchema`; GUI-пикеры `selectFolder`/`selectFile` уже есть в preload; `mapLimit` есть в window-arranger.js.

---

## Шаг 1. Настройки путей: папка профилей + CloakBrowser

### Требования
1. Ключи `system_config`: `profiles_dir`, `cloakbrowser_path`. Отсутствие/пустое значение = поведение по умолчанию (сид не нужен, фоллбэк на чтении — паттерн `stAuto0_path`/`cloakbrowser_version`).
2. `src/core/profile-path.js`: новая экспортируемая `getProfilesRootDir()` — читает `profiles_dir` через query-объект (lazy `require('../db')` внутри функции, try/catch → фоллбэк `getDataDir()/profiles`; невалидное значение — не абсолютный путь → фоллбэк). `getDefaultProfileDir()` строится от неё. Индивидуальный `profile_path` профиля продолжает иметь приоритет.
3. `src/api/internal.js` `/profile-storage`: отдаёт `getProfilesRootDir()` (контракт stAuto0 сохраняется).
4. `getBrowserPath()` (`src/api/browser.js`): если `cloakbrowser_path` задан — файл существует → вернуть его; не существует → ошибка запуска с понятным сообщением (путь + совет проверить/сбросить настройку), БЕЗ отката на автопоиск. Не задан — существующий автопоиск. Статус-код ошибки — как у текущей ошибки «браузер не найден» (проверить при реализации).
5. `GET /api/settings/automation` +поля: `profilesDir` (заданный или ''), `profilesDirDefault` (дефолтный корень), `cloakbrowserPath` (заданный или ''), `cloakbrowserPathDetected` (авто-найденный exe или null).
6. `PUT /api/settings/automation` +поля `profiles_dir`, `cloakbrowser_path` (каждое независимо опционально; отсутствие не затирает):
   - `''`/`null` → удаление ключа (сброс на дефолт);
   - `profiles_dir`: trim, абсолютный, без `..`, ≤1024; каталога нет → создать (recursive), ошибка создания → 400; **есть running/starting профили → 409** (смена запрещена);
   - `cloakbrowser_path`: trim, абсолютный, ≤1024, существует и является файлом → иначе 400.
7. GUI `Settings.vue` (карточка Automation): два поля с пикерами (`selectFolder` / `selectFile` с фильтром exe) и кнопками «По умолчанию» (очищают значение и сразу сохраняют). При смене `profiles_dir` — confirm-модалка: данные автоматически не переносятся, перенести вручную, запрещено при запущенных профилях. Placeholder показывает дефолт (`profilesDirDefault` / `cloakbrowserPathDetected`).
8. i18n ru/en/zh для всех новых строк.
9. Тесты: profile-path (фоллбэк без БД, настроенный корень, невалидное значение, приоритет `profile_path`); settings GET/PUT (валидация, сброс, 409 при running, tmp-isolation `MULTIMANAGER_DATA_DIR`); getBrowserPath (задан/пропал/не задан); profile-storage с настройкой.
10. Документация: `API.md` (+en/zh) — settings, profile-storage, ошибка start; `README.md` — пользовательское поведение; `TS.md` — контракт настроек; `CHANGELOG.md` Unreleased.

### Критерии приёмки
- [x] Профиль без `profile_path` запускается из настроенной папки; `/profile-storage` отдаёт её; сброс возвращает дефолт.
- [x] Запуск с настроенным, но отсутствующим chrome.exe падает с понятной ошибкой; автопоиск не используется.
- [x] Смена папки при запущенном профиле → 409; confirm в GUI предупреждает о ручном переносе.
- [x] Кнопки «По умолчанию» работают для обеих настроек; значения переживают перезапуск Core.
- [x] Тесты шага зелёные, полный сьют зелёный.

### Риски/запреты
- Не трогать логику индивидуального `profile_path`, шифрование/хранение секретов, cookie-инжект.
- Не делать автоперенос данных (решение пользователя).
- Чтение конфига в profile-path guarded try/catch — unit-тесты без БД не должны падать.

---

## Шаг 2. Runs/History: краткий tooltip + модалка полной ошибки

### Требования
1. Красный квадрат (`failed`): tooltip = краткое сообщение (первая строка `error_message`, обрезка ~160 символов + «…»).
2. Клик по красному квадрату → модальное окно: заголовок проект × профиль, полный `error_message` (моноширинный, перенос строк, скролл), метаданные задачи (статус, attempts, started_at, completed_at), кнопка «Открыть лог» (существующий `openLog`).
3. Поведение остальных квадратов не меняется (клик → лог).
4. Одинаково в `AutomationRuns.vue` и `AutomationHistory.vue`. Общая логика обрезки — в shared util (plain JS), покрыть unit-тестом.
5. i18n ru/en/zh. Бэкенд не меняется.
6. Документация: `CHANGELOG.md` Unreleased; `README.md` при изменении пользовательского описания.

### Критерии приёмки
- [x] Наведение на красный квадрат в обеих сетках — краткий текст; клик — модалка с полным текстом и контекстом; «Открыть лог» работает.
- [x] Unit-тест обрезки зелёный; полный сьют зелёный.

---

## Шаг 3. Параллельный массовый запуск профилей

### Требования
1. Ключ `system_config` `browser_start_parallel` (1..10, дефолт 3): seed `ensureBrowserStartParallelDefault(db)` во ВСЕХ трёх call sites (хвост `migrateTables` + обе ветки `ensureSchedulerSchema`); чтение через `readIntConfig(db,key,3,10)` с clamp.
2. `GET /api/settings/automation` +`browserStartParallel`; `PUT` +`browser_start_parallel` (1..10, иначе 400; независимо опционально).
3. `Profiles.vue bulkStart()`: ограниченный параллелизм (shared util `mapLimit`, plain JS + unit-тест); лимит берётся из `GET /api/settings/automation` (фоллбэк 3 при ошибке); ошибка одного профиля не прерывает остальные; снимок выбранных id фиксируется на старте.
4. GUI Settings.vue: поле числа 1..10 + payload + загрузка; i18n ru/en/zh.
5. Бэкенд `/api/browser/:id/start` не меняется.
6. Тесты: seed/валидация/clamp ключа; util mapLimit. Документация: API.md (+en/zh), CHANGELOG, README.

### Критерии приёмки
- [x] Массовый старт N профилей идёт параллельно с лимитом из настройки; дефолт 3.
- [x] PUT вне 1..10 → 400; прямая запись в БД >10 clamp'ится к 3.
- [x] Полный сьют зелёный.

---

## Шаг 4. Ускорение раскладки окон (koffi WinAPI)

### Требования
1. Новый модуль `src/core/win-window.js` (Windows-only): lazy-load koffi user32; `isAvailable()`; батч `moveWindows(list)`, `focusWindow(handle)`, `getWorkingArea()`, `enumWindowsByPids(pids)` (форма результата как у PowerShell-пути: handle/pid/title/geom; фильтры видимости/заголовка/минимального размера — как в WIN_GET_WINDOWS_PS). Тестовый шов для подмены загрузчика.
2. `window-arranger.js`: win32-ветки `moveWindow`, `focusWindow`, `getScreenSize`, `getRunningWindows` используют koffi при доступности; при недоступности/ошибке — существующий PowerShell fallback (код не удалять). Grid/cascade/focus маршруты и контракты ответов не меняются.
3. Тесты: fallback при недоступном koffi; батч-вызовы с моком; форма enum-результата. Полный сьют зелёный.
4. Документация: CHANGELOG (ускорение), TS.md (модуль управления окнами). API-контракты не меняются.

### Критерии приёмки
- [x] Grid/Cascade на N окнах выполняются без per-window PowerShell (koffi путь), результат раскладки идентичен прежнему.
- [x] При недоступном koffi поведение прежнее (PowerShell).
- [x] Полный сьют зелёный.

### Риски
- Синхронный FFI может кратковременно блокировать event loop при зависшем окне-цели — приемлемо, зафиксировать в TS.md.
- Callback EnumWindows через koffi.proto — синхронный, в том же потоке (прецедент hook-worker).

---

## Шаг 5. Ускорение старта синхронизации + кнопка Sync

### Требования
1. `stores/sync.js startSync()`: `slave/add` параллельно (`Promise.all`, ошибка одного slave не роняет старт; предупреждение о неполном составе).
2. `/focus-windows` (`multi-control.js`): koffi-путь — один enum на все PID, фокус slave→master с короткими паузами; fallback — ОДИН батч-PowerShell на все PID (порядок и паузы внутри скрипта). Контракт ответа не меняется.
3. `/api/window-arranger/windows`: +поле `profileId` (PID→профиль lookup уже есть; аддитивно, обратно совместимо).
4. `WindowArranger.vue`: dropdown trigger → hover; клик по кнопке Sync → немедленный старт с master = окно с min(y, x) среди сопоставленных running-профилей (предварительно обновить список окон); нет сопоставления → первый running профиль. Выбор через меню не меняется. i18n ru/en/zh.
5. Документация: API.md (+en/zh) — `/windows` +`profileId`, focus-windows; **удалить из API.md (+en/zh) несуществующие `/grid/grouped` и `/cascade/grouped`**; CHANGELOG; MULTI-CONTROL.md при изменении контрактов.
6. Тесты: `parseWindowLine`/lookup с `profileId`; батч-focus с моками. Полный сьют зелёный.

### Критерии приёмки
- [x] Старт синхронизации с N slave заметно быстрее (параллельный add + батч-фокус); состав slave корректен.
- [x] Клик по Sync сразу запускает синхронизацию с верхне-левым окном; hover открывает меню выбора.
- [x] Полный сьют зелёный.

---

## Шаг 6. Авто-передача master при закрытии главного окна

### Требования
1. `browser.js`: реестр обработчиков остановки профиля (без циклического require: multi-control сам регистрируется); вызов из `cleanupProfile()` и `stopProfile()`.
2. `multi-control.js`: обработчик — если sync активен и умер master → `promoteMaster()`:
   - slave'ов нет → полная остановка синхронизации + WS-событие;
   - выбор преемника по геометрии: справа в том же ряду (пересечение по вертикали с rect master, x > master.x, ближайший); иначе следующий ряд ниже (min y, затем min x); иначе верхне-левый из оставшихся;
   - rect master кэшируется пока sync активен (обновление через koffi-enum с интервалом ~2 с; без koffi — на /start и /focus-windows; нет свежего rect → правило верхне-левый);
   - перезапуск синхронизации: внутренний stop → wiring нового master (вынести тело /start в переиспользуемую функцию с параметром masterId) → параллельный re-add оставшихся slave;
   - защита от повторных/параллельных смертей (флаг promotion, очередь).
3. WS-событие `multi_control_master_changed {masterId, previousMasterId}`; GUI sync store обновляет статус и показывает сообщение о смене master.
4. Чистая функция выбора преемника `chooseSuccessor(masterRect, windows)` — unit-тесты: плитка (справа), переход на следующий ряд (левый), fallback верхне-левый, каскад, пустой список.
5. Тесты оркестрации с моками: не активен / умер не master / нет slave → stop.
6. Документация: API.md (+en/zh) — WS-событие; MULTI-CONTROL.md — раздел авто-передачи; CHANGELOG; README.

### Критерии приёмки
- [x] Закрытие окна master (крестиком или стопом через MM) при активном sync → главным становится окно по правилу, синхронизация продолжается, GUI показывает нового master.
- [x] Последний slave закрыт → sync останавливается корректно.
- [x] Полный сьют зелёный.

### Риски
- Маппинги вкладок старого master не переносимы — полный перезапуск sync (кратковременный перерыв ввода ~1–2 с, допустимо).
- Гонки death-событий — флаг/очередь promotion обязательны.

---

## Шаг 7. Финал: версия 1.9.0, сборка, гейт №3

### Требования
1. Бамп 1.8.3 → 1.9.0: `package.json`, `gui/package.json`; lock-файлы — только корневые `version` (верх + `packages[""]`); `TS.md` — версия и дата ревизии; `CHANGELOG.md` — секция `## v1.9.0` (записи Unreleased перенести туда).
2. `npm test` (полный), `npm run lint` (0 errors), `npm run typecheck`, `git diff --check`.
3. sha256 четырёх манифестов до/после сборки; `cd gui && npm run build`; артефакты `gui/release/MultiManager Setup 1.9.0.exe`, `MultiManager 1.9.0.exe`, `win-unpacked` со свежими timestamps; grep новых ключей (`profiles_dir`, `cloakbrowser_path`, `browser_start_parallel`) в `win-unpacked/resources/backend` и новых i18n-ключей в `gui/dist/assets/*.js`.
4. Отчёт пользователю: что сделано по шагам, цифры тестов/линта, артефакты, что осталось (гейт №3, коммиты после одобрения). НЕ коммитить.

### Критерии приёмки
- [x] Версия 1.9.0 во всех местах; сборка содержит изменения; отчёт готов.

## Общие запреты (все шаги)
- Не коммитить без одобрения пользователя; `docs/STAUTO_INTERACTION_ARCHITECTURE.md` (untracked) в коммиты не включать никогда.
- Не менять содержание TASK.md кроме статусов пунктов (план согласован на гейте №1).
- Не трогать поведение run/scheduler/telegram-пушей, multi-control ввод (мышь/клавиатура/скролл), cookie-инжект, fingerprint.
- Секреты не логировать; новые catch-блоки по паттерну репо.
- i18n JSON править точечными patch в стиле соседних секций; CRLF-файлы — проверять `git diff --numstat`.
