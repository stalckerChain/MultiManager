# TASK — ТЗ-8. Дефолтный лимит для Retry failed (доделка ТЗ-6)

## 1. Цель
В ТЗ-6 вынесли в конфиг дефолты `POST /api/runs`, создания schedule и ретраев шедулера, но действие Retry failed (`POST /api/runs/:id/retry` и `:id/duplicate`) осталось на хардкоде. Вынести и его в `system_config`, только для новых retry/duplicate-ранов.

Очередь ТЗ-2…ТЗ-7 выполнена (версия 1.8.0 выпущена). В этой задаче делаем только ТЗ-8.

## 2. Исходное состояние (подтверждено кодом)
- `handleClone` (`src/api/runs.js:169`): `const finalLimit = parallel_limit != null ? parallel_limit : 1` — дефолт 1 зашит для обоих режимов (`retry` и `duplicate`, `runs.js:188-189`), валидация та же `runCreateSchema` (1..50).
- Инфраструктура ТЗ-6 готова и переиспользуется: `readIntConfig(db, key, fallback, max)` с клампингом (`queries.js`), сид дефолтов `ensureDefaultCreationLimitsDefaults` (`schema.js`), поля `GET/PUT /api/settings/automation` (`settings.js`), GUI Automation (`Settings.vue` + i18n `ru/en/zh`).
- Явный `parallel_limit` в теле retry/duplicate уже приоритетен — не менять.

## 3. Требования
1. Новый ключ `default_retry_parallel_limit`, int 1..20, дефолт `1` (= текущее поведение). Сид в `ensureDefaultCreationLimitsDefaults`, чтение через `readIntConfig(..., 1, 20)`.
2. `handleClone`: `parallel_limit != null ? parallel_limit : readDefault('default_retry_parallel_limit', 1)` (через тот же wrapper, что `POST /`, `runs.js:39`). Одинаково для `retry` и `duplicate`; существующие раны не пересчитываются.
3. `GET/PUT /api/settings/automation`: отдать `defaultRetryParallelLimit`, принимать `default_retry_parallel_limit` (int 1..20, иначе 400, независимо опционально) — тем же массивом-циклом, что три ключа ТЗ-6 (`settings.js:131-143`).
4. GUI Automation: четвёртый `a-input-number` рядом с тремя дефолтами + help; i18n `ru/en/zh` (русский обязателен).
5. Тесты (в `tests/unit/default-creation-limits.test.js`): retry/duplicate без лимита берут дефолт из конфига; смена дефолта влияет только на новые; явный лимит приоритетнее; битый конфиг → 1; PUT вне диапазона → 400. С var: `duplicate` ведёт себя так же, как `retry`.

## 4. Документация
- `docs/API.md` (+ `en/zh`): четвёртое поле settings с пометкой «только для новых retry/duplicate».
- `CHANGELOG.md`: запись правится в уже созданной секции `## v1.8.1` (см. §8); в `Unreleased` ничего не добавляем.

## 5. Критерии приёмки
- [x] Retry/duplicate без `parallel_limit` создаются с дефолтом из конфига; с явным — с явным.
- [x] Смена дефолта не меняет существующие раны; `POST /api/runs`, schedule и ретраи шедулера работают как раньше.
- [x] PUT вне 1..20 → 400; GUI показывает/меняет значение.
- [x] Версия 1.8.1 во всех местах (манифесты, lock-корни, `TS.md`); `git diff --check` чист; unit+integration зелёные.

## 6. Риски и запреты
- Не трогать `global_parallel_limit`, задержки ретраев, `execute missed`, авто-поллинг, `ensureFutureSlots`, `createRunFromTemplate`.
- Не пересчитывать лимиты существующих сущностей.

## 7. Попутно: незакоммиченные хинты i18n
- В дереве уже лежат незакоммиченные правки хинтов `gui/src/renderer/i18n/ru.json`, `en.json`, `zh.json` (исправлены ранее, в коммит не попали). Включить их в коммит этой задачи тем же явным списком файлов — отдельно не коммитить, по задачам не прыгать.
- Перед коммитом проверить `git diff` по этим трём файлам: там должны быть только хинты, без посторонних правок.

## 8. Бамп версии 1.8.0 → 1.8.1 (в составе этой задачи)
- `package.json` (корень) и `gui/package.json`: `version` → `1.8.1`.
- `package-lock.json` (корень) и `gui/package-lock.json`: только корневые поля `version` (верх объекта и `packages[""]`), версии зависимостей не трогать.
- `TS.md`: `**Версия системы:** 1.8.1`, дату ревизии — на день релиза.
- `CHANGELOG.md`: секция `## v1.8.1` уже создана — дополнить/уточнить запись про дефолт retry при расхождении с реализацией.
- Приёмка: сборка показывает 1.8.1; `git diff` по lock-файлам содержит только корневые `version`-строки.
