# API Reference

REST API для управления антидетект-браузером. Все запросы требуют заголовок авторизации.

## Авторизация

```http
Authorization: Bearer <token>
```

Токен авторизации постоянный и хранится в SQLite (`system_config.api_token`):

- при первом запуске генерируется криптографически стойким способом и сохраняется в БД;
- при последующих запусках используется сохранённое значение, новая генерация не выполняется;
- при ручном запуске backend приоритет имеют `--api-token=` и env-переменная `API_TOKEN`; такие значения не сохраняются в БД и не перезаписывают постоянный токен.

Ротация токена выполняется пользователем через GUI (Settings → «Сгенерировать API-токен заново») или через `POST /api/settings/api-token/regenerate` (см. ниже). После ротации:

- новое значение действует немедленно для REST и WebSocket;
- все активные WebSocket-соединения закрываются (close code 4401);
- старый токен больше не принимается (REST и WebSocket).

Токен не логируется и не включается в диагностические payloads.

---

## Health Check

### GET /health

Проверка работоспособности сервера.

**Ответ:**
```json
{
  "status": "ok"
}
```

---

## Информация о профиле (public loopback)

### GET /profile-info/:profileId

Публичный локальный HTML endpoint (без авторизации, только loopback). При запуске
профиля в браузере открывается новая вкладка с URL
`http://127.0.0.1:<port>/profile-info/<profileId>` — страница с информацией об
аккаунте. Заголовок вкладки (`<title>`) равен имени аккаунта.

Endpoint получает профиль и связанный прокси из существующих query-объектов и
возвращает HTML только с согласованными полями:

- `name` — имя аккаунта (заголовок вкладки и страницы);
- `email`;
- `wallet_evm_address`;
- `wallet_sol_address`;
- `twitter_username` — как X username;
- `discord_username`;
- `last_ip` прокси (IP прокси);
- `location` прокси (локация прокси).

Отсутствующие значения отображаются единообразным безопасным placeholder
`Не указано`. Все пользовательские значения экранируются перед вставкой в HTML.

Секретные поля не включаются в HTML: `email_password`, `wallet_password`,
`twitter_password`, `twitter_auth_token`, `twitter_email`, `discord_password`,
`discord_token`, `discord_email`, proxy username/password, fingerprint seed.

Ограничения:

- Endpoint без авторизации по согласованию. Даже при binding на `127.0.0.1`
  любой локальный процесс, знающий UUID профиля, может прочитать отображаемые
  данные аккаунта. UUID профиля не считать механизмом авторизации.
- Отдельный rate limiter для `/profile-info/:profileId` не добавляется
  (loopback-only, endpoint вне `/api/`).
- URL информационной вкладки не логируется.

**Ответ (200):** HTML страница, `Content-Type: text/html`
**Ответ (404):** `{ "error": "Профиль не найден" }`

---

## Профили

### POST /api/profiles

Создать новый профиль. Отпечаток генерируется автоматически. **timezone обязателен.**

**Тело запроса:**
```json
{
  "name": "Мой профиль",
  "platform": "windows",
  "timezone": "Europe/Berlin",
  "proxy_id": 1,
  "extensions": ["ext1", "ext2"],
  "tags": ["tag1"],
  "notes": "Заметка",
  "email": "user@example.com",
  "email_password": "secret",
  "twitter_username": "my_twitter",
  "twitter_password": "tw_ secret",
  "twitter_auth_token": "auth_token_123",
  "twitter_email": "tw@example.com",
  "discord_username": "my_discord",
  "discord_password": "dc_secret",
  "discord_token": "dc_token_456",
  "discord_email": "dc@example.com",
  "wallet_evm_address": "0x1234567890abcdef1234567890abcdef12345678",
  "wallet_sol_address": "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890abcd",
  "wallet_password": "my_wallet_pass",
  "profile_path": "C:\\BrowserProfiles\\profile_001"
}
```

**Обязательные поля:** `name`, `platform` (windows | macos | linux)

**Ответ (201):**
```json
{
  "id": "f81d4fae-7dec-11d0-a765-00a0c91e6bf6",
  "number": 1,
  "name": "Мой профиль",
  "proxy_id": 1,
  "fingerprint_seed": "a1b2c3d4-...",
  "platform": "windows",
  "user_agent": "Mozilla/5.0 ...",
  "screen_resolution": "1920x1080",
  "hardware_cores": 8,
  "hardware_memory": 16,
  "extensions": "[\"ext1\",\"ext2\"]",
  "tags": "[\"tag1\"]",
  "notes": "Заметка",
  "timezone": "Asia/Bishkek",
  "email": "user@example.com",
  "email_password": "secret",
  "twitter_username": "my_twitter",
  "twitter_password": "tw_secret",
  "twitter_auth_token": "auth_token_123",
  "twitter_email": "tw@example.com",
  "discord_username": "my_discord",
  "discord_password": "dc_secret",
  "discord_token": "dc_token_456",
  "discord_email": "dc@example.com",
  "wallet_evm_address": "0x1234567890abcdef1234567890abcdef12345678",
  "wallet_sol_address": "AbCdEfGhIjKlMnOpQrStUvWxYz1234567890abcd",
  "wallet_password": "my_wallet_pass",
  "profile_path": "C:\\BrowserProfiles\\profile_001",
  "status": "stopped",
  "created_at": "2024-01-01T00:00:00.000Z",
  "updated_at": "2024-01-01T00:00:00.000Z"
}
```

---

### GET /api/profiles

Получить список всех профилей.

**Ответ (200):** Массив профилей

---

### POST /api/profiles/storage-scan

Запустить фоновый скан размеров папок профилей (корень — настроенная `profiles_dir` или дефолт). Пересчёт запускается только явно; результат кэшируется в памяти Core. Одновременно активен один скан.

**Ответ (202):** `{ "status": "running", "alreadyRunning": false }`

---

### GET /api/profiles/storage-scan

Статус/прогресс/результат скана.

**Ответ (200):**
```json
{
  "status": "idle | running | done | stopped | error",
  "progress": { "done": 3, "total": 200, "bytes": 123456, "files": 9000, "current": "uuid-..." },
  "result": {
    "scannedAt": "2026-11-20T12:00:00.000Z",
    "root": "C:\\...\\profiles",
    "totalBytes": 123456,
    "totalFiles": 9000,
    "stopped": false,
    "entries": [
      { "name": "uuid-...", "path": "...", "bytes": 1000, "files": 50, "profileId": "uuid-...", "profileName": "Account 1" }
    ]
  },
  "error": null,
  "startedAt": "...",
  "finishedAt": "..."
}
```
Каталоги без записи в БД имеют `profileId: null` (используется для поиска папок-сирот).

---

### POST /api/profiles/storage-scan/stop

Остановить скан. Частичный результат сохраняется с `result.stopped: true`.

**Ответ (200):** текущее состояние скана.

---

### POST /api/profiles/clean-cache

Массовая очистка кэшей **группы A** (регенерируемые кэши Chromium: `Default/Cache`, `Default/Code Cache`, `Default/GPUCache`, `Default/DawnGraphiteCache`, `Default/DawnWebGPUCache`, `GrShaderCache`, `ShaderCache`, `GraphiteDawnCache`, `BrowserMetrics`, `Crashpad`). Данные сессий/авторизации (Cookies, Local/Session Storage, IndexedDB, Service Worker, Login Data, расширения, Preferences и т.п.) не трогаются никогда. Фоновая операция с прогрессом и отменой; running/starting профили пропускаются с причиной; ошибка одного профиля не прерывает остальные.

**Тело запроса:** `{ "profileIds": ["uuid-1", "uuid-2"] }` или `{ "all": true }`

**Ответ (202):** `{ "status": "running", "alreadyRunning": false, "total": 2 }`
**Ответ (400):** не указаны profileIds/all, или профили не найдены.

---

### GET /api/profiles/clean-cache

Статус/прогресс/результаты массовой очистки.

**Ответ (200):**
```json
{
  "status": "idle | running | done | stopped | error",
  "progress": { "done": 1, "total": 2 },
  "results": [
    { "profileId": "uuid-1", "name": "Account 1", "status": "cleaned", "freedBytes": 1048576 },
    { "profileId": "uuid-2", "name": "Account 2", "status": "skipped", "reason": "profile_running" }
  ]
}
```

---

### POST /api/profiles/clean-cache/stop

Остановить массовую очистку. Обработанные результаты сохраняются.

**Ответ (200):** текущее состояние операции.

---

### GET /api/profiles/orphans

Список папок-сирот: каталоги в корне профилей без записи в БД и не referenced через `profile_path`. Размеры — из кэша скана статистики (`null`, если скана не было). Symlink-каталоги не показываются.

**Ответ (200):**
```json
{
  "root": "C:\\...\\profiles",
  "orphans": [
    { "name": "uuid-...", "path": "...", "isUuid": true, "mtime": "2026-11-01T...", "bytes": 12345 },
    { "name": "old-junk", "path": "...", "isUuid": false, "mtime": "...", "bytes": null }
  ]
}
```

---

### POST /api/profiles/orphans/delete

Удалить выбранные папки-сироты. Guards: имя — одиночный каталог без traversal/разделителей; только внутри корня; корень не удаляется; каталоги профилей из БД и referenced через `profile_path` отвергаются; symlink/junction отвергаются. Каждый каталог удаляется независимо, отчёт per-name.

**Тело запроса:** `{ "names": ["uuid-...", "old-junk"] }`

**Ответ (200):**
```json
{
  "root": "...",
  "results": [
    { "name": "uuid-...", "deleted": true },
    { "name": "old-junk", "deleted": false, "error": "Каталог referenced через profile_path" }
  ]
}
```
**Ответ (400):** names не указан или пуст.

---

### GET /api/profiles/:id

Получить профиль по ID.

**Ответ (200):** Профиль
**Ответ (404):** `{ "error": "Профиль не найден" }`

---

### PUT /api/profiles/:id

Обновить профиль.

**Тело запроса:**
```json
{
  "name": "Новое имя",
  "proxy_id": 2,
  "extensions": ["new_ext"],
  "tags": ["new_tag"],
  "notes": "Новая заметка",
  "timezone": "Europe/London",
  "email": "new@example.com",
  "email_password": "new_secret",
  "twitter_username": "new_twitter",
  "twitter_auth_token": "new_token",
  "discord_username": "new_discord",
  "wallet_evm_address": "0xabcdef1234567890abcdef1234567890abcdef12",
  "profile_path": "C:\\BrowserProfiles\\profile_001"
}
```

**Fingerprint-набор** (опционально, передаётся целиком одним набором):
```json
{
  "platform": "windows",
  "fingerprint_seed": "46f7702b-c11d-4ab7-b29c-d314472e7e5c",
  "user_agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ...",
  "screen_resolution": "1920x1080",
  "hardware_cores": 8,
  "hardware_memory": 16,
  "fingerprint_platform": "windows"
}
```

Поведение:
- Если передан полный fingerprint-набор (все шесть полей), он сохраняется одним UPDATE без генерации нового fingerprint, даже при смене `platform`. `fingerprint_platform` обязан совпадать с эффективной платформой (`platform`, если передан, иначе текущая платформа профиля); при несовпадении — `400`.
- Если набор не передан и `platform` отличается от сохранённой — backend генерирует новый полный fingerprint для новой платформы (прежнее поведение).
- Если набор не передан и платформа не менялась — fingerprint-поля профиля сохраняются без изменений.
- Передача неполного набора (например, только `user_agent`) отклоняется с `400`.

**Ответ (200):** Обновленный профиль

---

### DELETE /api/profiles/:id

Удалить профиль. Невозможно удалить запущенный профиль.

**Ответ (204):** Успешное удаление
**Ответ (409):** `{ "error": "Невозможно удалить запущенный профиль" }`

---

### POST /api/profiles/:id/regenerate

Перегенерировать отпечаток профиля.

**Ответ (200):** Профиль с новым отпечатком

---

### POST /api/profiles/batch

Массовое создание профилей. Все операции выполняются в одной транзакции (автооткат при ошибке).

**Тело запроса:**
```json
{
  "accounts": [
    { "name": "Profile 1", "platform": "windows" },
    { "name": "Profile 2", "platform": "macos" }
  ]
}
```

**Обязательные поля для каждого элемента:** `name`, `platform`

**Ответ (201):** Массив созданных профилей
```json
[
  { "id": "...", "name": "Profile 1", "number": 1, ... },
  { "id": "...", "name": "Profile 2", "number": 2, ... }
]
```

**Ответ (400):** `{ "error": "Элемент [0] требует name и platform" }`

---

## Прокси

### POST /api/proxies

Добавить прокси.

**Тело запроса:**
```json
{
  "type": "socks5",
  "host": "proxy.example.com",
  "port": 1080,
  "username": "user",
  "password": "pass",
  "proxy_rotation_url": "https://api.proxy.com/rotate"
}
```

**Обязательные поля:** `type`, `host`, `port`

`host` перед сохранением нормализуется: начальные и конечные пробелы удаляются (`trim`), значение приводится к нижнему регистру (`toLowerCase`). В БД сохраняется нормализованный `host`.

Дубликат определяется по нормализованной паре `host:port`. Поля `type`, `username`, `password` и `proxy_rotation_url` не входят в ключ дубликата.

**Ответ (201):** Созданный прокси (включает поле `location`, определяется при check)

**Ответ (409):** Прокси с таким `host:port` уже существует
```json
{
  "error": "Прокси с таким host:port уже существует"
}
```

---

### POST /api/proxies/import

Массовый импорт прокси.

**Тело запроса:**
```json
{
  "text": "socks5://user:pass@host1:1080\nhttp://host2:8080"
}
```

**Ответ (201):**
```json
{
  "count": 2,
  "duplicate_count": 1,
  "proxies": [...],
  "duplicates": [...]
}
```

Поле `count` — количество созданных прокси, `duplicate_count` — количество пропущенных дубликатов.

К каждому прокси из списка применяется та же нормализация `host` (trim + lowercase), что и при одиночном создании. Дубликат определяется по нормализованной паре `host:port`. Строки, повторяющиеся внутри одного входного списка, отбрасываются по той же последовательной проверке после каждой вставки: `duplicate_count` учитывает и совпадения с уже существующими записями, и повторяющиеся строки списка.

---

### GET /api/proxies

Получить список всех прокси.

**Ответ (200):** Массив прокси

---

### GET /api/proxies/:id

Получить прокси по ID.

---

### PUT /api/proxies/:id

Обновить прокси.

**Тело запроса:**
```json
{
  "host": "new-host.com",
  "port": 9090,
  "is_active": true
}
```

Если поле `host` передано, оно нормализуется (trim + lowercase) перед проверкой и сохранением. Если `host` отсутствует, текущее значение сохраняется без изменений.

Перед обновлением выполняется проверка конфликта по нормализованной паре `host:port` (для полей, фактически переданных в запросе; отсутствующие берутся из текущей записи). При совпадении с другой записью возвращается **409** и запись не изменяется. Обновление записи на её собственный текущий нормализованный `host:port` допустимо.

**Ответ (200):** Обновлённый прокси

**Ответ (409):** Прокси с таким `host:port` уже существует
```json
{
  "error": "Прокси с таким host:port уже существует"
}
```

---

### DELETE /api/proxies/:id

Удалить прокси.

---

### POST /api/proxies/:id/check

Проверить прокси (с автоматической ротацией, если настроена). При успешной проверке определяется и сохраняется location (формат `DE(Germany)`) через ip-api.com.

**Ответ (200):**
```json
{
  "ok": true,
  "ip": "1.2.3.4"
}
```

**Ответ (502):**
```json
{
  "error": "Ошибка ротации",
  "details": "Timeout"
}
```

---

### POST /api/proxies/distribute/preview

Предварительная проверка прокси перед распределением. Запускает **фоновую операцию**
и сразу возвращает `202` — HTTP-запрос не висит на времени проверки. Прогресс и
результат получают опросом статуса (`GET`) и, при необходимости, остановкой
(`POST .../stop`). Назначения профилей не изменяются. Username/password прокси не
возвращаются.

**Тело запроса:**
```json
{
  "mode": "used",
  "id": "3f8c1e2a-9d4b-4c7e-8a1f-2b6d0e5c9a77",
  "profile_ids": ["0b6f7a1c-1f2e-4a3b-9c4d-5e6f7a8b9c0d"],
  "only_without_proxy": true
}
```

**Параметры:**
- `mode` — `used` (уникальные прокси, назначенные хотя бы одному профилю) или
  `all` (все прокси из таблицы, независимо от `is_active`);
- `id` — необязательный UUID операции. Повторный POST с тем же `id` возвращает
  `202` с текущей операцией (идемпотентность). Без `id` идентификатор генерируется;
- `profile_ids` — необязательный список UUID профилей (1..500): целевая группа
  распределения. Без поля — все профили. Несуществующие ID игнорируются;
- `only_without_proxy` — необязательный `true`: в целевую группу попадают только
  профили без прокси. Комбинируется с `profile_ids` (пересечение). Без поля
  фильтра нет.

Проверка выполняется пулом воркеров шириной `proxy_check_parallel`
(`system_config`, 1..10, по умолчанию 5; настраивается в Settings → Automation).
Источник кандидатов фиксируется снапшотом на старте. На процесс одновременно
допустима **одна** активная preview-операция: повторный POST при активной
возвращает `409 ALREADY_RUNNING`. Операция считается активной, пока её воркеры
не завершились: после `stop` статус `stopped` появляется сразу, но воркеры
дописывают летящие проверки (до 10 с) — в это окно новая операция тоже
возвращает `409`.

**Ответ (202):**
```json
{
  "id": "3f8c1e2a-9d4b-4c7e-8a1f-2b6d0e5c9a77",
  "mode": "used",
  "status": "running",
  "stage": "queued",
  "checked_count": 0,
  "working_count": 0,
  "failed_count": 0,
  "profiles_count": 10,
  "profile_ids": null,
  "only_without_proxy": false,
  "working_proxy_ids": [],
  "time_budget_ms": 68000,
  "truncated": false,
  "created_at": "2026-01-01T00:00:00.000Z",
  "completed_at": null,
  "error": null
}
```

**Поля статуса:**
- `status` — `running` | `completed` | `failed` | `stopped`;
- `stage` — `queued` | `checking` | `stop_requested` | `completed` | `stopped` | `failed`;
- `checked_count` — количество проверенных прокси; `working_count` / `failed_count` —
  рабочие и нерабочие (`checked = working + failed`);
- `profiles_count` — число профилей целевой группы распределения (все профили
  либо выборка по `profile_ids`/`only_without_proxy`);
- `profile_ids` — выборка из запроса (`null`, если не задана), `only_without_proxy` —
  флаг фильтра (`false`, если не задан): по ним клиент сверяет, что операция
  относится к его выборке;
- `working_proxy_ids` — числовые ID рабочих прокси (отдаются нарастающе и в финале);
- `time_budget_ms` — суммарный бюджет операции: `ceil(N × 10000 / parallel) + 60000`,
  где N — число кандидатов снапшота;
- `truncated` — `true`, если бюджет исчерпан и результат частичный (статус при этом
  `completed`);
- `created_at` / `completed_at` — ISO-время старта и завершения.

**Ответ (400):** невалидный `mode` или `id`.

**Ответ (409):** активная операция уже есть:
```json
{
  "error": "Проверка прокси уже выполняется",
  "code": "ALREADY_RUNNING",
  "details": { "operation_id": "3f8c1e2a-9d4b-4c7e-8a1f-2b6d0e5c9a77" }
}
```

Проверка отдельных прокси выполняется тем же способом, что и
`POST /api/proxies/:id/check` (rotation → ожидание → check), таймауты 10 с на прокси
не изменены. Ошибка одного прокси (включая ошибку ротации) не прерывает остальные —
такой прокси считается нерабочим. В preview намеренно пропускается определение
таймзоны: обновляются `is_active` и `last_ip`, `location` обновляется при одиночной
проверке `POST /api/proxies/:id/check`. Credentials прокси не возвращаются и не
логируются.

---

### GET /api/proxies/distribute/preview

Список операций проверки процесса (активные и завершённые).

**Ответ (200):** массив объектов операции (поля — как в `POST`, см. выше).

Операции живут в памяти процесса Core: после перезапуска Core они сбрасываются,
восстановление из журнала не выполняется.

---

### GET /api/proxies/distribute/preview/:id

Статус операции проверки. `working_proxy_ids` отдаётся нарастающе в процессе и
финально по завершении.

**Ответ (200):** объект операции.

**Ответ (404):** операция не найдена (в т.ч. после перезапуска Core).

---

### POST /api/proxies/distribute/preview/:id/stop

Остановка операции. Воркеры прекращают брать новые прокси, уже летящая проверка не
прерывается насильно (дожидается своего таймаута). Статус операции становится
`stopped` сразу, `stage` — `stop_requested`; по завершении дренажа `completed_at`
фиксируется, а финальный `stage` — `stopped`. `working_proxy_ids` — частичный
список; по нему можно выполнять `POST /distribute`.

**Ответ (200):** операция со `status: "stopped"`.

**Ответ (404):** операция не найдена.

**Ответ (409):** операция уже завершена.

---

### POST /api/proxies/distribute

Подтверждённое распределение рабочих прокси по целевой группе профилей (все профили
либо выборка по `profile_ids`/`only_without_proxy`). Повторной сетевой
проверки не выполняет. Обновляет только `profiles.proxy_id` в одной SQLite-транзакции.
Не возвращает username/password прокси.

**Тело запроса:**
```json
{
  "mode": "used",
  "working_proxy_ids": [1, 2, 3, 4],
  "profile_ids": ["0b6f7a1c-1f2e-4a3b-9c4d-5e6f7a8b9c0d"],
  "only_without_proxy": true
}
```

**Параметры:**
- `mode` — тот же режим, что и в preview;
- `working_proxy_ids` — ID рабочих прокси из ответа preview;
- `profile_ids` — необязательный список UUID профилей (1..500): распределение
  затрагивает только эти аккаунты. Без поля — все профили. Несуществующие ID
  игнорируются;
- `only_without_proxy` — необязательный `true`: затрагиваются только профили
  без прокси (профили с прокси не переписываются). Комбинируется с `profile_ids`.

Backend повторно валидирует, что все переданные ID принадлежат допустимому источнику
выбранного режима; при несоответствии операция отклоняется без изменений.

**Логика распределения:** аккаунты обрабатываются в стабильном порядке (`profiles.number`);
для каждого выбирается случайный прокси из оставшихся в текущем цикле; когда рабочие
прокси заканчиваются, список полностью восстанавливается (цикл повторяется). В рамках
одного цикла прокси не повторяются.

**Ответ (200):**
```json
{
  "assigned_profiles": 10,
  "used_proxies": 4
}
```

**Ответ (400):**
- `working_proxy_ids` содержит прокси вне допустимого источника для выбранного режима;
- `working_proxy_ids` пуст — «Нет рабочих прокси для распределения»; назначения не меняются;
- задан фильтр (`profile_ids` и/или `only_without_proxy`), но под него не подошёл
  ни один профиль — «Нет аккаунтов для распределения под выбранный фильтр»;
  назначения не меняются. Без фильтров пустая группа профилей не является ошибкой
  (`assigned_profiles: 0`).

---

### GET /api/proxies/:id/timezone

Определить таймзону по IP-адресу прокси. Требуется предварительная проверка прокси.

**Ответ (200):**
```json
{
  "timezone": "Europe/Berlin"
}
```

**Ответ (500):**
```json
{
  "error": "IP прокси не определён. Сначала выполните проверку прокси.",
  "code": "BAD_GATEWAY"
}
```

---

## Куки

> Таблица `cookies` — очередь одноразового импорта. Импортированные cookies
> применяются после запуска браузера через CDP `Network.setCookies`; после
> подтверждения применения через `Network.getAllCookies` запись удаляется из
> очереди. Уже применённые cookies находятся только в нативном хранилище
> Chromium и в таблицу не возвращаются. Файл `<user-data-dir>/Default/Cookies`
> напрямую не читается и не перезаписывается.

### GET /api/cookies/:profileId

Получить куки профиля (оставшиеся в очереди импорта).

**Ответ (200):** Массив куки

---

### POST /api/cookies/:profileId/import

Импортировать куки в очередь одноразового импорта.

**Тело запроса:**
```json
{
  "format": "json",
  "content": "[{\"name\":\"session\",\"value\":\"abc123\",\"domain\":\".example.com\"}]"
}
```

**Форматы:** `json`, `netscape`

**Ответ (200):**
```json
{
  "count": 1
}
```

---

### GET /api/cookies/:profileId/export?format=json

Экспортировать куки. Для запущенного профиля возвращаются актуальные cookies
через CDP `Network.getAllCookies`; для остановленного — только оставшиеся в
очереди записи (пустая очередь → `[]`).

**Параметры:** `format` (json | netscape)

**Ответ (200):** Массив куки или текст в формате Netscape

---

### DELETE /api/cookies/:profileId

Удалить все куки профиля (очистить очередь импорта).

---

## Управление браузером

### POST /api/browser/:id/start

Запустить браузер. Автоматически проверяет прокси (если привязан). Браузер запускается с антидетект-аргументами: `--fingerprint-timezone` (timezone из GeoIP прокси, фоллбэк — профиль), `--lang=en-US`, `--no-first-run`, `--no-default-browser-check`, `--disable-session-crashed-bubble`. При ошибке `ERR_ADDRESS_IN_USE` автоматически повторяет запуск до 3 раз.

**Тело запроса (опционально):**
```json
{
  "run_id": "run-123"
}
```

`run_id` — идентификатор automation-run. Если передан, этапы загрузки расширений через CDP (`browser_connection`, `cdp_extension_loading`) и отдельные ошибки записываются в связанный run-лог (`logs/runs/<run_id>/<profile>.log`). Без `run_id` те же этапы не дублируются в run-лог (ручной запуск профиля). Не содержит секретов.

Передавать `run_id` должен automation-клиент.

**Автологин кошелька (ручной запуск, без `run_id`):** после запуска браузера и загрузки расширений выполняется preflight по wallet-полям профиля:

- Если непустые одновременно `wallet_evm_address` и `wallet_password` — выполняется существующий Zerion-автологин. Перед логином и после него (включая ошибку) все page-вкладки закрываются, остаётся одна вкладка `about:blank`.
- Если хотя бы одно из полей отсутствует или пустое — автологин не выполняется; вкладки всё равно приводятся к одной `about:blank`.
- Ошибка автологина не останавливает браузер: пишется в профильный лог без пароля, EVM-адреса и URL; запуск возвращает успешное состояние.
- Для automation-запросов с `run_id` ручной автологин не выполняется.
- Пароль, EVM-адрес и URL не логируются.

**Информационная вкладка:** в самом конце запуска (после загрузки расширений и
ручного автологина, перед ответом) открывается вкладка с URL
`http://127.0.0.1:<port>/profile-info/<profileId>`, где `<port>` — фактический
порт сервера MultiManager, принявшего start-запрос (`req.socket.localPort`).
Если после стартовых операций (автологин/нормализация вкладок) в браузере
осталась пустая вкладка `about:blank`, страница открывается в ней
(`Target.attachToTarget` + `Page.navigate`); если пустой вкладки нет
(например, при automation/MM-запуске) — создаётся новый target
(`Target.createTarget`). Страница доступна без авторизации только на loopback
(см. раздел «Информация о профиле»). Ошибка открытия вкладки не останавливает
уже успешный запуск: она логируется безопасно (только `profileId` и категория
ошибки), URL вкладки не логируется.

**Ответ (200):**
```json
{
  "status": "success",
  "profile_id": "f81d4fae-...",
  "pid": 48210,
  "cdp_port": 9331,
  "ws_endpoint": "http://127.0.0.1:9331"
}
```

**Ответ (412):** Прокси недоступен
```json
{
  "error": "Прокси недоступен",
  "details": "Connection refused"
}
```

**Ответ (502):** Ошибка ротации прокси

**Ответ (500):** указанный в настройке `cloakbrowser_path` файл браузера недоступен
```json
{
  "error": "CloakBrowser не найден по указанному пути: <path>. Проверьте настройку пути к браузеру (Settings → Automation) или сбросьте её на автоопределение.",
  "code": "BROWSER_PATH_MISSING"
}
```

---

### POST /api/browser/:id/stop

Остановить браузер. Graceful shutdown через CDP:

1. `Browser.close` на browser-level WebSocket (таймаут 2 сек) — Chromium сам корректно закрывает вкладки и сбрасывает persistent storage (включая WAL-журналы SQLite).
2. Ожидание завершения процесса до 8 секунд.
3. При таймауте — graceful-сигнал: Unix `SIGTERM`, Windows `taskkill /PID <pid> /T` без `/F`.
4. Если процесс не завершился — force kill: Unix `SIGKILL`, Windows `taskkill /PID <pid> /T /F`.

На Windows после `taskkill` без `/F` всегда выдерживается короткое фиксированное ожидание (2–3 сек): Chromium может игнорировать WM_CLOSE, поэтому далее выполняется force kill. Недоступный CDP или ошибка `Browser.close` не блокируют fallback-завершение процесса. Повторный stop/shutdown для одного профиля игнорируется (`stoppingProfiles`).

**Ответ (200):**
```json
{
  "status": "stopped"
}
```

---

### POST /api/browser/shutdown

Массовая остановка всех запущенных браузеров. Для каждого профиля выполняется graceful shutdown через CDP: `Browser.close` → ожидание завершения процесса → graceful-сигнал (`SIGTERM` / `taskkill /T`) → force kill (`SIGKILL` / `taskkill /T /F`).

**Ответ (200):**
```json
{
  "stopped": 3
}
```

---

### GET /api/browser/:id/status

Получить статус браузера.

**Ответ (200):**
```json
{
  "id": "f81d4fae-...",
  "status": "running",
  "pid": 48210
}
```

---

### GET /api/browser/profile-windows

Получить список привязок профилей к окнам.

**Ответ (200):**
```json
[
  {
    "profileId": "f81d4fae-...",
    "pid": 48210,
    "handle": "12345"
  }
]
```

---

### POST /api/browser/:id/clean

Очистить кэши профиля (группа A — тот же список, что у массовой очистки `/api/profiles/clean-cache`). Доступно только для остановленных профилей. Данные сессий/авторизации не трогаются.

**Ответ (200):**
```json
{
  "status": "cleaned",
  "freedBytes": 1048576
}
```

**Ответ (409):**
```json
{
  "error": "Невозможно очистить кэш запущенного профиля"
}
```

---

### POST /api/browser/:id/type

Human-like ввод текста через CDP. Имитирует реальный ввод с задержками 50–150 мс и 3% опечаток с Backspace.

**Тело запроса:**
```json
{
  "text": "Привет, мир!"
}
```

**Обязательные поля:** `text`

**Ответ (200):**
```json
{
  "status": "success"
}
```

**Ответ (400):** `{ "error": "Поле text обязательно" }`
**Ответ (404):** `{ "error": "Профиль не найден" }`
**Ответ (409):** `{ "error": "Профиль не запущен" }`
**Ответ (502):** `{ "error": "CDP порт не найден" }`

---

### POST /api/browser/:id/zerion-login

Автоматическая авторизация в Zerion. Runtime ID расширения определяется через `computeRuntimeId`/`resolveRuntimeId` из `profile.extensions` (приоритет `Secure Preferences` по точному совпадению пути, затем `manifest.key`).

**Тело запроса:**
```json
{
  "password": "zerion_password"
}
```

**Ответ (200):**
```json
{
  "status": "success"
}
```

**Ответ (404):** `{ "error": "Профиль не найден" }`
**Ответ (409):** `{ "error": "Профиль не запущен" }`
**Ответ (502):** `{ "error": "CDP порт не найден" }`

---

## Multi-Control (Синхронизация окон) — v0.17.0

Система синхронизации ввода из master окна во все slave окна через CDP (Chrome DevTools Protocol).

### WebSocket Authentication (v1.4.0)

WebSocket `/ws` требует аутентификации. Подключение с невалидным токеном отклоняется (close code 4401).

**Формат подключения:**
```
ws://127.0.0.1:{PORT}/ws?token={API_TOKEN}
```

**Архитектура:**
- **Захват ввода (DOM)**: CDP binding `Runtime.addBinding('__MM_SYNC_BIND__')` инжектируется в master page через `SYNC_EVENT_SCRIPT`. DOM events (mousemove, mousedown, mouseup, wheel [только диагностика], click) + authoritative `scroll` (абсолютные `window.scrollX/scrollY` из `window.scroll` listener, коалесцирование) + `visibilitychange` → `window.__MM_SYNC_BIND__(JSON)` → `cdpManager.onEvent` → `inputCapture.injectFromCdp()` → `controller`
- **Native hooks (OS-level)**: C++ addon `WH_KEYBOARD_LL` перехватывает ВСЕ клавиши на уровне ОС, включая browser shortcuts (Ctrl+T, Ctrl+W). HTTP POST → `/api/multi-control/os-keyboard` → `controller.onKeyDown/onKeyUp`
- **Broadcast**: `controller` → `_getSlaveSession(slaveId)` → CDP `Input.dispatch*` / `Input.dispatchKeyEvent` / `Input.insertText` → slave окна
- **Mouse smoothing**: MouseSmoother (ghost-cursor `path()`: кубическая Безье + Fitts's Law + overshoot) + `setTimeout` dispatch loop + `flush()` перед кликом
- **Scroll**: Authoritative document scroll мастера из события `window.scroll` (абсолютные `scrollX/scrollY`, без накопления дельт). Применяется в slave через CDP `Runtime.callFunctionOn('window.scrollTo(x, y)')` с `executionContextId` сессии (без `Runtime.evaluate` fallback). Wheel — только диагностика и не запускает скролл
- **Multi-tab**: HTTP `/json` polling каждые 300мс (DevTools endpoint) для обнаружения нативно-открытых вкладок. `Page.addScriptToEvaluateOnNewDocument` для инжекции sync-script в новые вкладки. Tab mapping 1:N через `Map<masterTargetId, Map<slaveId, slaveTargetId>>` + `tabIndex` matrix
- **Активация фокуса**: Цепочка `Target.activateTarget` → `Page.bringToFront` → `DOM.focus` → `body.focus()` для закрепления DOM-фокуса в slave

**Возможности:**
- Синхронизация мыши (клик, движение, скролл) с human-like траекториями
- Синхронизация клавиатуры (нажатия, Enter, стрелки)
- Ввод текста через `Input.insertText` (работает в полях ввода)
- Multi-tab support: новые вкладки в master автоматически захватываются через HTTP `/json` polling
- Навигация sync: master переходит → slave следует (Page.navigate)
- Browser shortcuts: Ctrl+T (нативное открытие, polling подхватывает), Ctrl+W (закрытие slave табов через CDP)
- Native hooks: перехват ВСЕХ клавиш на уровне ОС для browser chrome (адресная строка, tab bar)
- Double dispatch устранён (v0.16.0): CDP-клавиатура удалена, клавиши уходят в slave ровно один раз через native hook

**Ограничения:**
- Events привязаны к DOM — не работают на chrome:// и devtools:// страницах (только native hooks для browser chrome)
- Orphaned native tabs: возможны при race condition между `/json` polling и открытием таба в slave
- Polling latency: до 300мс для обнаружения новых табов
- **Platform Limitation:** Native OS keyboard hooks (WH_KEYBOARD_LL) доступны только на Windows. На macOS/Linux используется CDP-only режим — browser chrome shortcuts (Ctrl+T, Ctrl+W) не перехватываются.

### GET /api/multi-control/status

Получить статус multi-control.

**Ответ (200):**
```json
{
  "active": true,
  "masterId": "f81d4fae-...",
  "slaveCount": 3,
  "slaves": ["uuid-1", "uuid-2", "uuid-3"]
}
```

---

### POST /api/multi-control/start

Запустить multi-control. Устанавливает master-профиль и начинает захват ввода.

**Тело запроса:**
```json
{
  "masterId": "f81d4fae-..."
}
```

**Ответ (200):**
```json
{
  "status": "active",
  "masterId": "f81d4fae-...",
  "mode": "cdp"
}
```

**Ответ (412):** `{ "error": "CDP порт недоступен" }`

---

### POST /api/multi-control/stop

Остановить multi-control. Отвязывает всех slave.

**Ответ (200):**
```json
{
  "status": "stopped"
}
```

---

### POST /api/multi-control/slave/add

Добавить slave-профиль.

**Тело запроса:**
```json
{
  "profileId": "uuid-slave-1"
}
```

**Ответ (200):**
```json
{
  "status": "added",
  "profileId": "uuid-slave-1",
  "slaveCount": 1
}
```

**Ответ (409):** `{ "error": "Multi-control не активен" }`

---

### POST /api/multi-control/slave/remove

Удалить slave-профиль.

**Тело запроса:**
```json
{
  "profileId": "uuid-slave-1"
}
```

**Ответ (200):**
```json
{
  "status": "removed",
  "profileId": "uuid-slave-1"
}
```

---

### POST /api/multi-control/window-position

Установить позицию окна для slave-профиля.

**Тело запроса:**
```json
{
  "profileId": "uuid-slave-1",
  "x": 100,
  "y": 100,
  "width": 800,
  "height": 600
}
```

**Ответ (200):**
```json
{
  "status": "ok"
}
```

---

### GET /api/multi-control/cdp-status

Получить статус CDP подключений.

**Ответ (200):**
```json
{
  "f81d4fae-...": true,
  "uuid-slave-1": true,
  "uuid-slave-2": true
}
```

---

### POST /api/multi-control/os-keyboard

Получить событие клавиатуры от OS-level hook (Electron main process, WH_KEYBOARD_LL C++ addon). 

**Перехватывает ВСЕ клавиши на уровне ОС**, включая:
- Browser shortcuts (Ctrl+T, Ctrl+W, etc.)
- Enter в адресной строке
- Обычные символы при вводе в любом приложении

Это единственный источник событий для ввода в browser chrome (адресная строка, tab bar), поскольку CDP SYNC_EVENT_SCRIPT ловит только DOM-события.

> **Double Dispatch:** При вводе в DOM-элементе страницы (textarea, input), клавиша отправляется в slave дважды — один раз через CDP SYNC_EVENT_SCRIPT и второй раз через этот endpoint.

**Тело запроса:**
```json
{
  "type": "keyDown",
  "key": "l",
  "code": "KeyL",
  "windowsVirtualKeyCode": 76,
  "ctrlKey": true,
  "shiftKey": false,
  "altKey": false,
  "metaKey": false
}
```

**Ответ (200):**
```json
{
  "ok": true
}
```

---

### POST /api/multi-control/focus-windows

Перевести фокус на все окна multi-control (сначала slave, затем master).

**Ответ (200):**
```json
{
  "focused": true
}
```

---

### Авто-передача master (WebSocket)

При закрытии окна master (крестиком браузера или остановкой профиля через MM)
во время активной синхронизации Core автоматически выбирает нового master среди
slave-окон и перезапускает синхронизацию:

- преемник — окно **справа** от закрытого master в том же ряду (пересечение по
  вертикали, ближайшее по x);
- если справа никого — **самое левое окно следующего ряда ниже**;
- если и ниже никого — **самое верхнее-левое** из оставшихся окон;
- если slave-окон не осталось — синхронизация останавливается.

Позиция master кэшируется пока синхронизация активна (WinAPI-перечисление раз в
2 с); без свежего кэша применяется правило верхне-левого окна. Маппинги вкладок
старого master не переносятся: синхронизация полностью перезапускается с новым
master, оставшиеся slave подключаются параллельно (кратковременный перерыв ввода).

Core рассылает всем WS-подписчикам событие:

```json
{
  "type": "multi_control_master_changed",
  "masterId": "uuid-нового-master",
  "previousMasterId": "uuid-закрытого-master"
}
```

`masterId: null` означает, что синхронизация остановлена (slave не осталось).
GUI обновляет статус синхронизации и показывает сообщение о смене master.

---

## Internal API

### GET /api/internal/profiles?range=001-010

Получить профили по диапазону номеров. Секретные поля (пароли, auth-токены, proxy credentials) не возвращаются.

**Параметры:** `range` — диапазон номеров в формате `NNN-NNN`

**Ответ (200):** Массив профилей (без секретных полей)
```json
[
  {
    "id": "uuid",
    "number": 1,
    "name": "auto_001",
    "email": "user@example.com",
    "twitter_username": "my_twitter",
    "discord_username": "my_discord",
    "wallet_evm_address": "0x...",
    "wallet_sol_address": "...",
    "proxy": {
      "type": "socks5",
      "host": "proxy.example.com",
      "port": 1080,
      "has_auth": true
    }
  }
]
```

**Ответ (400):** `{ "error": "Неверный формат range: 001-010" }`

---

### GET /api/internal/profiles/:id/zerion-extension

Вернуть runtime ID расширения Zerion для конкретного профиля. Runtime ID вычисляется через `resolveRuntimeId()` (приоритет `Default/Secure Preferences` по точному пути, затем `manifest.key`); имя каталога расширения не является runtime ID.

**Параметры:** `:id` — UUID профиля

**Ответ (200):**
```json
{ "id": "abcdefghijklmnopabcdefghijklmnop" }
```

**Ошибки (400):** `{ "error": "Невалидный список расширений в профиле" }`, `{ "error": "Не найдено расширение Zerion в профиле" }`, `{ "error": "Не удалось определить runtime ID расширения Zerion" }`, `{ "error": "Runtime ID расширения Zerion имеет неверный формат" }`

**Ошибка (404):** `{ "error": "Профиль не найден" }`

---

### GET /api/internal/profile-storage

Вернуть фактический каталог, в котором MultiManager хранит стандартные профили.
Приоритет: настройка `profiles_dir` (`system_config`), затем дефолтный каталог с учётом
переменной окружения `MULTIMANAGER_DATA_DIR`.

Требуется заголовок `Authorization: Bearer <token>`.

**Параметры:** нет

**Ответ (200):**
```json
{
  "profiles_dir": "C:\\Users\\user\\AppData\\Roaming\\MultiManager\\profiles"
}
```

Endpoint не принимает параметров и не изменяет состояние; читает только настройку
`profiles_dir`. Каталог не создаётся и не проверяется на существование.

**Ошибка (401):** неверный или отсутствующий Bearer-токен.

**Ошибка (500):** ошибка конфигурации (например, некорректный `MULTIMANAGER_DATA_DIR`).

---

## Расширения

### GET /api/extensions

Получить список установленных расширений.

**Ответ (200):**
```json
[
  {
    "id": "my-extension",
    "name": "My Extension",
    "version": "1.0.0",
    "description": "Extension description",
    "enabled": true,
    "path": "/path/to/extension"
  }
]
```

> **Примечание:** Если в `manifest.json` расширения используются i18n-плейсхолдеры вида `__MSG_appName__`, они автоматически резолвятся через `_locales/<locale>/messages.json`. Локаль выбирается по системе пользователя с fallback на `en`. Если резолв невозможен — возвращается исходное значение из манифеста.

---

### POST /api/extensions

Установить расширение из директории на диске.

**Тело запроса:**
```json
{
  "name": "my-extension",
  "path": "/path/to/unpacked/extension"
}
```

**Ответ (201):** Установленное расширение

---

### DELETE /api/extensions/:id

Удалить расширение.

**Ответ (204):** Успешное удаление

---

### POST /api/extensions/:id/toggle

Переключить активность расширения.

**Ответ (200):**
```json
{
  "id": "my-extension",
  "enabled": true
}
```

---

### POST /api/extensions/:id/assign-all

Назначить расширение всем профилям. ID расширения добавляется в поле `extensions` каждого профиля в БД. Профили, у которых расширение уже назначено, пропускаются.

**Ответ (200):**
```json
{
  "assigned": 5
}
```

`assigned` — количество профилей, которым было назначено расширение.

**Ответ (404):** `{ "error": "Extension not found" }`

---

### POST /api/extensions/from-store

Установить расширение из Chrome Web Store по ссылке или ID.

**Тело запроса:**
```json
{
  "url": "https://chrome.google.com/webstore/detail/extension-name/abcdefghijklmnopqrstuvwxyzabcdef"
}
```

**ID расширения** — 32 символа `[a-z]`, извлекается автоматически из URL.

**Ответ (201):** Установленное расширение

---

### POST /api/extensions/from-zip

Установить расширение из ZIP или CRX архива.

**Тело запроса:**
```json
{
  "name": "my-extension",
  "zipPath": "/path/to/extension.zip"
}
```

Если архив содержит один корневой каталог — он автоматически срезается.
Поддерживаются форматы CRX v2 и CRX v3.

**Ответ (201):** Установленное расширение

---

## Логи

### GET /api/logs

Получить последние записи системного лога (core.log).

**Параметры:** `limit` (по умолчанию 100)

**Ответ (200):** Массив записей лога

---

### GET /api/logs/tail

Получить последние N байт системного лога.

**Параметры:** `bytes` (по умолчанию 10240)

**Ответ (200):**
```json
{
  "content": "...",
  "size": 51200
}
```

---

### GET /api/logs/profile/:profileId

Получить логи конкретного профиля.

**Параметры:** `limit` (по умолчанию 100)

**Ответ (200):** Массив записей лога

---

### GET /api/logs/files

Получить список всех файлов логов.

**Ответ (200):**
```json
[
  {
    "name": "core.log",
    "size": 51200,
    "modified": "2024-01-01T00:00:00.000Z"
  }
]
```

---

## Управление окнами (Window Arranger)

### GET /api/window-arranger/windows

Получить список текущих окон на экране.

**Ответ (200):**
```json
[
  {
    "id": "12345",
    "name": "Мой профиль",
    "profileId": "f81d4fae-...",
    "windowTitle": "Untitled - Chromium",
    "x": 0,
    "y": 0,
    "width": 1920,
    "height": 1080
  }
]
```

Поля окна:

- `id` — HWND окна (идентификатор, используемый операциями `Focus`, `Grid`, `Cascade`);
- `name` — имя профиля из MultiManager при сопоставлении PID окна с запущенным
  профилем (fallback на `id` профиля при пустом имени); при отсутствии
  сопоставления — системный заголовок окна;
- `profileId` — UUID запущенного профиля MultiManager, сопоставленного по PID
  окна; `null`, если сопоставления нет (аддитивное поле, ТЗ-11);
- `windowTitle` — исходный системный заголовок окна Windows (диагностический
  fallback);
- `x`, `y`, `width`, `height` — координаты и размер окна.

---

### POST /api/window-arranger/grid

Расставить все окна в сетку (tile mode).

**Ответ (200):**
```json
{
  "arranged": 4,
  "cols": 2,
  "rows": 2,
  "screen": { "width": 1920, "height": 1080 }
}
```

---

### POST /api/window-arranger/cascade

Расставить окна каскадом (внахлест со смещением 30px).

**Ответ (200):**
```json
{
  "arranged": 4,
  "offset": 30
}
```

---

### POST /api/window-arranger/focus/:windowId

Перевести фокус на указанное окно.

**Ответ (200):**
```json
{
  "focused": "12345"
}
```

---

### POST /api/window-arranger/close-all-tabs

Закрыть все вкладки во всех запущенных (`running`) профилях.

Для каждого профиля сначала создаётся новая вкладка `about:blank`, затем
закрываются исходные page-вкладки (кроме только что созданной). Созданная
вкладка не закрывается. Ошибка одного профиля не останавливает обработку
остальных. URL и ссылки не логируются.

**Ответ (200):**
```json
{
  "total": 2,
  "success": 1,
  "failed": 1,
  "profiles": [
    {
      "profileId": "f81d4fae-...",
      "profileName": "Мой профиль",
      "success": true,
      "closed": 5,
      "kept": 1,
      "errors": []
    },
    {
      "profileId": "f81d4fae-...",
      "profileName": "Другой профиль",
      "success": false,
      "closed": 0,
      "kept": 0,
      "errors": [],
      "error": "CDP port is unavailable for profile ..."
    }
  ]
}
```

Поля:

- `total` — количество обработанных running-профилей;
- `success` / `failed` — количество профилей без ошибок / с ошибкой;
- `profiles[]` — результат по каждому профилю:
  - `profileId`, `profileName` — идентификатор и имя профиля;
  - `success` — завершилась ли операция для профиля без ошибок;
  - `closed` — сколько исходных вкладок закрыто;
  - `kept` — сколько вкладок оставлено (созданная `about:blank`);
  - `errors[]` — частичные ошибки закрытия по отдельным targets
    (`targetId` + `error`);
  - `error` — ошибка профиля целиком (например, недоступен CDP-порт).

---

### POST /api/window-arranger/open-links

Открыть переданные ссылки во всех запущенных (`running`) профилях.

**Тело запроса:**
```json
{
  "links": ["https://example.com/page1", "https://example.com/page2"]
}
```

`links` — массив строк. Пустые строки пропускаются, порядок сохраняется. Для
каждой непустой ссылки и каждого running-профиля создаётся отдельная вкладка.
Обработка продолжается после ошибки отдельной ссылки или профиля. URL не
логируются и не попадают в сообщения об ошибках.

**Ошибки (400):** `links` не является массивом строк — `{ "error": "links must be
an array of strings", "code": "BAD_REQUEST" }`.

**Ответ (200):**
```json
{
  "total": 3,
  "created": 5,
  "failed": 1,
  "profiles": [
    {
      "profileId": "f81d4fae-...",
      "profileName": "Мой профиль",
      "success": true,
      "created": 3,
      "failed": 0,
      "errors": []
    },
    {
      "profileId": "f81d4fae-...",
      "profileName": "Другой профиль",
      "success": false,
      "created": 2,
      "failed": 1,
      "errors": [{ "error": "CDP error" }]
    }
  ]
}
```

Поля:

- `total` — количество непустых ссылок;
- `created` — всего создано вкладок;
- `failed` — всего неуспешных операций;
- `profiles[]` — результат по каждому профилю:
  - `profileId`, `profileName`;
  - `success` — все ссылки профиля обработаны без ошибок;
  - `created` / `failed` — успешно / неуспешно по профилю;
  - `errors[]` — ошибки по отдельным ссылкам (без URL);
  - `error` — ошибка профиля целиком (например, недоступен CDP-порт).

---

## Генератор отпечатков (Fingerprint)

### POST /api/fingerprint/generate

Сгенерировать случайный отпечаток для указанной платформы. Не создаёт профиль.

**Тело запроса:**
```json
{
  "platform": "macos"
}
```

**Обязательные поля:** `platform` (windows | macos | linux)

**Ответ (200):**
```json
{
  "platform": "macos",
  "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)...",
  "screen_resolution": "2560x1600",
  "hardware_cores": 10,
  "hardware_memory": 16,
  "color_depth": 24,
  "webgl_renderer": "Apple GPU",
  "fingerprint_seed": "a1b2c3d4-..."
}
```

---

## Настройки

### POST /api/settings/api-token/regenerate

Перегенерировать постоянный API-токен. Требует Bearer-аутентификации текущим токеном.

Операция атомарно обновляет `system_config.api_token`, меняет активный токен auth middleware, закрывает все активные WebSocket-соединения и уведомляет Electron main process (при запуске под ним).

**Ответ (200):**
```json
{
  "token": "<новый токен>"
}
```

После ротации новый токен действует немедленно; старый токен отклоняется всеми REST-эндпоинтами и WebSocket.

---

### GET /api/settings/automation

Получить настройки автоматизации (пути к директориям скриптов и проектов).

Если пути не настроены в БД, используются дефолтные значения:
- `stAuto0Path`: `~/AI/stAuto0` (на Windows: `C:\Users\<user>\AI\stAuto0`)
- `pythonPath`: `~/AI/stAuto0/venv/Scripts/python.exe` (на Windows)

**Ответ (200):**
```json
{
  "stAuto0Path": "C:\\Automation",
  "pythonPath": "C:\\Python\\python.exe",
  "parallelLimit": 2,
  "proxyCheckParallel": 5,
  "defaultRunParallelLimit": 2,
  "defaultScheduleParallelLimit": 2,
  "defaultScheduleMaxAttempts": 3,
  "defaultRetryParallelLimit": 1,
  "browserStartParallel": 3,
  "taskStartDelayMin": 0,
  "taskStartDelayMax": 0,
  "availableProjects": ["example_project", "another_project", ...],
  "telegramEnabled": false,
  "telegramHasToken": false,
  "telegramChatIds": [],
  "profilesDir": "",
  "profilesDirDefault": "C:\\Users\\user\\AppData\\Roaming\\MultiManager\\profiles",
  "cloakbrowserPath": "",
  "cloakbrowserPathDetected": "C:\\Users\\user\\.cloakbrowser\\chromium-146.0.7680.177\\chrome.exe"
}
```

`proxyCheckParallel` — ширина пула проверки прокси в `POST /api/proxies/distribute/preview`
(`system_config.proxy_check_parallel`, 1..10, по умолчанию 5). Применяется к следующей
операции проверки, запущенную не меняет. Некорректное значение в конфиге откатывается
к дефолту.

`defaultRunParallelLimit`, `defaultScheduleParallelLimit`, `defaultScheduleMaxAttempts` —
дефолты создания новых сущностей (`system_config`): лимит параллельности новых задач
(1..20, по умолчанию 2), новых расписаний (1..20, по умолчанию 2), максимальное число
попыток запуска расписания при сбое (1..5, по умолчанию 3). **Применяются только к новым
сущностям; существующие runs/schedules/scheduled_runs не пересчитываются.** Пустое или
некорректное значение в конфиге откатывается к дефолту.

`defaultRetryParallelLimit` — дефолт для действий Retry failed / Дублировать
(`system_config.default_retry_parallel_limit`, 1..20, по умолчанию 1): лимит параллельности
нового прогона, созданного из существующего (`POST /api/runs/:id/retry`,
`POST /api/runs/:id/duplicate`) без явного `parallel_limit` в теле. **Применяется только к
новым retry/duplicate-прогонам; существующие раны не пересчитываются.** Явный лимит в
запросе приоритетнее. Пустое, некорректное или превышающее 20 значение в конфиге
откатывается к дефолту 1.

`browserStartParallel` — параллелизм массового запуска профилей из GUI
(`system_config.browser_start_parallel`, 1..10, по умолчанию 3). Применяется к кнопке
массового старта выбранных профилей; на automation-runs не влияет (у них свои лимиты).
Некорректное значение в конфиге откатывается к дефолту 3.

`taskStartDelayMin`, `taskStartDelayMax` — случайная задержка старта профилей в
автоматизации (`system_config.task_start_delay_min/max`, целые секунды 0..3600,
по умолчанию 0/0 = выключено). Global pacer очереди executor'а: между стартами
любых двух профилей (все прогоны) выдерживается случайная пауза N1..N2 секунд —
два профиля не стартуют одновременно. На ручной массовый старт из GUI не влияет.

`telegramEnabled`, `telegramHasToken`, `telegramChatIds` — состояние Telegram-уведомлений
(`system_config.telegram_enabled`, `telegram_bot_token`, `telegram_chat_ids`). Сам токен
в ответ **не возвращается** — только признак `telegramHasToken`. `telegramChatIds` —
массив разрешённых chat_id. Подробности настройки и поведения — в `TELEGRAM.md`.
**Без токена модуль выключен: сетевых вызовов нет, Core работает как обычно.**

`profilesDir`, `profilesDirDefault` — настроенная папка профилей (`system_config.profiles_dir`)
и дефолтный корень (`<dataDir>/profiles`). Пустой `profilesDir` = используется дефолт.
`cloakbrowserPath`, `cloakbrowserPathDetected` — настроенный путь к исполняемому файлу
браузера (`system_config.cloakbrowser_path`) и результат автоопределения в `~/.cloakbrowser`
(null, если браузер не найден). Обе настройки хранятся в БД и переживают переустановку
приложения.

---

### PUT /api/settings/automation

Обновить настройки автоматизации (пути, parallelLimit, proxy_check_parallel). Проекты **не синхронизируются** — для синхронизации используйте `POST /api/projects/sync`. Если пути не указаны, используются дефолтные значения (`~/AI/stAuto0` и `~/AI/stAuto0/venv/Scripts/python.exe`).

**Тело запроса:**
```json
{
  "stAuto0Path": "/path/to/automation",
  "pythonPath": "/path/to/python",
  "parallelLimit": 3,
  "proxy_check_parallel": 5,
  "default_run_parallel_limit": 4,
  "default_schedule_parallel_limit": 4,
  "default_schedule_max_attempts": 3,
  "default_retry_parallel_limit": 2,
  "browser_start_parallel": 3,
  "task_start_delay_min": 3,
  "task_start_delay_max": 10,
  "telegram_enabled": true,
  "telegram_bot_token": "123456789:AA...",
  "telegram_chat_ids": ["123456789", "-1001234567890"],
  "profiles_dir": "D:\\MMProfiles",
  "cloakbrowser_path": "D:\\CloakBrowser\\chrome.exe"
}
```

Пути хранения (каждое поле независимо опционально; отсутствие в запросе не затирает
сохранённое значение):

- `profiles_dir` — абсолютный путь без `..`, до 1024 символов; каталог создаётся при
  отсутствии. Пустая строка или `null` — сброс на дефолт. Смена (включая сброс) при
  running/starting профилях запрещена — `409` с `code: 'PROFILES_RUNNING'`. Данные
  профилей автоматически НЕ переносятся в новую папку (перенос — вручную). Значение,
  совпадающее с текущим эффективным корнем, — no-op.
- `cloakbrowser_path` — абсолютный путь к существующему исполняемому файлу браузера
  (chrome.exe), до 1024 символов; иначе `400`. Пустая строка или `null` — сброс на
  автоопределение. Если настроенный файл пропал, запуск профиля завершается ошибкой
  `500 BROWSER_PATH_MISSING` (без отката на автопоиск). Неизменное значение — no-op.

**Ответ (400):** `proxy_check_parallel` вне диапазона 1..10 — значение не сохраняется.
Аналогично `browser_start_parallel` вне 1..10.
`task_start_delay_min`/`task_start_delay_max` — целые 0..3600, min ≤ max (с учётом
сохранённого второго значения при частичном PUT); иначе 400.
Аналогично `default_run_parallel_limit`/`default_schedule_parallel_limit` и
`default_retry_parallel_limit` вне 1..20 и `default_schedule_max_attempts` вне 1..5. Каждое
поле опционально независимо.

Три поля дефолтов создания применяются **только к новым** задачам, расписаниям и попыткам
их запуска; существующие сущности не меняются. `default_retry_parallel_limit` применяется
**только к новым** retry/duplicate-прогонам (Retry failed / Дублировать); существующие раны
не меняются.

Telegram-поля (каждое независимо опционально):
- `telegram_enabled` — `0/1` или boolean; иное значение → `400`.
- `telegram_bot_token` — строка формата `<digits>:<token>` (иначе `400`). Пустая строка
  или `null` удаляют сохранённый токен. Отсутствие поля в запросе сохранённый токен
  **не затирает** (GUI отправляет токен только при вводе нового). Токен не возвращается
  в GET и не пишется в логи.
- `telegram_chat_ids` — массив числовых chat_id (строки или числа; иначе `400`).
  Пустой массив = не отправляем никому.

Изменения настроек Telegram применяются без перезапуска Core.

**Ответ (200):**
```json
{
  "status": "success",
  "syncResult": { "added": 0, "removed": 0, "total": 0 }
}
```

---

## Telegram-мониторинг (ТГ-клиент автоматизации)

Core шлёт в Telegram события автоматизации, если `telegram_enabled=1` и задан токен бота.
Модуль работает на long polling (webhook и входящие порты не используются) и является
**только читателем** событий: поведение шедулера, `execute/dismiss` и broadcast для
WS-GUI не меняются.

**Приходящие события:**

|| Событие | Содержание |
||---------|-----------|
|| Пропущен слот (`missed`) | Название расписания, время слота в локальном времени + inline-кнопки «Выполнить / Отклонить». Один слот — одно сообщение. |
|| Прогон завершён | Имя run, статус (completed/partial/cancelled), цифры success/failed/total. Одно сообщение на прогон: провалы отдельных клеток не приходят (ошибки смотрятся в деталях прогона). |
|| Шедулер упал | Название расписания, слот, ошибка запуска. |

**Кнопки и `callback_data`:**
- `exec:<schedule_id>:<run_id>` — выполняет ту же операцию, что `POST /api/schedules/:sid/runs/:rid/execute`;
- `dismiss:<schedule_id>:<run_id>` — ту же, что `POST /api/schedules/:sid/runs/:rid/dismiss`;
- `trig:<schedule_id>` / `startrun:<run_id>` — первый тап просит подтверждение: ряд кнопок заменяется на `ctrig:<schedule_id>` / `cstartrun:<run_id>` + `cancelconfirm`; подтверждение выполняет запуск, отмена возвращает исходное сообщение `/runs`;
- `dup:<run_id>` / `retry:<run_id>` — создают прогон (дубль / только неуспешные задачи) и присылают отдельным сообщением подтверждение его запуска: `cstartrun:<новый run_id>` запускает новый прогон, `cancelconfirm` снимает кнопки;
- `cupd` — подтверждение команды `/update`: выполняет `git pull --ff-only` в каталоге `stAuto0_path` (таймаут 120 с, только fast-forward); итог — отдельным сообщением, креды remote URL маскируются; `cancelconfirm` снимает кнопки без действий.

После нажатия кнопки исчезают, к сообщению добавляется итог. Секреты (токены, пароли,
прокси-креды) в тексты и логи не попадают.

**Allowlist:** уведомления, команды и нажатия кнопок обрабатываются только для chat_id
из `telegram_chat_ids`; чужие чаты игнорируются (запись в лог без содержимого).

**Команды бота:** `/runs` — счётчики runs/schedules/missed; `/update` — обновление кода
(`git pull --ff-only`) с подтверждением. Команды доступны только
чатам из allowlist.

---

### GET /api/settings/dataset/switchable

Guard переключения папки данных (датасеты, ТЗ-18): можно ли сейчас сменить активный
датасет (переключение перезапускает ядро на другой папке данных). GUI вызывает эндпоинт
до подтверждения переключения; при отказе показывает `error`.

**Ответ (200):** `{ "switchable": true }`
**Ответ (409):** `{ "switchable": false, "error": "<причина>", "code": "PROFILES_RUNNING" | "RUNS_RUNNING" }` — есть запущенные/стартующие профили или активные прогоны.

---

### GET /api/settings/cloakbrowser-version

Получить текущую версию CloakBrowser. Приоритет: (1) ручная настройка, (2) авто-определение из кэша, (3) дефолт.

**Ответ (200):**
```json
{
  "manual": "",
  "detected": "146.0.7680.177",
  "current": "146.0.7680.177",
  "default": "146.0.7680.177"
}
```

### PUT /api/settings/cloakbrowser-version

Установить версию CloakBrowser вручную. Передайте `{"version": ""}` чтобы сбросить на авто-определение.

**Тело запроса:**
```json
{
  "version": "146.0.7680.177"
}
```

**Ответ (200):**
```json
{
  "status": "success",
  "version": "146.0.7680.177"
}
```

---

### GET /api/settings/backups

Список бэкапов БД (`backups/app_*.db`, создаются при каждом старте Core, ротация 7 дней).

**Ответ (200):**
```json
{
  "backups": [
    { "name": "app_20261120_120000.db", "bytes": 123456, "mtime": "2026-11-20T12:00:00.000Z" }
  ]
}
```

---

### POST /api/settings/backups/create

Создать свежий hot-backup текущей БД (better-sqlite3 backup API).

**Ответ (200):** `{ "name": "app_....db", "bytes": 123456, "mtime": "..." }`

---

### POST /api/settings/backups/restore

Подготовить безопасное восстановление БД из файла. Последовательность: валидация кандидата (read-only `integrity_check`, наличие таблиц `profiles`, `system_config`, `projects`, `runs`) → guard (запущенные профили/активные прогоны запрещают восстановление) → safety-бэкап текущей БД → staged-копия + маркер `restore/pending.json`. **Свап выполняется только на следующем старте Core** (до открытия БД); при ошибке — автоматический откат на safety-бэкап. После ответа GUI должен перезапустить Core (IPC `core:restart`).

**Тело запроса:** `{ "filePath": "C:\\path\\to\\backup.db" }` (абсолютный путь)

**Ответ (200):** `{ "status": "staged", "restartRequired": true, "safetyBackup": "C:\\...\\backups\\app_....db" }`
**Ответ (400):** путь не абсолютный / файл не найден / бэкап невалиден (причина в `error`).
**Ответ (409):** есть running/starting профили или активные прогоны.

---

### GET /api/settings/backups/restore-status

Результат последнего восстановления (читается после рестарта Core).

**Ответ (200):**
```json
{
  "result": {
    "status": "restored | failed",
    "at": "2026-11-20T12:05:00.000Z",
    "sourcePath": "...",
    "safetyBackup": "...",
    "error": null,
    "rolledBack": false
  }
}
```
`result: null` — восстановлений не было.

---

## Проекты (Automation Matrix)

### GET /api/projects

Список всех проектов, синхронизированных с БД MM.

**Ответ (200):**
```json
[
  {
    "name": "example_project",
    "display_name": "example_project",
    "module_path": "projects.example_project",
    "class_name": "",
    "is_active": 1,
    "default_config": "{}",
    "created_at": "2026-07-13 12:00:00",
    "updated_at": "2026-07-13 12:00:00"
  }
]
```

---

### POST /api/projects/sync

Синхронизировать доступные проекты автоматизации: добавить новые, обновить существующие и деактивировать удалённые. Используется путь из настройки `stAuto0_path` (по умолчанию `~/AI/stAuto0`).

**Ответ (200):**
```json
{
  "added": 2,
  "removed": 0,
  "total": 5
}
```

---

### GET /api/projects/:name

Получить один проект с его профилями из матрицы.

**Ответ (200):**
```json
{
  "name": "example_project",
  "display_name": "Example Project",
  "is_active": 1,
  "profiles": [
    { "project_name": "example_project", "profile_id": "uuid", "is_enabled": 1 }
  ]
}
```

**Ответ (404):** `{ "error": "Project not found" }`

---

### PUT /api/projects/:name

Обновить настройки проекта (display_name, is_active, default_config, module_path, class_name).

**Тело запроса:**
```json
{
  "display_name": "Example Project",
  "is_active": 1,
  "default_config": "{\"referral_code\": \"ABC\"}"
}
```

**Ответ (200):** Обновлённый объект проекта

**Ответ (404):** `{ "error": "Project not found" }`

---

### DELETE /api/projects/:name

Удалить проект из БД.

**Ответ (204):** Успешное удаление
**Ответ (404):** `{ "error": "Project not found" }`

---

## Матрица (Matrix)

### GET /api/matrix

Вся матрица Проекты×Профили: активные проекты из БД MM, профили и отметки (чекбоксы). Для обновления каталога проектов используйте `POST /api/projects/sync`.

**Ответ (200):**
```json
{
  "projects": [
    {
      "name": "example_project",
      "display_name": "Example Project",
      "is_active": true,
      "allowed_profile_ids": ["uuid1", "uuid2"]
    }
  ],
  "profiles": [
    { "id": "uuid", "number": 1, "name": "auto_001", "status": "stopped" }
  ],
  "matrix": [
    {
      "project_name": "example_project",
      "profile_id": "uuid",
      "is_enabled": 1,
      "config_override": "{}",
      "profile_name": "auto_001",
      "project_display": "Example Project"
    }
  ]
}
```

> `allowed_profile_ids` — список ID профилей, допустимых для проекта (на основе `default_config.accounts` проекта в БД MM). Если `accounts` не указан — доступны все профили.

---

### PUT /api/matrix

Batch-обновление отметок матрицы. Транзакция: все изменения applied атомарно.

**Тело запроса:**
```json
{
  "entries": [
    { "project_name": "example_project", "profile_id": "uuid", "is_enabled": 1 },
    { "project_name": "another_project", "profile_id": "uuid", "is_enabled": 0 }
  ]
}
```

**Ответ (200):**
```json
{
  "updated": 2
}
```

**Ответ (400):** `{ "error": "Each entry requires project_name and profile_id" }`

---

## Запуски (Runs)

### GET /api/runs

Список запусков с пагинацией. Результаты сортируются по `created_at DESC`.

**Параметры:** `?page=1&limit=20`

**Ответ (200):**
```json
{
  "items": [
    {
      "id": "uuid",
      "name": "Run 2026-07-13 12:00",
      "status": "pending",
      "parallel_limit": 2,
      "total_tasks": 5,
      "completed_tasks": 0,
      "success_tasks": 0,
      "failed_tasks": 0,
      "started_at": null,
      "completed_at": null,
      "created_at": "2026-07-13 12:00:00"
    }
  ],
  "total": 1,
  "page": 1,
  "limit": 20
}
```

---

### POST /api/runs

Создать новый run из текущих отмеченных клеток матрицы (`is_enabled=1`).

**Тело запроса:**
```json
{
  "name": "Daily run 2026-07-13",
  "parallel_limit": 3
}
```

Если `name` не указан — генерируется авто: `"Run 2026-07-13 12:00"`.

Необязательный параметр `pairs` — явный список пар «профиль × проект»: если передан,
матрица не читается, задачи создаются строго по списку (используется при редактировании
ранса через матрицу). Структура валидируется: дубликаты и неизвестные ссылки → 400.

**Пример с `pairs`:**
```json
{
  "name": "Daily run 2026-07-13",
  "parallel_limit": 3,
  "pairs": [
    { "profile_id": "uuid", "project_name": "example_project" }
  ]
}
```

**Ответ (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 10,
  "name": "Daily run 2026-07-13"
}
```

**Ответ (400):** `{ "error": "No enabled entries in matrix" }` — без `pairs` и без отмеченных клеток;
ошибка валидации `pairs` — `{ "error": "..." }`.

---

### GET /api/runs/:id

Получить run со всеми run_tasks.

**Ответ (200):**
```json
{
  "id": "uuid",
  "name": "Daily run",
  "status": "running",
  "parallel_limit": 2,
  "total_tasks": 5,
  "completed_tasks": 2,
  "success_tasks": 2,
  "failed_tasks": 0,
  "tasks": [
    {
      "id": 1,
      "run_id": "uuid",
      "project_name": "example_project",
      "profile_id": "uuid",
      "status": "success",
      "exit_code": 0,
      "log_file_path": "logs/runs/uuid/auto_001.log",
      "attempts": 1,
      "started_at": "2026-07-13 12:00:00",
      "completed_at": "2026-07-13 12:05:00"
    }
  ]
}
```

**Ответ (404):** `{ "error": "Run not found" }`

---

### GET /api/runs/:id/export

Экспорт отчёта прогона одним текстовым файлом (`text/plain; charset=utf-8`).
В ответе: шапка (имя, статус, даты, счётчики), таблица задач (профиль, проект, статус,
попытки, текст ошибки) и содержимое всех логов ранса с разделителями
`=== <профиль> (ID <номер>) ===`; отсутствующий файл помечается строкой `[лог отсутствует]`.
Пути к логам читаются только внутри каталога логов ранса (защита от path traversal).

**Ответ (200):** `text/plain` — сводка, `=== TASKS ===`, затем блоки логов.

**Ответ (404):** `{ "error": "Run not found" }`

---

### GET /api/runs/:runId/tasks/:taskId/log

Текст лога задачи для показа в модалке ошибки (когда `error_message` пуст).
Путь к логу берётся из `run_tasks.log_file_path` и валидируется внутри каталога
логов ранса.

**Ответ (200):**
```json
{ "missing": false, "content": "…текст лога…" }
```
Лога нет (нет пути или файла): `{ "missing": true, "content": "" }`.

**Ответ (400):** `{ "error": "Invalid log path" }` — путь вне каталога логов ранса.

**Ответ (404):** `{ "error": "Run not found" }` / `{ "error": "Task not found" }` — нет ранса
или задача не принадлежит этому рансу.

---

### POST /api/runs/:id/start

Запустить выполнение run. Только для `pending` статуса. Запускает RunExecutor, который spawn'ит Python-процессы для каждого профиля с параллельным лимитом.

**Ответ (200):**
```json
{
  "status": "started",
  "run_id": "uuid"
}
```

**Ответ (400):** `{ "error": "Only pending runs can be started" }`
**Ответ (404):** `{ "error": "Run not found" }`

---

### POST /api/runs/:id/cancel

Отменить выполнение run. Для каждого профиля с уже запущенным Python-процессом сначала инициируется остановка браузера через MultiManager lifecycle (`POST /api/browser/:id/stop` — CDP graceful shutdown), затем Python-процесс принудительно завершается. Повторная остановка одного профиля (одновременные запросы остановки) не создаёт второй shutdown-flow — защита `stoppingProfiles`. Помечает все running/pending задачи как `failed`, устанавливает статус run = `cancelled`.

**Ответ (200):**
```json
{
  "status": "cancelled",
  "run_id": "uuid"
}
```

**Ответ (404):** `{ "error": "Run not found" }`

---

### POST /api/runs/:id/retry

Создать новый `pending` run из невыполненных задач исходного run. Копируются только задачи со статусом `!= 'success'` (pending, running, failed). Новый run готов к запуску, не наследуя результаты выполнения. Доступен для любого статуса исходного run.

**Тело запроса:**
```json
{
  "name": "Новое имя",
  "parallel_limit": 1
}
```

- `name` — опционально, до 200 символов; пустая строка после `trim()` заменяется на авто-имя `Run YYYY-MM-DD HH:mm` по времени сервера.
- `parallel_limit` — опционально, `1..50`; по умолчанию `1` если не передан.

Все новые `run_tasks` получают `status='pending'` и пустые `exit_code`, `log_file_path`, `attempts`, `error_message`, `started_at`, `completed_at`. Создание run и копирование задач выполняется атомарно в транзакции.

**Ответ (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 5,
  "name": "Run 2026-08-22 12:00",
  "parallel_limit": 1
}
```

**Ответ (400):** `{ "error": "No tasks to retry: all tasks succeeded or source run has no tasks" }` — у исходного run нет задач с `status != 'success'`
**Ответ (404):** `{ "error": "Run not found" }`
**Ответ (500):** `{ "error": "Internal server error" }` — ошибка БД, частично созданных данных не остаётся

---

### POST /api/runs/:id/duplicate

Создать полный дубликат run. Копируются все задачи исходного run независимо от статуса. Новый `pending` run готов к запуску.

**Тело запроса:**
```json
{
  "name": "Новое имя",
  "parallel_limit": 1
}
```

Параметры и атомарность аналогичны `retry`.

**Ответ (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 10,
  "name": "Run 2026-08-22 12:00",
  "parallel_limit": 1
}
```

**Ответ (400):** `{ "error": "Source run has no tasks to duplicate" }` — у исходного run нет задач
**Ответ (404):** `{ "error": "Run not found" }`
**Ответ (500):** `{ "error": "Internal server error" }`

---

## Internal API (Callback от stAuto0)

### POST /api/internal/runs/:id/task-status

Callback endpoint для stAuto0. Обновляет статус одной клетки (project + profile) внутри run. Доступен только с localhost. Аутентифицируется тем же Bearer-токеном.

**Тело запроса:**
```json
{
  "project_name": "example_project",
  "profile_name": "auto_001",
  "status": "success",
  "attempts": 2
}
```

**Статусы:** `success`, `failed`, `running`

**Логика:**
- Находит `run_task` по `run_id + project_name + profile_name (→ profile_id)`
- Обновляет `status`, `exit_code`, `attempts`, `completed_at`
- Инкрементирует счётчики run (`completed_tasks`, `success_tasks`/`failed_tasks`)
- Если все задачи завершены → run.status = `completed` (или `partial` при наличии ошибок)

**Ответ (200):**
```json
{
  "ok": true
}
```

**Ответ (400):** `{ "error": "project_name, profile_name and status are required" }`
**Ответ (404):** `{ "error": "Run not found" }` / `{ "error": "Task not found" }`
**Ответ (403):** `{ "error": "Only localhost allowed" }`

---

## Internal API (KV-хранилище stAuto0)

Эндпоинты для stAuto0: произвольный JSON на профиль. MM хранит и отдаёт значение как есть, не интерпретируя его; разбор делает stAuto0. Одна запись на профиль, лимит 256 КБ. Список всех записей не предусмотрен. Все маршруты доступны только с localhost и требуют тот же Bearer-токен. Сид-фразы и секреты в `value` писать не нужно — MM содержимое не интерпретирует и не проверяет.

### GET /api/internal/profile-data/:profileId

Вернуть сохранённое значение профиля.

**Параметры:** `:profileId` — UUID профиля

**Ответ (200):**
```json
{
  "profile_id": "uuid",
  "value": { "any": "json" },
  "updated_at": "2026-10-12 10:00:00"
}
```

**Ответ (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }` — профиля нет; `{ "error": "Данные профиля не найдены", "code": "NO_DATA" }` — профиль есть, данных ещё не писали.

### PUT /api/internal/profile-data/:profileId

Сохранить (перезаписать целиком) значение профиля. Merge/patch не выполняется — новое значение заменяет прежнее полностью.

**Тело запроса:** `{ "value": <любой JSON> }` — сериализованный размер не более 262144 байт (256 КБ)

**Ответ (200):** `{ "profile_id": "uuid", "updated_at": "2026-10-12 10:00:00" }` — само `value` в ответе не возвращается

**Ответ (400):** `{ "error": "Ошибка валидации тела", ... }` — `value` отсутствует или несериализуемо; `{ "error": "Размер value (N байт) превышает лимит 262144 байт", "code": "VALUE_TOO_LARGE", "details": { "size": N, "limit": 262144 } }` — превышение лимита.
**Ответ (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }`

### DELETE /api/internal/profile-data/:profileId

Удалить значение профиля.

**Ответ (204):** нет тела
**Ответ (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }`; `{ "error": "Данные профиля не найдены", "code": "NO_DATA" }` — данных нет.

---

## Пакетная настройка аккаунтов

Все маршруты требуют `Authorization: Bearer <token>`. Сид-фразы и пароль настройки не должны попадать в ответы и логи MM. Пароль передаётся в теле запроса создания; поле `password` исключается из возвращаемого состояния.

### POST /api/account-setup

Запускает асинхронную операцию. Ответ `202` содержит объект операции. Необязательный `id` — UUID; повторный валидный запрос с тем же ID возвращает прежнюю операцию, пока она присутствует в текущем процессе, без повторного запуска.

| Поле | create | distribute |
|------|--------|------------|
| `mode` | Обязательное: `"create"` | Обязательное: `"distribute"` |
| `id` | Необязательный UUID | Необязательный UUID |
| `count` | Целое, 1–500 | — |
| `start_number` | Необязательное целое ≥ 1 | — |
| `timezone` | Строка, 1–100 символов | — |
| `extension_id` | Строка, 1–200 символов; расширение должно существовать и быть включено | — |
| `password` | Строка, 1–500 символов | — |
| `assign_emails` | Boolean, по умолчанию `true` | — |
| `profile_ids` | — | Необязательный массив из 1–500 UUID |

Создание предназначено для последовательных профилей `auto_NNN` с заданным часовым поясом, включённым Zerion, общим паролем кошелька и публичными EVM/Solana-адресами. В MM заполняются `name`, `timezone`, `extensions`, `wallet_password`, `wallet_evm_address`, `wallet_sol_address`; при включённом назначении доступной почты — `email`. Отсутствие доступной почты не означает, что профиль не создан: проверяйте результат по аккаунту.

Распределение не создаёт профили: заполняется `email` выбранных профилей с пустой почтой; без `profile_ids` обрабатываются профили с пустым email. Заполненная почта не перезаписывается. MM проверяет уникальность адреса после нормализации; повторное назначение того же адреса тому же профилю идемпотентно. Назначение email не изменяет `email_password`, кошельки или соцсети.

Начальное состояние содержит `id`, `mode`, `status: "running"`, `stage: "queued"`, пустые `accounts` и `skipped_emails`, `created_at` (ISO timestamp). При завершении добавляется `completed_at`.

Ошибки: `400` — неверное тело, недоступные настройки запуска/Python, неинициализированный токен Core или отсутствующее/выключенное расширение. Ошибка после принятия операции отображается в её состоянии, а не меняет уже выданный `202`.

### GET /api/account-setup

Ответ `200` — массив известных текущему процессу операций (в том числе завершённых); при отсутствии операций — `[]`.

### GET /api/account-setup/:id

Ответ `200` — объект операции. `404` — операция неизвестна. Список и получение по ID читают память процесса MM; после перезапуска прежние операции через эти маршруты недоступны.

GUI использует `status`, `stage`, необязательный `error`, список `accounts` (имя `name`, этап `stage`, при наличии `email` или `error`) и `skipped_emails` (`email`, `reason`, при наличии `owner`). Итоговые статусы, которые обрабатывает GUI: `completed`, `partial`, `failed`, `stopped`. Ответ `202` не означает успешного завершения всех аккаунтов.

### POST /api/account-setup/:id/stop

Тело не требуется. Ответ `200` — текущее состояние с `stop_requested: true` и `stage: "stop_requested"`. Это подтверждение запроса остановки; фактическое завершение нужно получить через GET. `404` — операция неизвестна; `409` — её статус уже не `running`; `400` — недоступные настройки запуска или некорректный идентификатор при обработке запроса.

Общие ошибки авторизации: `401` — токен отсутствует/неверен, `503` — токен API не инициализирован. Ошибки возвращаются в формате `{error, code?, details?}`.

## Статусы профиля

| Статус | Описание |
|--------|----------|
| `stopped` | Профиль остановлен |
| `starting` | Профиль запускается |
| `running` | Профиль запущен |

---

## Коды ошибок

| Код | Описание |
|-----|----------|
| 200 | Успешный запрос |
| 201 | Ресурс создан |
| 204 | Успешное удаление |
| 400 | Неверный запрос |
| 401 | Не авторизован |
| 404 | Ресурс не найден |
| 409 | Конфликт (запущенный профиль и т.д.) |
| 412 | Прокси недоступен |
| 4401 | WebSocket: невалидный токен (закрытие соединения) |
| 500 | Внутренняя ошибка сервера |
| 502 | Ошибка прокси/ротации / CDP порт не найден |
| 503 | Токен авторизации не инициализирован |

## Расписания (Scheduler) v1.6.0

Все endpoints требуют `Authorization: Bearer <token>` и валидируют `time_of_day` (`HH:MM`, `00:00` ок, `24:00` запрещено) и `days_of_week` (уникальные `0..6`, пустой запрещён). `parallel_limit` хранится в `template run`, не дублируется в `schedules`; `global_parallel_limit` — в `system_config` (1..20, default 2).

### GET /api/schedules

Список расписаний с ближайшим запуском.

**Ответ (200):**
```json
{
  "items": [
    {
      "id": "uuid",
      "name": "Daily 09:00",
      "template_run_id": "uuid",
      "time_of_day": "09:00",
      "days_of_week": [1,2,3,4,5],
      "is_active": true,
      "parallel_limit": 2,
      "total_tasks": 2,
      "next_scheduled_run": { "id": "uuid", "planned_start_at": "2026-08-26T06:00:00.000Z", "status": "scheduled" },
      "created_at": "2026-08-25 12:00:00",
      "updated_at": "2026-08-25 12:00:00"
    }
  ]
}
```

### POST /api/schedules

Создать расписание и `template` run снимком матрицы. Ровно один из `pairs` / `template_run_id`, иначе `400`.

**Тело запроса (pairs):**
```json
{
  "name": "Daily",
  "time_of_day": "09:00",
  "days_of_week": [1,2,3,4,5],
  "is_active": true,
  "parallel_limit": 2,
  "pairs": [{ "project_name": "example_project", "profile_id": "uuid" }]
}
```
**Тело запроса (template):**
```json
{ "name": "From template", "time_of_day": "10:00", "days_of_week": [1], "template_run_id": "uuid" }
```
Пары уникальны, проекты `is_active=1`, профили существуют, иначе `400`. `parallel_limit` 1..20. Создаёт `runs` (`template`) + `run_tasks` одной транзакцией и ближайший `scheduled_runs` (`scheduled`).

**Ответ (201):** расписание как в `GET` (включая `next_scheduled_run`).

**Ошибки:** `400` валидация, `404` проект/профиль/template не найден.

### PUT /api/schedules/:id

Частичное обновление `{name?, time_of_day?, days_of_week?, is_active?, parallel_limit?}`. При изменении `time_of_day`/`days_of_week` у активного расписания старый будущий `scheduled` удаляется и новый вычисляется в одной транзакции; история не меняется. `parallel_limit` обновляет `runs.parallel_limit` шаблона. При `is_active: false` будущие `scheduled` удаляются; при `true` создаётся следующий слот.

Замена задач из матрицы: если тело содержит `pairs`, сервер заменяет набор задач template-run (`project_name` + `profile_id`), не меняя имя, время, дни, активность, лимит и `template_run_id`. Пары валидируются по тем же правилам, что при создании (непустой массив, уникальность, проект существует и активен, профиль существует), иначе `400`. При наличии `scheduled_runs` со статусом `processing` — `409` с `code: 'PROCESSING'`. Замена выполняется одной транзакцией (удаление старых `run_tasks`, вставка новых со статусом `pending`, обновление `runs.total_tasks`); будущие слоты не удаляются и не создаются.

**Ответ (200):** обновлённое расписание (включая `total_tasks`).

### DELETE /api/schedules/:id

Удаляет будущие `scheduled`, переводит исторические `missed→dismissed`, удаляет `template run` и его `run_tasks`, сохраняет `executed/dismissed/failed` и уже созданные обычные runs. Если есть `processing` — `409 Conflict` (`{error, code:'PROCESSING'}`). Нельзя отменять claim.

**Ответ (200):** `{status:'deleted'}`

### GET /api/schedules/missed

Список `missed` runs для модалки.

**Ответ (200):**
```json
{ "items": [{ "id":"uuid","schedule_id":"uuid","planned_start_at":"2026-08-25T06:00:00.000Z","status":"missed","actual_run_id":null,"attempt_count":0,"last_error":null,"last_error_at":null,"next_retry_at":null }] }
```

### POST /api/schedules/:schedule_id/runs/:scheduled_run_id/execute

Ручной «Запустить сейчас» для `missed`. Атомарно `missed→processing`, затем транзакция `processing→executed` + создание `pending` run копией валидных задач шаблона (без `template has no valid tasks` → `failed`). Передача `run` в `RunExecutor` после коммита. `attempt_count` не меняется (только для авто-retry). При ошибке до создания run запись остаётся `missed` с `last_error`/`last_error_at` и возвращается в `409` с `scheduled_run`.

**Ответ (200):** `{scheduled_run, run_id}`  
**Ответ (409):** `{error, code:'INVALID_STATUS'|'INVALID_TEMPLATE', scheduled_run}`

### POST /api/schedules/:schedule_id/runs/:scheduled_run_id/dismiss

`missed→dismissed`.

**Ответ (200):** `{scheduled_run}`  
**Ответ (409):** если не `missed`.

### POST /api/schedules/:id/trigger-now

Ручной внеплановый старт расписания (кнопка «Старт» в списке). Тело пустое. Создаёт `pending` run копией валидных задач шаблона (активный проект + существующий профиль) и передаёт его в executor после коммита; имя и `parallel_limit` — как у шаблонного механизма. Слоты `scheduled_runs` (`scheduled`/`missed`) и `nextRun` расписания не трогаются: ручной run независим от плановых слотов, повторный старт разрешён всегда (каждый раз новый run).

**Ответ (201):** `{run_id, schedule_id}`

**Ошибки:** `404` — расписание или template run не найден; `409 {code:'SCHEDULE_INACTIVE'}` — расписание выключено; `409 {code:'INVALID_TEMPLATE'}` — в шаблоне нет валидных задач (все проекты неактивны/профили удалены).

**Общие ошибки:** `400` валидация, `401` нет токена, `404` нет ресурса/несоответствие `schedule_id`, `409` недопустимый переход или `processing` при удалении. Тело ошибки `{error, code?, scheduled_run?}`. Все endpoint’ы за `authMiddleware`.

**WebSocket `/ws?token=`:** события `scheduled_run_update` и `schedule_update` при каждом переходе state machine, создании/удалении слота, CRUD. GUI после connect/reconnect делает `GET /api/schedules` + `GET /api/schedules/missed` как full sync; отдельного polling нет. Форматы: `scheduled_run_update: {type, scheduled_run:{id,schedule_id,planned_start_at,status,actual_run_id,attempt_count,last_error,last_error_at,next_retry_at}}`, `schedule_update: {type, schedule:{id,name,template_run_id,time_of_day,days_of_week,is_active,parallel_limit,total_tasks,next_scheduled_run}}`.
