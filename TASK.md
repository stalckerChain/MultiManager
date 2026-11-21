# TASK — ТЗ-12. Вкладки настроек, масштаб GUI, хранилище (статистика/очистка/сироты), бэкапы, фикс установщика CloakBrowser, задержка старта

Программа из 6 шагов + финальный бамп версии. Шаги строго по порядку, каждый: реализация → тесты → документация. Сборка портабл+инсталлер и гейт №3 — после всех шагов. Коммиты только после одобрения пользователя. Версия бампается один раз в финале (шаг 7) по явному указанию: **1.9.0 → 1.10.0**.

## Согласованные решения (гейт №1, зафиксированы пользователем)

1. Очистка кэша: **только группа A** (явная кнопка в GUI). Группа B (следы browsing) — отложена («посмотрим»). Группа C («никогда») не трогается. Существующий эндпоинт `POST /api/browser/:id/clean` никогда не использовался и чистит НЕВЕРНЫЕ пути (`BrowserData/Cache` вместо `BrowserData/Default/Cache`) — исправить.
2. Статистика размеров: отдельное (модальное) окно, пересчёт **только по кнопке** (200 профилей × сотни тысяч файлов не сканировать при открытии), фоновая операция с прогрессом и остановкой, результат кэшируется.
3. Node.js: **чиним встроенный установщик CloakBrowser** (причина найдена: CLI запускается через Electron без `ELECTRON_RUN_AS_NODE=1` → второй экземпляр приложения умирает на single-instance lock, CLI не исполняется) + показ ошибок + диагностика node/npm в настройках. Автоустановку Node через winget НЕ делаем.
4. Восстановление БД: **валидация → safety-бэкап → свап на старте при контролируемом рестарте Core → откат при ошибке**.
5. Масштаб GUI: `webContents.setZoomFactor`, Ctrl+= / Ctrl− / Ctrl+0, слайдер 50–200%, персист.
6. Задержка старта при автоматизации: каждый следующий профиль запускается со **случайной задержкой N1..N2 секунд** (настройка), чтобы два профиля не стартовали одновременно. Глобально по всем прогонам (очередь executor'а). Ручной массовый старт (bulkStart) не меняется.
7. Вкладки настроек: «Основные / Автоматизация / Хранилище / Браузер».
8. Отложено (НЕ делать в этой программе): zoom-синхронизация master/slave (CSS-zoom), Cloudflare/OOPIF-ввод, группа B очистки.

## Исходное состояние (подтверждено кодом)

- `Settings.vue`: 4 карточки в столбик — Сервер (токен/порт), Тема, Язык, Automation (пути stAuto0/python, profiles_dir, cloakbrowser_path, 6 лимитов, telegram, проекты).
- Зума GUI нет (`gui/src/main/index.js` — нет zoom-обработки).
- `POST /api/browser/:id/clean` (`src/api/browser.js:943`): stopped-guard, удаляет `Cache/Code Cache/GPUCache` от `getBrowserDataDir(profile)` — пути неверные (реально кэши в `Default/`), GUI-кнопки нет.
- Реальная структура профиля (CloakBrowser 146): `BrowserData/Default/{Cache, Code Cache, GPUCache, DawnGraphiteCache, DawnWebGPUCache, ...}`, корень `BrowserData/{GrShaderCache, ShaderCache, GraphiteDawnCache, BrowserMetrics, Crashpad, ...}`.
- Бэкапы: `src/backup/index.js` — `performBackup(db)` (better-sqlite3 hot backup), вызов при каждом старте Core (`src/index.js:53`), `backups/app_*.db`, ротация 7 дней. GUI-доступа нет.
- `gui/src/main/core-manager.js`: `startCore/stopCore/getCorePort/getCoreToken/onTokenChange`; IPC рестарта Core нет.
- Preload dialog-каналы: `select-folder/select-file/select-zip`; save-dialog нет.
- `gui/src/main/browser-manager.js`: `runCloakBrowserCli` spawn'ит `process.execPath` (Electron) с `cli.js` БЕЗ `ELECTRON_RUN_AS_NODE` → баг установки. CLI встроен (`cloakbrowser@0.5.4` в gui deps, `dist/cli.js`, команды install/info/doctor; в dev проверен — работает под обычным Node).
- Очередь executor'а: `src/executor/index.js` `processQueue()` — while-цикл стартует несколько item'ов в одном тике (одновременные старты); лимиты `global_parallel_limit` + `run.parallel_limit`; random-выбор кандидата.
- Паттерны репо: фоновые операции 202+polling+stop (account-setup), `readIntConfig`, seed `ensure*Default` (3 call sites), query-объекты, pino, i18n ru/en/zh.

---

## Шаг 1. Вкладки настроек + масштаб GUI

### Требования
1. `Settings.vue` → `a-tabs`, 4 вкладки:
   - **Основные**: карточки Сервер (токен/порт), Тема, Язык + новый блок Масштаб (слайдер 50–200%, шаг 10, кнопка «Сбросить 100%»).
   - **Автоматизация**: существующая карточка Automation целиком (без изменения логики), кроме полей путей, переносимых в другие вкладки.
   - **Хранилище**: карточка пути профилей (перенос из Automation: profiles_dir + пикер + «По умолчанию» + confirm) + кнопки шагов 2–4 (Статистика, Очистка кэша, Папки-сироты, Бэкапы — появляются по мере реализации).
   - **Браузер**: cloakbrowser_path (перенос из Automation) + блок диагностики (шаг 5).
   - Логика сохранения/загрузки не ломается: единый automation-payload продолжает работать (поля просто разнесены по вкладкам).
2. Масштаб: main-процесс — IPC `app:set-zoom` (factor 0.5..2.0 clamp) → `mainWindow.webContents.setZoomFactor`; `before-input-event` — Ctrl+= / Ctrl+- (шаг 10%) / Ctrl+0 (100%); renderer — персист в localStorage, применение при старте, слайдер синхронизирован с горячими клавишами (событие `app:zoom-changed` в renderer).
3. Зум применяется ко всему renderer (шрифты/иконки/сетки/antd единообразно); на браузерные профили НЕ влияет.
4. i18n ru/en/zh: названия вкладок, блок масштаба.
5. Тесты: zoom-утилита (plain JS util + unit); остальное — smoke сборки. Документация: CHANGELOG Unreleased, README (+en/zh) — масштаб и вкладки.

### Критерии приёмки
- [x] Настройки разбиты на 4 вкладки, вся прежняя функциональность работает (сохранение путей/лимитов/telegram/проектов).
- [x] Ctrl+=/−/0 и слайдер масштабируют GUI, значение переживает перезапуск.
- [x] Полный сьют зелёный.

---

## Шаг 2. Статистика хранилища + очистка кэша (группа A)

### Требования
1. **Группа A** (точный список, пути от `BrowserData/`): `Default/Cache`, `Default/Code Cache`, `Default/GPUCache`, `Default/DawnGraphiteCache`, `Default/DawnWebGPUCache`, `GrShaderCache`, `ShaderCache`, `GraphiteDawnCache`, `BrowserMetrics`, `Crashpad`. Список — единая константа в backend (используется и одиночным, и массовым клином). Группа C не трогается никогда.
2. Исправить `POST /api/browser/:id/clean`: пути группы A (включая `Default/`), ответ `{status:'cleaned'}` сохраняется; stopped-guard остаётся.
3. Новый модуль `src/core/storage-stats.js`: фоновый скан размеров — корень профилей (`getProfilesRootDir()`), рекурсивный обход с yield'ом (setImmediate), прогресс `{phase, done, total, bytes}`, отмена; результат per-profile `{profileId, name, bytes, files}` + итог; кэш в памяти + `scannedAt`. Сканируются все каталоги корня (включая сирот — для шага 3).
4. Эндпоинты: `POST /api/profiles/storage-scan` (202, одна активная операция), `GET /api/profiles/storage-scan` (статус/прогресс/результат), `POST /api/profiles/storage-scan/stop`.
5. Массовая очистка: `POST /api/profiles/clean-cache` `{profileIds?: string[], all?: boolean}` → 202 фоновая операция; per-profile: stopped-guard (running/starting → skipped с причине), удаление группы A, freedBytes (из кэша скана если свежий, иначе null), результат per-profile; `GET /api/profiles/clean-cache` статус, `POST .../stop`.
6. GUI (вкладка Хранилище): кнопка «Статистика хранилища» → модалка: итог + таблица профилей (имя, размер, файлов), сортировка по размеру, «Пересчитать» (запуск скана, прогресс-бар, «Остановить»), дата последнего скана; при открытии — только кэш, автозапуска нет. Кнопка «Очистить кэш» → модалка: таблица профилей с чекбоксами + «Выбрать все», подсказка что чистится (группа A) и что не трогается, прогресс, результаты (очищено/пропущено/ошибка, freed).
7. Тесты: storage-stats (tmp-дерево: размеры, прогресс, отмена), clean-cache (список группы A, skipped running, all/выборочные), исправленный одиночный clean (пути Default/). Документация: API.md (+en/zh), CHANGELOG, README (+en/zh).

### Критерии приёмки
- [x] Статистика считается только по кнопке, показывает общий и per-profile размер, прогресс и остановку.
- [x] Очистка группы A удаляет реальные кэши (проверка на tmp-структуре), сессии/куки/расширения не тронуты; running пропускаются.
- [x] Одиночный clean чистит те же пути.
- [x] Полный сьют зелёный.

### Риски/запреты
- Скан 200 профилей может идти минуты — только фон, не блокировать event loop (yield), отмена обязательна.
- Удаление только внутри корня профилей; никаких symlink/junction (realpath-guard).

---

## Шаг 3. Папки-сироты профилей

### Требования
1. Сирота = каталог в корне профилей, имя которого не равно ни одному `profiles.id` И не referenced через `profiles.profile_path` (сравнение нормализованных путей). Каталоги не-UUID тоже показывать (мусор), но помечать.
2. `GET /api/profiles/orphans`: список `{name, path, bytes? (из кэша скана), mtime, isUuid}`. `POST /api/profiles/orphans/delete` `{names: string[]}`: guard (только внутри корня, realpath, не корень, не referenced, профиль с таким id не running), `fs.rm recursive`, отчёт per-name `{deleted, error?}`.
3. GUI (Хранилище): кнопка «Папки без записи в БД» → модалка: список с размерами (если есть кэш скана; иначе «размер неизвестен — запустите статистику»), чекбоксы, «Выбрать все», «Удалить выбранные» с confirm (необратимо), отчёт.
4. Тесты: детекция сирот (tmp + in-memory DB), защита referenced/running/traversal, отчёт удаления. Документация: API.md (+en/zh), CHANGELOG, README (+en/zh).

### Критерии приёмки
- [x] Сироты находятся и удаляются выборочно/все; папки живых профилей и referenced через profile_path не удаляются никогда.
- [x] Полный сьют зелёный.

---

## Шаг 4. Бэкапы: список, скачать, безопасное восстановление

### Требования
1. `GET /api/settings/backups`: список `backups/app_*.db` `{name, bytes, mtime}` (сортировка новые→старые). `POST /api/settings/backups/create`: `performBackup(db)` → метаданные созданного.
2. Скачать: новый IPC `dialog:save-file` (Electron saveDialog, фильтр .db) + копирование файла в выбранное место (main-процесс, знает dataDir). GUI-модалка «Бэкапы БД»: список (дата, размер), «Создать и скачать», «Скачать» у каждого.
3. Восстановление (максимально безопасное):
   - GUI: «Восстановить из файла» → open-dialog (.db) → `POST /api/settings/backups/restore {filePath}`.
   - Backend-валидация кандидата (read-only открытие): `PRAGMA integrity_check=ok`, наличие ключевых таблиц (`profiles`, `system_config`, `projects`, `runs`), совместимость схемы (`user_version` ≤ текущей поддерживаемой); ошибка → 400 с причиной.
   - Guard: есть running/starting профили или активные прогоны → 409.
   - Safety-бэкап текущей БД (`performBackup`).
   - Staged: копия кандидата в `<dataDir>/restore/staged.db` + маркер `restore/pending.json` (путь, дата, safety-путь).
   - Ответ `{status:'staged', restartRequired:true}` → GUI вызывает новый IPC `core:restart` (stopCore → startCore) с confirm-модалкой «Приложение перезапустит Core».
   - На старте Core (`src/index.js` ДО initDatabase): если маркер есть — свап (заменить app.db, удалить -wal/-shm), `integrity_check` после свапа; при ошибке — откат на safety-бэкап; маркер удаляется; результат пишется в `restore/result.json`.
   - `GET /api/settings/backups/restore-status`: последний результат (для GUI-тоста после рестарта).
4. Тесты: валидация (битый файл, чужая схема, ok), guard 409, staged-флоу (tmp), свап/откат на старте (unit с tmp-файлами). Документация: API.md (+en/zh), CHANGELOG, README (+en/zh), DEPLOY.md — раздел восстановления.

### Критерии приёмки
- [x] Бэкап создаётся и скачивается; восстановление проходит валидацию, делает safety-бэкап, свапается при рестарте, при ошибке откатывается; данные после восстановления консистентны.
- [x] Восстановление запрещено при running-профилях/активных прогонах.
- [x] Полный сьют зелёный.

### Риски
- Свап только на старте (единственный владелец БД); никаких live-свапов.
- Маркер/стадия не должны переживать краш неоднозначно: при старте без маркера — обычная загрузка.

---

## Шаг 5. Фикс установщика CloakBrowser + диагностика Node

### Требования
1. `browser-manager.js runCloakBrowserCli`: env `ELECTRON_RUN_AS_NODE: '1'` в spawn; проверить существование cli.js в упакованном asar (candidates уже есть); таймаут install 300000 остаётся.
2. Ошибки наружу: `install-complete {success:false, error}` уже есть — GUI `BrowserDownload.vue` должен показывать текст ошибки (проверить текущее поведение, починить «ничего не происходит»); логировать stdout/stderr CLI.
3. Диагностика: IPC `browser:diagnostics` → `{node: {installed, version?}, npm: {installed, version?}, cli: {found, path}, browser: {installed, path, version?}}` — node/npm через execFile системных команд (catch → not installed), cli через исправленный runner (`info --quick --json` если доступно, иначе только found).
4. GUI вкладка Браузер: блок диагностики (node/npm — справочно, «для ручного npx-пути»; встроенный установщик работает без них), кнопка «Установить/Обновить CloakBrowser» с прогрессом и ошибками.
5. Проверка фикса: смоук упакованного CLI (`--help` через Electron+RUN_AS_NODE) — с согласия пользователя на запуск; если недоступно — зафиксировать в отчёте.
6. Тесты: env-фикс (unit на spawn-обёртку с моком), диагностика с моками execFile. Документация: CHANGELOG, README (+en/zh), DEPLOY.md (Node не нужен для GUI-установки).

### Критерии приёмки
- [x] Установка CloakBrowser из GUI работает без системных node/npm (подтверждено смоуком или отчётом о блоке).
- [x] Ошибки установки видны в GUI; диагностика показывает статусы.
- [x] Полный сьют зелёный.

---

## Шаг 6. Случайная задержка старта профилей в автоматизации

### Требования
1. Ключи `system_config`: `task_start_delay_min`, `task_start_delay_max` (целые секунды 0..3600, дефолт 0/0 = выключено; min ≤ max). Seed `ensureTaskStartDelayDefaults(db)` во ВСЕХ трёх call sites; чтение `readIntConfig` с clamp.
2. GET/PUT `/api/settings/automation` +`taskStartDelayMin/Max`; PUT: 0..3600, min≤max иначе 400; независимо опционально.
3. Глобальный pacer в `src/executor/index.js`: на уровне модуля `lastStartAt` + `nextDelayMs` (random N1..N2 на каждый старт) + один pending-timer. `processQueue()`: если задержка включена и прошло < nextDelay — не стартовать item'ы, повесить timer на остаток (один), по срабатыванию снова processQueue. При старте item'а: lastStartAt=now, nextDelay=random(min,max). Отмена/очистка очереди гасит timer. Retry-старты тоже проходят pacer. Выключено (0/0) — поведение идентично текущему.
4. GUI Автоматизация: два числовых поля «Задержка старта, сек (мин/макс)» + подсказка «0 = без задержки; случайная пауза между стартами профилей»; payload+загрузка; i18n ru/en/zh.
5. Ручной bulkStart и `/api/browser/:id/start` НЕ меняются.
6. Тесты: pacer (fake timers: интервалы между стартами в [N1,N2], два одновременных старта невозможны, выключено — мгновенно, отмена гасит timer), seed/валидация/clamp ключей. Документация: API.md (+en/zh), CHANGELOG, README (+en/zh).

### Критерии приёмки
- [x] При N1..N2 > 0 старты профилей в прогонах разнесены на случайную паузу в диапазоне; одновременно два не стартуют.
- [x] 0/0 — прежнее поведение; PUT min>max → 400.
- [x] Полный сьют зелёный.

### Риски
- Pacer глобальный: задержка действует между стартами ЛЮБЫХ прогонов (согласовано: «два профиля не стартуют одновременно»).
- Timer не должен удерживать процесс/утекать при stop/reset.

---

## Шаг 7. Финал: версия 1.10.0, сборка, гейт №3

### Требования
1. Бамп 1.9.0 → 1.10.0: `package.json`, `gui/package.json`, lock-файлы (корневые version), `TS.md` (версия+дата), `CHANGELOG.md` — секция `## v1.10.0` (Unreleased перенести).
2. `npm test` (полный), `npm run lint` (0 errors), `git diff --check`.
3. sha256 манифестов до/после; `cd gui && npm run build`; артефакты `MultiManager Setup 1.10.0.exe`, `MultiManager 1.10.0.exe`, win-unpacked со свежими timestamps; grep новых ключей в backend-сборке и i18n-ключей в gui/dist.
4. Отчёт: шаги, цифры, артефакты, остаток (гейт №3). НЕ коммитить.

### Критерии приёмки
- [x] Версия 1.10.0 везде; сборка содержит изменения; отчёт готов.

## Общие запреты (все шаги)
- Не коммитить без одобрения; `docs/STAUTO_INTERACTION_ARCHITECTURE.md` (untracked) в коммиты не включать никогда.
- Не менять содержание TASK.md кроме статусов пунктов.
- Не трогать: multi-control ввод (мышь/клавиатура/скролл), cookie-инжект, fingerprint, шифрование секретов, поведение run/scheduler/telegram-пушей (кроме согласованного pacer'а стартов).
- Отложенное НЕ делать: zoom-sync, Cloudflare/OOPIF, группа B очистки.
- Удаление файлов — только внутри корня профилей/бэкапов, realpath-guard, без symlink.
- Секреты не логировать; catch-блоки по паттерну репо; i18n ru/en/zh точечными patch; CRLF — `git diff --numstat`.
