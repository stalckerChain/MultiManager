# TASK — ТЗ-17. Telegram: подтверждение после retry, /status → /runs, /update

Источник требований: `ToDo.md`, ТЗ-17 (п. 9, 13, 14) — детали согласованы ранее.
Программа из 5 шагов: реализация → тесты → документация → проверка.
Коммит после каждого шага, без push. Версия **не бампается** (явного указания нет).
`src/notify/telegram.js` в этой задаче трогаем (запрет ТЗ-14 снят — задача-владелец).

## Согласованные решения (из ToDo.md ТЗ-17)

1. **П.9 (вариант B):** после успешного `dup`/`retry` вместо немедленного запуска
   (которого сейчас нет — прогон создаётся, а запускать его надо из меню вручную)
   сразу отправляется сообщение с клавиатурой **в состоянии подтверждения** запуска
   нового прогона: механизм `buildConfirmKeyboard` + `cstartrun:<id>` — минус 4 лишних тапа.
2. **П.13:** rename `/status` → `/runs`: код, `HELP_TEXT`, `docs/TELEGRAM.md`,
   README ×3, TS.md, API.md ×3, тесты. Полный rename **без алиаса**.
   Исторические записи CHANGELOG не трогаем; `/api/*/status`-эндпоинты не трогаем;
   мусор в командном меню бота (compress/agents/deny) — старый список команд в
   BotFather, не наш код, не трогаем.
3. **П.14:** команда `/update` с подтверждением (паттерн `trig → ctrig`:
   первый ответ — «☝️ Подтвердите обновление» + `cupd`/`cancelconfirm`) →
   `git pull --ff-only`, cwd = `stAuto0_path`, таймаут, вывод с редакцией секретов
   (`https://token@`), ошибки — сообщением, рабочий код не ломаем (только `--ff-only`);
   git берётся из PATH.
4. ТЗ-14/ТЗ-15/ТЗ-16 не трогаем.

---

## Шаг 1. П.9 — подтверждение запуска после dup/retry

### Требования
1. `src/notify/telegram.js`, ветка `dup`/`retry`: при `result.ok` — вместо
   (или вместе с) прежнего ответа отправлять followUp-сообщение
   «▶️ Создан прогон: …» с клеткой подтверждения: базовая клавиатура
   `[[▶️ Запустить прогон (startrun:<id>)]]` через `buildConfirmKeyboard`
   → `[[✅ Подтвердить (cstartrun:<id>), ❌ Отмена (cancelconfirm)]]`.
   Контекст (меню/матрица/статус) не важен — followUp уходит всегда.
2. Отмена: `cancelconfirm` по сообщению подтверждения снимает кнопки
   (Map `pendingConfirms: chatId → {messageId}` — сверка по messageId,
   прежнее поведение для статуса/меню не меняется). Запуск `cstartrun` по нему —
   запись из Map удаляется.
3. Ошибки cloneRun (404/400/прочее) — без followUp, как раньше.

### Критерии приёмки
- [x] dup/retry → followUp с «✅ Подтвердить» (`cstartrun:<id>`) и «❌ Отмена».
- [x] «✅ Подтвердить» запускает новый прогон; «❌ Отмена» снимает кнопки,
      статус/меню после отмены не ломаются.
- [x] Ошибки cloneRun не показывают подтверждение.
- [x] Тесты зелёные (63/63 в telegram-notify + telegram-callback, +5 новых).

---

## Шаг 2. П.13 — rename `/status` → `/runs`

### Требования
1. `src/notify/telegram.js`: хендлер команды, ответ `/start`, `HELP_TEXT`,
   все комментарии и строки-подсказки («отправьте /status заново»).
2. Тесты: `tests/unit/telegram-notify.test.js`,
   `tests/integration/telegram-callback.test.js` — тексты команд и ожидания.
3. Комментарий `src/db/queries.js` про строки `/status` в Telegram.

### Критерии приёмки
- [x] `/runs` отвечает списком запусков; справка и `/start` указывают `/runs`.
- [x] Ни одного остаточного `/status`-кода в `src/` и `tests/` (кроме
      эндпоинтов `/api/*/status`, CHANGELOG-истории и STAUTO-доков).
- [x] Тесты зелёные.

---

## Шаг 3. П.14 — команда `/update`

### Требования
1. `handleMessage`: `/update` → сообщение «☝️ Подтвердите обновление» с
   `[[✅ Подтвердить (cupd), ❌ Отмена (cancelconfirm)]]`; в `HELP_TEXT` — новая строка.
2. Callback `cupd` (в allowlist-ветке `handleCallbackQuery`, как `cancelconfirm`):
   - `execFile('git', ['pull', '--ff-only'], { cwd: stAuto0_path, timeout: 120000,
     windowsHide: true })`; cwd = `system_config.stAuto0_path` или дефолт
     (паттерн `src/executor/launcher.js`); путь не существует → ошибка сообщением;
   - результат (stdout+stderr, exit code) → `redactSecrets` → `truncate` →
     сообщением; успех: «✅ Обновлено» + вывод; «Already up to date» → «✅ Уже актуально»;
     ошибка (конфликт ff-only, нет git в PATH, таймаут) → «⚠️ …» сообщением;
   - `redactSecrets` расширяется паттерном `https://…@` → `https://[redacted]@`
     (секреты токенов в remote URL).
   - Никаких `reset`/`checkout`/`stash` — только `--ff-only`, рабочий код не ломаем.
3. `cupd` участвует в `pendingConfirms`-отмене как `cancelconfirm` (кнопки снимаются).

### Критерии приёмки
- [x] `/update` → подтверждение → `git pull --ff-only` в `stAuto0_path`.
- [x] Вывод без секретов (`https://token@` → `[redacted]`), ошибки — сообщением.
- [x] Отмена снимает кнопки; конфликт/нет git/таймаут → понятное сообщение.
- [x] Тесты зелёные (70/70, мок `child_process.execFile`, +7 новых).

---

## Шаг 4. Документация

### Требования
1. `docs/TELEGRAM.md`: `/status` → `/runs` везде, `/update` с описанием
   подтверждения и `git pull --ff-only`, п.9 — подтверждение после dup/retry.
2. `docs/API.md` + `API.en.md` + `API.zh.md`: секция Telegram callback —
   `cupd`, команды бота `/runs`, подтверждение после dup/retry.
3. `README.md` / `README.en.md` / `README.zh.md`: упоминание `/status` → `/runs`.
4. `TS.md`: строка про команду `/status` → `/runs`.
5. `CHANGELOG.md` (Unreleased): три пункта ТЗ-17.
6. `ToDo.md`: ТЗ-17 → «В РАБОТЕ (см. TASK.md)».

### Критерии приёмки
- [x] Документация синхронна ru/en/zh; история CHANGELOG не тронута.

---

## Шаг 5. Проверка

### Требования
1. `npm test` (полный), `npm run lint` (0 errors), `git diff --check`.
2. Коммит шага.

### Критерии приёмки
- [x] Сьют зелёный (119 файлов, 2087 passed / 5 skipped), линт 0 errors / 106 warnings, diff чистый.
