# TASK — ТЗ-3. KV-хранилище stAuto0 (profile_id → JSON)

## 1. Цель
Дать stAuto0 место в MM для произвольного JSON на профиль (последняя дата выполнения, флаги разовых функций и т.п.). Внутрь JSON MM не лезет — хранит и отдаёт как есть, разбирает сам stAuto0. Одна запись на профиль, три операции без листинга, лимит 256 КБ.

Очередь остальных согласованных ТЗ — в начале `ToDo.md` (ТЗ-4, ТЗ-6; ТЗ-2 и ТЗ-5 выполнены, v1.7.1 выпущен). В этой задаче делаем только ТЗ-3.

## 2. Исходное состояние (подтверждено кодом)
- Готовых KV нет. Есть: `GET /api/internal/profiles` (+`?range=`), `setup-reservation`, `profile-storage` (`src/api/internal.js`), `POST /api/internal/runs/:id/task-status` только со статусами (`src/api/internal-runs.js`).
- Авторизация: всё `/api/internal*` висит за `authMiddleware` (`src/core/app.js:44-66`); `internal-runs` дополнительно режет не-localhost (`internal-runs.js:8-16`, с опцией `skipLocalhostCheck` для тестов). У `internal.js` своего localhost-гарда нет.
- БД: `foreign_keys = ON` (`src/db/index.js:46`), удаление профиля — plain `DELETE` (`queries.js:133-134`), каскады — через `ON DELETE CASCADE` в схеме (образец: `cookies.profile_id`, `schema.js:194`).
- Лимиты: `express.json({limit:'1mb'})` (`app.js:29`) — 256 КБ влезает без поднятия лимита, ничего менять не нужно.
- Хелпер 413 в `src/api/errors.js` отсутствует (есть `badRequest/notFound/conflict/...`) — негабарит отвечаем `400`, новый класс ошибок не вводим.

## 3. Граница задачи
Входит: таблица `profile_data`, query-слой, 3 эндпоинта, валидация 256 КБ, тесты, `docs/API.md`.
Не входит: LIST всех записей, merge/patch JSON (только перезапись целиком), шифрование, TTL/ротация, GUI (читает только stAuto0), ТЗ-4/ТЗ-6.

## 4. БД
1. Новая таблица в `createTables` (`src/db/schema.js`, рядом с `cookies`):
   ```sql
   CREATE TABLE IF NOT EXISTS profile_data (
     profile_id TEXT PRIMARY KEY,
     value TEXT NOT NULL,
     updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
   );
   ```
   Значение хранить как текст `JSON.stringify(value)`; при чтении — `JSON.parse` (битый JSON в БД считать повреждением → 500 + лог, такой кейс кодом не создавать).
2. Миграция для существующих БД в `migrateTables` по образцу automation-таблиц (`schema.js:265-267`): если таблицы нет — создать тем же SQL (вынести SQL в константу, использовать в обоих местах).
3. Query-слой `createProfileDataQueries(db)` в `src/db/queries.js`, экспорт рядом с остальными (`...:1121-1133`):
   - `get(profileId)` → `{profile_id, value: <parsed JSON>, updated_at} | undefined`;
   - `put(profileId, jsonValue)` → upsert `INSERT ... ON CONFLICT(profile_id) DO UPDATE SET value=..., updated_at=CURRENT_TIMESTAMP`, вернуть запись;
   - `remove(profileId)` → число удалённых строк.
   Размер считать как `Buffer.byteLength(JSON.stringify(value), 'utf8')`.

## 5. API
Новый файл `src/api/internal-profile-data.js`, фабрика `createInternalProfileDataRouter(opts = {})` по образцу `internal-runs.js` (тот же localhost-guard + `skipLocalhostCheck` для тестов). Монтирование в `src/core/app.js` рядом с остальными internal: `app.use('/api/internal/profile-data', createInternalProfileDataRouter())` — за `authMiddleware`, как всё `/api/*`.
- `GET /:profileId` → `200 {profile_id, value, updated_at}`; профиля нет → `404` (`notFound('Профиль')`); профиля есть, данных нет → `404 {code:'NO_DATA'}` (различать обязательно — stAuto0 по этому признаку понимает «ещё не писали»);
- `PUT /:profileId {value: <любой JSON>}` → upsert, `200 {profile_id, updated_at}` (само value в ответе не возвращать — клиент его только что прислал, экономим трафик); профиля нет → `404`; `value` отсутствует → `400`; сериализованный размер > 262144 байт → `400 {code:'VALUE_TOO_LARGE'}` (через `badRequest`, details с фактическим размером);
- `DELETE /:profileId` → данных нет → `404 {code:'NO_DATA'}`; есть → `204`; профиля нет → `404`.
- Валидация тела через `zod` в `src/api/validate.js` (новая схема `profileDataPutSchema`: `{value: z.unknown()}` + `superRefine` на размер; `undefined`/функции/символы несериализуемого — `400`).
- В логи писать только `profileId` + размер, никогда содержимое `value` (там могут быть любые данные stAuto0).

## 6. Тесты (обязательно)
- integration (новый `tests/integration/internal-profile-data.test.js` по образцу `api-schedules.test.js`, с `skipLocalhostCheck`): PUT→GET round-trip тот же JSON (вложенный, с юникодом); перезапись PUT→PUT; DELETE чистит (повторный GET/DELETE → 404); несуществующий профиль → 404 на всех трёх; >256 КБ → 400 `VALUE_TOO_LARGE`; граница ровно 262144 байт — проходит; не-JSON тело (`{}` без value) → 400.
- Каскад: удаление профиля (`DELETE /api/profiles/:id`) удаляет и запись `profile_data` (проверить напрямую через query-слой).
- Auth: без токена → 401; с чужого IP (реальный guard без skip) → 403 — покрыть хотя бы один кейс.
- Ручная приёмка: лимит `express.json` не срабатывает раньше нашего 400 (запись ~300 КБ даёт наш `VALUE_TOO_LARGE`, а не generic 413 от express).

## 7. Документация
- `docs/API.md` (+ `en/zh` тем же патчем): раздел трёх эндпоинтов, скоп «одна запись на профиль», лимит 256 КБ, коды `NO_DATA`/`VALUE_TOO_LARGE`, пометка «MM содержимое не интерпретирует; сид-фразы и секреты туда не пишем».
- `CHANGELOG.md`: секция `## v1.7.2` уже создана — дополнить/уточнить запись про KV-хранилище при расхождении с реализацией.

## 8. Критерии приёмки
- [ ] PUT→GET возвращает идентичный JSON; перезапись целиком, без merge.
- [ ] Различение 404 «нет профиля» vs 404 `NO_DATA` «нет данных» на GET/DELETE.
- [ ] >256 КБ → 400 `VALUE_TOO_LARGE`; ровно лимит — проходит.
- [ ] Удаление профиля каскадно чистит запись; FK в схеме, pragma включён.
- [ ] Без токена 401, не-localhost 403; в логах нет содержимого value.
- [ ] Версия уже 1.7.2 во всех местах (манифесты, lock-корни, `TS.md`) — не менять; `git diff --check` чист; unit+integration зелёные.

## 9. Риски и запреты
- Не добавлять LIST/поиск по содержимому — скоп зафиксирован.
- Не класть value в логи/ответы листинга/бэкап-отчёты; бэкап-логика (`src/backup/index.js`) не меняется.
- Не менять `express.json limit`, `authMiddleware`, поведение `internal.js`/`internal-runs.js`.
- Размер считать в байтах UTF-8, а не в символах (`Buffer.byteLength`, не `String.length`).
