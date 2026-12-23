# TASK — ТЗ-18. Датасеты: переключаемая папка данных

Источник требований: `ToDo.md`, ТЗ-18 — дизайн согласован с пользователем
(реестр в домашней папке, вкладка «Данные», фолбэк при пропавшей папке).
Программа из 8 шагов: реализация → тесты → документация → бамп версии → проверка.
Коммит после каждого шага, без push (push — по явному указанию).
Версия задачи: **1.13.0** (бамп — шаг 7).

## Согласованные решения

1. **Реестр датасетов:** JSON `%APPDATA%\MultiManager\datasets.json` (домашняя
   папка = Electron userData; существует всегда, читается GUI-процессом **до**
   старта Core). Схема: `{version:1, active:'default'|<id>, datasets:[{id,name,path,createdAt}]}`.
   `active:'default'` → сама домашняя папка — **текущее поведение без изменений**.
   Не БД (курица-яйцо: нужна до открытия любого `app.db`), не реестр Windows.
2. **Точка координации одна:** `core-manager.js` при каждом fork передаёт
   `MULTIMANAGER_DATA_DIR = resolveActiveDataDir(userData)` (env → `src/core/data-dir.js`);
   рестарт уже есть — `core:restart` IPC (паттерн восстановления БД).
3. **Guard переключения:** нет запущенных профилей (`running/starting`) и активных
   ранов (`status='running'`) — иначе 409 (паттерн `settings.js:388-392`).
4. **Пропавшая папка при старте:** фолбэк на дефолтный датасет + сообщение
   пользователю (модалка с переходом во вкладку «Данные»); флаг живёт в
   состоянии core-manager, отдаётся рендереру через IPC.
5. **Вкладка Settings «Данные»:** список датасетов (всегда первым «По умолчанию»,
   radio-активный, имя, путь), кнопки «Выбрать папку» / «Создать новую» /
   переименование / удаление из списка (только из реестра, файлы не трогаем),
   подтверждение перед переключением (рестарт), i18n ru/en/zh.
6. **Фикс `backup:save-as`:** путь `userData\backups` → `backups` активного датасета.
7. Документация: CHANGELOG Unreleased, docs/API.md ×3 (guard-эндпоинт), README ×3
   (кратко), ToDo. ТЗ-14/15/16/17 не трогаем.

---

## Шаг 1. Модуль реестра `gui/src/main/datasets.js`

### Требования
1. Чистый модуль (только `fs`/`path`, без require electron — тестируется из vitest
   как `app-data-dir.js`): `readRegistry(homeDir)`, `writeRegistry(homeDir, reg)`,
   `resolveActiveDataDir(homeDir, reg)` → `{dir, missingPath|null}`,
   `addDataset(reg, path, name?)`, `renameDataset(reg, id, name)`,
   `removeDataset(reg, id)`, `DEFAULT_ID = 'default'`.
2. Устойчивость: файла нет / битый JSON / active указывает на несуществующую
   запись → дефолтное состояние, без исключений; `resolveActiveDataDir` при
   отсутствии каталога датасета → фолбэк на home + `missingPath`.
3. Валидация: путь абсолютный, не пустой; имя ≤ 100 символов, не пустое;
   дубликаты по пути не добавляются; удаление активного датасета запрещено.

### Критерии приёмки
- [x] Реестр читается/пишется, битый файл → дефолт, фолбэк при пропавшей папке.
- [x] add/rename/remove/remove-active-запрещён работают как описано.
- [x] Тесты зелёные (`tests/unit/gui-datasets.test.js`, 17/17).

---

## Шаг 2. Guard-эндпоинт в Core

### Требования
1. `src/api/settings.js`: `GET /api/settings/dataset/switchable` →
   `{switchable:true}` или `{switchable:false, error, code:'PROFILES_RUNNING'|'RUNS_RUNNING'}`
   — логика 409 из `settings.js:388-392` (профили running/starting, раны running).
2. Тест на эндпоинт (по образцу существующих тестов settings).

### Критерии приёмки
- [x] Свободно → `switchable:true`; есть запущенный профиль/ран → 409 `false` с причиной.
- [x] Тесты зелёные (`tests/unit/settings-dataset-switchable.test.js`, 4/4).

---

## Шаг 3. Интеграция GUI main-процесса

### Требования
1. `core-manager.js`: `MULTIMANAGER_DATA_DIR` из `resolveActiveDataDir(userData, readRegistry(userData))`
   при **каждом** fork (смена реестра подхватывается рестартом); запоминать
   `missingPath` последнего разрешения; экспорт `getDataDirInfo()`.
2. IPC + preload: `datasets:getInfo` → `{home, active, activePath, missingPath, datasets}`,
   `datasets:add` (диалог `dialog:select-directory` с `createDirectory` → addDataset →
   перечитать список), `datasets:create` (диалог → mkdir → add), `datasets:rename`,
   `datasets:remove`, `datasets:select` (запись реестра → `core:restart` → возврат
   `{port, token}`), `dialog:select-directory`.
3. Фикс `backup:save-as`: `path.join(resolveActiveDataDir(userData).dir, 'backups', fileName)`.

### Критерии приёмки
- [x] Fork Core получает путь активного датасета; смена реестра + рестарт = новый env.
- [x] Все IPC работают, `backup:save-as` читает из активного датасета.
- [x] Тесты зелёные (62/62: core-manager, app-data-dir, gui-datasets и др.).

---

## Шаг 4. GUI: вкладка «Данные» и предупреждение

### Требования
1. `Settings.vue`: вкладка `data` — карточка со списком (radio активный, имя, путь,
   кнопки переименовать/удалить у не-default), кнопки «Выбрать папку» /
   «Создать новую»; выбор → `GET /api/settings/dataset/switchable` → при `false`
   `message.error`; иначе confirm («перезапуск ядра») → `datasets:select` →
   `window.location.reload()`.
2. Предупреждение при `missingPath` (глобальная модалка один раз за сессию:
   «Папка данных не найдена …» → OK = переход во вкладку «Данные») + alert
   во вкладке.
3. i18n ru/en/zh: `settings.tabs.data`, `settings.data.*`.

### Критерии приёмки
- [x] Список/добавление/создание/переименование/удаление/переключение работают.
- [x] Guard: при запущенных профилях/ранах переключение блокируется с текстом.
- [x] Пропавшая папка → модалка + alert во вкладке; ru/en/zh полные
      (тесты `gui-datasets-ui.test.js` 13/13, vite build зелёный).

---

## Шаг 5. Тесты и линт

### Требования
1. Полный `npm test`, `npm run lint`, `git diff --check`.

### Критерии приёмки
- [x] Сьют зелёный (122 файла, 2121 passed / 5 skipped), линт 0 errors, diff чистый.

---

## Шаг 6. Документация

### Требования
1. `CHANGELOG.md` Unreleased — фича датасетов + фикс `backup:save-as`.
2. `docs/API.md` / `.en.md` / `.zh.md` — `GET /api/settings/dataset/switchable`.
3. `README.md` / `.en.md` / `.zh.md` — краткое упоминание переключения папки данных.
4. `ToDo.md` — ТЗ-18 → «В РАБОТЕ (см. TASK.md)» (если ещё не отмечено).

### Критерии приёмки
- [x] Доки синхронны ru/en/zh, история CHANGELOG не тронута.

---

## Шаг 7. Бамп версии 1.13.0

### Требования
1. `npm version 1.13.0 --no-git-tag-version` в root и `gui/` (package.json + lock ×2).
2. `CHANGELOG.md`: `## Unreleased` → `## v1.13.0`.
3. `TS.md`: «Версия системы: 1.13.0».
4. `ToDo.md`: ТЗ-18 → «ВЫПОЛНЕНО (v1.13.0)», ТЗ-17 → «ВЫПОЛНЕНО (v1.12.1)».
5. Остатков предыдущей версии вне истории не остаётся (grep).

### Критерии приёмки
- [x] 1.13.0 во всех актуальных местах, история не тронута.

---

## Шаг 8. Финальная проверка

### Требования
1. `npm test`, `npm run lint`, `git diff --check`, `git status` (чисто,
   кроме не-трекаемого STAUTO-дока).

### Критерии приёмки
- [x] Всё зелёное, дерево чистое (122 файла / 2121 passed, линт 0 errors, diff чистый).
