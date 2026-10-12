# TASK — ТЗ-6. Дефолтные лимиты в конфиге (новые раны / расписания / ретраи)

## 1. Цель
Вынести захардкоженные дефолты в `system_config` с редактированием из Settings, чтобы менять их без правки кода. Три параметра, применяются только к новым сущностям, существующие не трогаем.

Очередь остальных согласованных ТЗ — в начале `ToDo.md` (осталась ТЗ-4; ТЗ-2, ТЗ-3, ТЗ-5 выполнены, версия 1.7.2 выпущена). В этой задаче делаем только ТЗ-6.

## 2. Исходное состояние (подтверждено кодом)
- `POST /api/runs` без `parallel_limit` → `2` (`src/api/runs.js:54`, `parallel_limit || 2`).
- Создание schedule/template → `2` (`src/api/schedules.js` через `createWithTemplate`, `src/db/queries.js:775`, `schedData.parallel_limit || 2`).
- `global_parallel_limit` → `2`, диапазон 1..20 (`src/db/schema.js:547`, `src/executor/index.js:14-35`, `src/api/settings.js:50-53`) — этот механизм не трогаем, он про глобальный кап, а не про дефолты создания.
- Ретраи шедулера: максимум 3 попытки (`src/scheduler/index.js:183`, `attempt_count < 3`; `src/db/queries.js:986`, `nextAttempt >= 3`), задержки `[1,5,15]` мин (`queries.js:989`) — задержки не трогаем.
- Особо: `retry`/`duplicate` (`runs.js:169`, `finalLimit = ... : 1`) по умолчанию ставят 1 — это вне скопа, оставить как есть (см. п.10).

## 3. Новые ключи `system_config`
| Ключ | Диапазон | Дефолт (= текущее поведение) |
|---|---|---|
| `default_run_parallel_limit` | int 1..20 | `2` |
| `default_schedule_parallel_limit` | int 1..20 | `2` |
| `default_schedule_max_attempts` | int 1..5 | `3` |
- Сид при старте по образцу `ensureGlobalParallelLimitDefault` (`schema.js:544-551`): `INSERT OR IGNORE` трёх ключей; вызывать из `migrateTables` рядом с существующим.
- Пустое/битое значение в БД → фолбэк на дефолты выше (читать через общий хелпер `readIntConfig(db, key, fallback)` — вынести в `src/db/queries.js` или `src/api/settings.js`, использовать везде в задаче).

## 4. Точки применения (только новые сущности)
1. `POST /api/runs` (`runs.js:54`): `parallel_limit || 2` → `parallel_limit ?? readDefault('default_run_parallel_limit', 2)`. Явный `parallel_limit` в запросе имеет приоритет; валидация `runCreateSchema` (1..50) не меняется — дефолт 1..20 всегда в неё входит.
2. Создание schedule (`schedules.js` → `createWithTemplate` + `queries.js:775`): `parallel_limit || 2` → дефолт `default_schedule_parallel_limit`. Явный лимит в запросе — приоритет. Существующие template runs не пересчитывать.
3. Ретраи: `scheduler/index.js:183` (`attempt_count < 3`) и `queries.js:986` (`nextAttempt >= 3`) → сравнение с `default_schedule_max_attempts` (читать из БД в обоих местах; в `processDueRuns` `db` уже есть). Задержки `[1,5,15]` и их индексацию по номеру попытки не менять: если `max_attempts > 3`, для попыток сверх 3-й использовать последний интервал (15 мин) — `delays[nextAttempt-1] || 15` (это уже так, `queries.js:990`, сохранить).
4. Раны, созданные из шаблона шедулером (`insertRunWithLimitStmt`, `queries.js:1108`, `templateRun.parallel_limit : 2`), наследуют лимит шаблона — не менять.

## 5. Settings API + GUI
- `GET /api/settings/automation` (`settings.js:37-76`): добавить три поля (`defaultRunParallelLimit`, `defaultScheduleParallelLimit`, `defaultScheduleMaxAttempts` в camelCase ответа, рядом с `proxyCheckParallel`).
- `PUT /api/settings/automation`: принимать `default_run_parallel_limit`, `default_schedule_parallel_limit` (int 1..20), `default_schedule_max_attempts` (int 1..5); вне диапазона → `400`; каждое поле независимо опционально (как `proxy_check_parallel`, `settings.js:118-124`).
- GUI Settings → Automation: три `a-input-number` с min/max и help-текстами (рядом с `proxyCheckParallel`, образец `Settings.vue` из ТЗ-2). i18n `ru/en/zh` (русский обязателен).

## 6. Тесты (обязательно)
- unit/integration: новый run без `parallel_limit` берёт дефолт из конфига; смена дефолта влияет только на новые (старые runs хранят свой лимит); новый schedule без лимита берёт свой дефолт; `markRetryOrFailed`/`processDueRuns` останавливаются на новом `max_attempts` (напр. 1 → сразу `failed`, 5 → до 5 попыток с задержками 1/5/15/15/15); битый конфиг → фолбэк 2/2/3; PUT вне диапазона → 400.
- Существующие тесты settings/runs/schedules должны остаться зелёными без правок (дефолты совпадают со старыми хардкодами).

## 7. Документация
- `docs/API.md` (+ `en/zh` тем же патчем): три новых поля `GET/PUT /api/settings/automation`, пометка «дефолты только для новых; существующие не меняются».
- `CHANGELOG.md`: одна строка в `Unreleased` (релизной секции не создавать — версия остаётся 1.7.2).

## 8. Критерии приёмки
- [x] Без явного лимита новый run/schedule создаётся с дефолтом из конфига; явный лимит приоритетнее.
- [x] Смена дефолтов не меняет существующие runs/schedules/scheduled_runs.
- [x] Ретраи останавливаются на новом `max_attempts`; задержки для лишних попыток — 15 мин.
- [x] PUT вне диапазона → 400; GUI показывает/меняет все три значения.
- [x] Версия НЕ бампится (остаётся 1.7.2); `git diff --check` чист; unit+integration зелёные.

## 9. Риски и запреты
- Не трогать `global_parallel_limit`, задержки ретраев, `retry`/`duplicate` (дефолт 1), `execute missed`, авто-поллинг, `ensureFutureSlots`.
- Не пересчитывать лимиты существующих сущностей ни при старте, ни при смене дефолтов.
- Диапазоны дефолтов (1..20 / 1..5) уже, чем у `runCreateSchema` (1..50) — это нормально, дефолт всегда валиден; не расширять схему создания.
