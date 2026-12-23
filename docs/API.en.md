# API Reference

REST API for anti-detect browser management. All requests require an authorization header.

## Authentication

```http
Authorization: Bearer <token>
```

Token is generated on first launch or passed via `API_TOKEN` environment variable.

---

## Health Check

### GET /health

Check server health.

**Response:**
```json
{
  "status": "ok"
}
```

---

## Profile Info (public loopback)

### GET /profile-info/:profileId

Public local HTML endpoint (no auth, loopback only). On profile launch a new
tab opens in the browser with URL
`http://127.0.0.1:<port>/profile-info/<profileId>` — a page with account
information. The tab title (`<title>`) equals the account name.

The endpoint reads the profile and its linked proxy from the existing query
objects and returns HTML with only the agreed fields:

- `name` — account name (tab and page title);
- `email`;
- `wallet_evm_address`;
- `wallet_sol_address`;
- `twitter_username` — shown as X username;
- `discord_username`;
- proxy `last_ip` (proxy IP);
- proxy `location` (proxy location).

Missing values are shown with a uniform safe placeholder `Не указано`. All
user values are escaped before being inserted into the HTML.

Secret fields are never included in the HTML: `email_password`,
`wallet_password`, `twitter_password`, `twitter_auth_token`, `twitter_email`,
`discord_password`, `discord_token`, `discord_email`, proxy username/password,
fingerprint seed.

Limitations:

- No auth by agreement. Even when bound to `127.0.0.1`, any local process that
  knows the profile UUID can read the displayed account data. The profile UUID
  must not be treated as an authorization mechanism.
- No dedicated rate limiter for `/profile-info/:profileId` (loopback only, the
  endpoint is outside `/api/`).
- The info tab URL is never logged.

**Response (200):** HTML page, `Content-Type: text/html`
**Response (404):** `{ "error": "Профиль не найден" }`

---

## Profiles

### POST /api/profiles

Create a new profile. Fingerprint is auto-generated. **timezone is required.**

**Request Body:**
```json
{
  "name": "My Profile",
  "platform": "windows",
  "timezone": "Europe/Berlin",
  "proxy_id": 1,
  "extensions": ["ext1", "ext2"],
  "tags": ["tag1"],
  "notes": "Note",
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
  "wallet_password": "my_wallet_pass"
}
```

**Required Fields:** `name`, `platform` (windows | macos | linux)

**Response (201):**
```json
{
  "id": "f81d4fae-7dec-11d0-a765-00a0c91e6bf6",
  "number": 1,
  "name": "My Profile",
  "proxy_id": 1,
  "fingerprint_seed": "a1b2c3d4-...",
  "platform": "windows",
  "user_agent": "Mozilla/5.0 ...",
  "screen_resolution": "1920x1080",
  "hardware_cores": 8,
  "hardware_memory": 16,
  "extensions": "[\"ext1\",\"ext2\"]",
  "tags": "[\"tag1\"]",
  "notes": "Note",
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
  "status": "stopped",
  "created_at": "2024-01-01T00:00:00.000Z",
  "updated_at": "2024-01-01T00:00:00.000Z"
}
```

---

### GET /api/profiles

Get all profiles.

**Response (200):** Array of profiles

---

### POST /api/profiles/storage-scan

Start a background scan of profile folder sizes (root = configured `profiles_dir` or default). Recalculation starts only explicitly; the result is cached in Core memory. One active scan at a time.

**Response (202):** `{ "status": "running", "alreadyRunning": false }`

---

### GET /api/profiles/storage-scan

Scan status/progress/result.

**Response (200):**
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
Directories without a DB record have `profileId: null` (used for orphan-folder detection).

---

### POST /api/profiles/storage-scan/stop

Stop the scan. The partial result is kept with `result.stopped: true`.

**Response (200):** current scan state.

---

### POST /api/profiles/clean-cache

Bulk clean of **group A** caches (regenerable Chromium caches: `Default/Cache`, `Default/Code Cache`, `Default/GPUCache`, `Default/DawnGraphiteCache`, `Default/DawnWebGPUCache`, `GrShaderCache`, `ShaderCache`, `GraphiteDawnCache`, `BrowserMetrics`, `Crashpad`). Session/auth data (Cookies, Local/Session Storage, IndexedDB, Service Worker, Login Data, extensions, Preferences, etc.) is NEVER touched. Background operation with progress and stop; running/starting profiles are skipped with a reason; one profile's error does not stop the others.

**Request body:** `{ "profileIds": ["uuid-1", "uuid-2"] }` or `{ "all": true }`

**Response (202):** `{ "status": "running", "alreadyRunning": false, "total": 2 }`
**Response (400):** profileIds/all missing, or profiles not found.

---

### GET /api/profiles/clean-cache

Bulk clean status/progress/results.

**Response (200):**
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

Stop the bulk clean. Processed results are kept.

**Response (200):** current operation state.

---

### GET /api/profiles/orphans

Orphan folders: directories in the profiles root without a DB record and not referenced via `profile_path`. Sizes come from the statistics scan cache (`null` if no scan). Symlink directories are not listed.

**Response (200):**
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

Delete selected orphan folders. Guards: name must be a single directory without traversal/separators; inside the root only; the root itself is never deleted; directories belonging to DB profiles or referenced via `profile_path` are refused; symlinks/junctions are refused. Each directory is deleted independently, per-name report.

**Request body:** `{ "names": ["uuid-...", "old-junk"] }`

**Response (200):**
```json
{
  "root": "...",
  "results": [
    { "name": "uuid-...", "deleted": true },
    { "name": "old-junk", "deleted": false, "error": "Referenced via profile_path" }
  ]
}
```
**Response (400):** names missing or empty.

---

### GET /api/profiles/:id

Get profile by ID.

**Response (200):** Profile
**Response (404):** `{ "error": "Profile not found" }`

---

### PUT /api/profiles/:id

Update profile.

**Request Body:**
```json
{
  "name": "New Name",
  "proxy_id": 2,
  "extensions": ["new_ext"],
  "tags": ["new_tag"],
  "notes": "New note",
  "timezone": "Europe/London",
  "email": "new@example.com",
  "email_password": "new_secret",
  "twitter_username": "new_twitter",
  "twitter_auth_token": "new_token",
  "discord_username": "new_discord",
  "wallet_evm_address": "0xabcdef1234567890abcdef1234567890abcdef12"
}
```

**Fingerprint set** (optional, must be sent as one complete set):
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

Behavior:
- If a complete fingerprint set (all six fields) is provided, it is saved in a single UPDATE without generating a new fingerprint, even when `platform` changes. `fingerprint_platform` must match the effective platform (`platform` if provided, otherwise the profile's current platform); on mismatch — `400`.
- If no set is provided and `platform` differs from the saved one — the backend generates a new full fingerprint for the new platform (previous behavior).
- If no set is provided and the platform is unchanged — the profile's fingerprint fields are kept unchanged.
- An incomplete set (e.g. only `user_agent`) is rejected with `400`.

**Response (200):** Updated profile

---

### DELETE /api/profiles/:id

Delete profile. Cannot delete a running profile.

**Response (204):** Deleted successfully
**Response (409):** `{ "error": "Cannot delete running profile" }`

---

### POST /api/profiles/:id/regenerate

Regenerate profile fingerprint.

**Response (200):** Profile with new fingerprint

---

### POST /api/profiles/batch

Bulk create profiles. All operations run in a single transaction (auto-rollback on error).

**Request Body:**
```json
{
  "accounts": [
    { "name": "Profile 1", "platform": "windows" },
    { "name": "Profile 2", "platform": "macos" }
  ]
}
```

**Required fields per item:** `name`, `platform`

**Response (201):** Array of created profiles
```json
[
  { "id": "...", "name": "Profile 1", "number": 1, ... },
  { "id": "...", "name": "Profile 2", "number": 2, ... }
]
```

**Response (400):** `{ "error": "Item [0] requires name and platform" }`

---

## Proxies

### POST /api/proxies

Add a proxy.

**Request Body:**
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

**Required Fields:** `type`, `host`, `port`

`host` is normalized before saving: leading/trailing whitespace is removed (`trim`) and the value is converted to lowercase (`toLowerCase`). The normalized `host` is stored in the database.

A duplicate is determined by the normalized `host:port` pair. The `type`, `username`, `password` and `proxy_rotation_url` fields are not part of the duplicate key.

**Response (201):** Created proxy

**Response (409):** A proxy with the same `host:port` already exists
```json
{
  "error": "A proxy with the same host:port already exists"
}
```

---

### POST /api/proxies/import

Bulk import proxies.

**Request Body:**
```json
{
  "text": "socks5://user:pass@host1:1080\nhttp://host2:8080"
}
```

**Response (201):**
```json
{
  "count": 2,
  "duplicate_count": 1,
  "proxies": [...],
  "duplicates": [...]
}
```

`count` — number of newly created proxies, `duplicate_count` — number of skipped duplicates.

The same `host` normalization (trim + lowercase) as in single creation is applied to every proxy in the list. A duplicate is determined by the normalized `host:port` pair. Rows repeated within a single input list are dropped by the same sequential check after each insert: `duplicate_count` covers both matches with existing records and repeated rows of the list.

---

### GET /api/proxies

Get all proxies.

**Response (200):** Array of proxies

---

### GET /api/proxies/:id

Get proxy by ID.

---

### PUT /api/proxies/:id

Update proxy.

**Request Body:**
```json
{
  "host": "new-host.com",
  "port": 9090,
  "is_active": true
}
```

If the `host` field is provided, it is normalized (trim + lowercase) before checking and saving. If `host` is absent, the current value is preserved unchanged.

Before updating, a conflict check is performed against the normalized `host:port` pair (for fields actually provided in the request; missing ones are taken from the current record). If it matches another record, **409** is returned and the record is not modified. Updating a record to its own current normalized `host:port` is allowed.

**Response (200):** Updated proxy

**Response (409):** A proxy with the same `host:port` already exists
```json
{
  "error": "A proxy with the same host:port already exists"
}
```

---

### DELETE /api/proxies/:id

Delete proxy.

---

### POST /api/proxies/:id/check

Check proxy (with auto-rotation if configured).

**Response (200):**
```json
{
  "ok": true,
  "ip": "1.2.3.4"
}
```

**Response (502):**
```json
{
  "error": "Rotation error",
  "details": "Timeout"
}
```

---

### POST /api/proxies/distribute/preview

Pre-check proxies before distribution. Starts a **background operation** and returns
`202` immediately — the HTTP request no longer waits for the checks. Progress and
results are obtained by polling the status (`GET`) and, if needed, stopping it
(`POST .../stop`). Profile assignments are not changed. Proxy username/password are
not returned.

**Request Body:**
```json
{
  "mode": "used",
  "id": "3f8c1e2a-9d4b-4c7e-8a1f-2b6d0e5c9a77",
  "profile_ids": ["0b6f7a1c-1f2e-4a3b-9c4d-5e6f7a8b9c0d"],
  "only_without_proxy": true
}
```

**Parameters:**
- `mode` — `used` (unique proxies assigned to at least one profile) or `all` (all
  proxies from the table, regardless of `is_active`);
- `id` — optional operation UUID. A repeated POST with the same `id` returns `202`
  with the current operation (idempotent). Without `id` an identifier is generated;
- `profile_ids` — optional list of profile UUIDs (1..500): the target group of the
  distribution. Without the field — all profiles. Non-existent IDs are ignored;
- `only_without_proxy` — optional `true`: only profiles without a proxy are in the
  target group. Combines with `profile_ids` (intersection). Without the field there
  is no filter.

Checks run in a worker pool of width `proxy_check_parallel` (`system_config`, 1..10,
default 5; configurable in Settings → Automation). The candidate source is snapshotted
at start. Only **one** active preview operation is allowed per process: a repeated POST
while one is running returns `409 ALREADY_RUNNING`. An operation stays active until its
workers finish: after `stop` the `stopped` status appears immediately, but workers
still finish in-flight checks (up to 10 s) — a new POST in that window also returns
`409`.

**Response (202):**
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

**Status fields:**
- `status` — `running` | `completed` | `failed` | `stopped`;
- `stage` — `queued` | `checking` | `stop_requested` | `completed` | `stopped` | `failed`;
- `checked_count` — number of checked proxies; `working_count` / `failed_count` —
  working and failed (`checked = working + failed`);
- `profiles_count` — number of profiles in the target distribution group (all
  profiles or the `profile_ids`/`only_without_proxy` selection);
- `profile_ids` — the selection from the request (`null` if not set),
  `only_without_proxy` — the filter flag (`false` if not set): the client uses them
  to verify the operation belongs to its selection;
- `working_proxy_ids` — numeric IDs of working proxies (returned incrementally and in
  the final result);
- `time_budget_ms` — total operation budget: `ceil(N × 10000 / parallel) + 60000`,
  where N is the number of snapshot candidates;
- `truncated` — `true` when the budget was exhausted and the result is partial (status
  is still `completed`);
- `created_at` / `completed_at` — ISO start and completion times.

**Response (400):** invalid `mode` or `id`.

**Response (409):** an active operation already exists:
```json
{
  "error": "Проверка прокси уже выполняется",
  "code": "ALREADY_RUNNING",
  "details": { "operation_id": "3f8c1e2a-9d4b-4c7e-8a1f-2b6d0e5c9a77" }
}
```

Each proxy is checked the same way as `POST /api/proxies/:id/check` (rotation → wait →
check); per-proxy 10 s timeouts are unchanged. An error on one proxy (including a
rotation error) does not stop the rest — such proxy is treated as failed. Timezone
lookup is intentionally skipped in preview: `is_active` and `last_ip` are updated,
`location` is updated by the single check `POST /api/proxies/:id/check`. Proxy
credentials are neither returned nor logged.

---

### GET /api/proxies/distribute/preview

List of the process's check operations (active and finished).

**Response (200):** array of operation objects (fields as in `POST` above).

Operations live in the Core process memory: they are reset on Core restart and are not
recovered from a journal.

---

### GET /api/proxies/distribute/preview/:id

Status of a check operation. `working_proxy_ids` is returned incrementally during the
run and finally on completion.

**Response (200):** operation object.

**Response (404):** operation not found (including after a Core restart).

---

### POST /api/proxies/distribute/preview/:id/stop

Stop the operation. Workers stop taking new proxies, an in-flight check is not aborted
(it waits for its own timeout). The operation status becomes `stopped` immediately with
stage `stop_requested`; when the drain finishes, `completed_at` is set and the final
stage becomes `stopped`. `working_proxy_ids` holds the partial list, which can be used
with `POST /distribute`.

**Response (200):** operation with `status: "stopped"`.

**Response (404):** operation not found.

**Response (409):** the operation is already finished.

---

### POST /api/proxies/distribute

Confirmed distribution of working proxies across the target group of profiles (all
profiles or the `profile_ids`/`only_without_proxy` selection). Does not re-check the
network. Updates only `profiles.proxy_id` in a single SQLite transaction. Does not return
proxy username/password.

**Request Body:**
```json
{
  "mode": "used",
  "working_proxy_ids": [1, 2, 3, 4],
  "profile_ids": ["0b6f7a1c-1f2e-4a3b-9c4d-5e6f7a8b9c0d"],
  "only_without_proxy": true
}
```

**Parameters:**
- `mode` — the same mode as in preview;
- `working_proxy_ids` — working proxy IDs from the preview response;
- `profile_ids` — optional list of profile UUIDs (1..500): only these accounts are
  touched. Without the field — all profiles. Non-existent IDs are ignored;
- `only_without_proxy` — optional `true`: only profiles without a proxy are touched
  (profiles with a proxy are not overwritten). Combines with `profile_ids`.

The backend re-validates that all passed IDs belong to the valid source of the selected
mode; on mismatch the operation is rejected without changes.

**Distribution logic:** accounts are processed in a stable order (`profiles.number`); for
each account a random proxy is picked from the remaining ones in the current cycle; when
working proxies run out, the full list is restored (cycle restarts). Within one cycle a
proxy is not repeated.

**Response (200):**
```json
{
  "assigned_profiles": 10,
  "used_proxies": 4
}
```

**Response (400):**
- `working_proxy_ids` contains proxies outside the valid source for the selected mode;
- `working_proxy_ids` is empty — «No working proxies to distribute»; assignments are not changed;
- a filter is set (`profile_ids` and/or `only_without_proxy`) but no profile matches it —
  «No accounts match the selected filter»; assignments are not changed. Without filters
  an empty profile group is not an error (`assigned_profiles: 0`).

---

### GET /api/proxies/:id/timezone

Get timezone by proxy IP address. Requires prior proxy check.

**Response (200):**
```json
{
  "timezone": "Europe/Berlin"
}
```

**Response (500):**
```json
{
  "error": "Proxy IP not determined. Run proxy check first.",
  "code": "BAD_GATEWAY"
}
```

---

## Cookies

### GET /api/cookies/:profileId

Get profile cookies.

**Response (200):** Array of cookies

---

### POST /api/cookies/:profileId/import

Import cookies.

**Request Body:**
```json
{
  "format": "json",
  "content": "[{\"name\":\"session\",\"value\":\"abc123\",\"domain\":\".example.com\"}]"
}
```

**Formats:** `json`, `netscape`

**Response (200):**
```json
{
  "count": 1
}
```

---

### GET /api/cookies/:profileId/export?format=json

Export cookies.

**Parameters:** `format` (json | netscape)

**Response (200):** Array of cookies or Netscape format text

---

### DELETE /api/cookies/:profileId

Delete all profile cookies.

---

## Browser Management

### POST /api/browser/:id/start

Start browser. Automatically checks proxy if assigned. Browser launches with anti-detect args: `--fingerprint-timezone` (timezone from GeoIP proxy, fallback — profile), `--lang=en-US`, `--no-first-run`, `--no-default-browser-check`, `--disable-session-crashed-bubble`. On `ERR_ADDRESS_IN_USE` error, automatically retries up to 3 times.

**Optional request body:**
```json
{
  "run_id": "run-123"
}
```

`run_id` — automation run identifier. When provided, extension loading stages (`browser_connection`, `cdp_extension_loading`) and failures are written to the linked run log (`logs/runs/<run_id>/<profile>.log`). Omitting `run_id` (manual profile launch) keeps those stages out of a run log. Contains no secrets. The automation client must pass it in this body.

**Wallet auto-login (manual launch, no `run_id`):** after the browser starts and extensions load, a wallet-field preflight is performed:

- If `wallet_evm_address` and `wallet_password` are both non-empty, the existing Zerion auto-login runs. Before and after login (including on failure) all page tabs are closed and a single `about:blank` tab remains.
- If at least one wallet field is missing or empty, auto-login is skipped; tabs are still normalized to a single `about:blank`.
- A login error does not stop the browser: it is written to the profile log without the password, EVM address, or URLs; the launch returns a successful state.
- Manual auto-login is never triggered for automation requests that include `run_id`.
- Password, EVM address, and URLs are never logged.

**Info tab:** at the very end of the launch (after extension loading and manual
auto-login, before the response) a tab opens with URL
`http://127.0.0.1:<port>/profile-info/<profileId>`, where `<port>` is the actual
MultiManager server port that accepted the start request
(`req.socket.localPort`). If a blank `about:blank` tab remains after the startup
operations (auto-login / tab normalization), the page opens in that tab
(`Target.attachToTarget` + `Page.navigate`); otherwise a new target is created
(`Target.createTarget`, e.g. for automation/MM launches). The page is accessible
without auth on loopback only (see the "Profile Info" section). A failure to open
the tab does not stop an already successful launch: it is logged safely (only
`profileId` and an error category); the tab URL is never logged.

**Response (200):**
```json
{
  "status": "success",
  "profile_id": "f81d4fae-...",
  "pid": 48210,
  "cdp_port": 9331,
  "ws_endpoint": "http://127.0.0.1:9331"
}
```

**Response (412):** Proxy unavailable
```json
{
  "error": "Proxy unavailable",
  "details": "Connection refused"
}
```

**Response (502):** Proxy rotation error

**Response (500):** the browser file configured in `cloakbrowser_path` is unavailable
```json
{
  "error": "CloakBrowser not found at the configured path: <path>. Check the browser path setting (Settings → Automation) or reset it to auto-detection.",
  "code": "BROWSER_PATH_MISSING"
}
```

---

### POST /api/browser/:id/stop

Stop browser. Graceful shutdown via CDP:

1. `Browser.close` on a browser-level WebSocket (2 s timeout) — Chromium itself closes tabs and flushes persistent storage (including SQLite WAL).
2. Wait for process exit up to 8 seconds.
3. On timeout — graceful signal: Unix `SIGTERM`, Windows `taskkill /PID <pid> /T` without `/F`.
4. If the process is still running — force kill: Unix `SIGKILL`, Windows `taskkill /PID <pid> /T /F`.

On Windows a short fixed wait (2–3 s) is always applied after `taskkill` without `/F`: Chromium may ignore WM_CLOSE, so a force kill follows. Unavailable CDP or a `Browser.close` error does not block the fallback termination. A repeated stop/shutdown for the same profile is ignored (`stoppingProfiles`).

**Response (200):**
```json
{
  "status": "stopped"
}
```

---

### POST /api/browser/shutdown

Mass stop all running browsers. Each profile is stopped via CDP graceful shutdown: `Browser.close` → wait for process exit → graceful signal (`SIGTERM` / `taskkill /T`) → force kill (`SIGKILL` / `taskkill /T /F`).

**Response (200):**
```json
{
  "stopped": 3
}
```

---

### GET /api/browser/:id/status

Get browser status.

**Response (200):**
```json
{
  "id": "f81d4fae-...",
  "status": "running",
  "pid": 48210
}
```

---

### POST /api/browser/:id/clean

Clean profile caches (group A — the same list as the bulk `/api/profiles/clean-cache`). Only available for stopped profiles. Session/auth data is never touched.

**Response (200):**
```json
{
  "status": "cleaned",
  "freedBytes": 1048576
}
```

**Response (409):**
```json
{
  "error": "Cannot clean cache of running profile"
}
```

---

### GET /api/browser/profile-windows

Get list of profile-to-window bindings.

**Response (200):**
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

### POST /api/browser/:id/type

Human-like text input via CDP. Simulates real typing with 50–150 ms delays and 3% typos with Backspace.

**Request Body:**
```json
{
  "text": "Hello, world!"
}
```

**Required fields:** `text`

**Response (200):**
```json
{
  "status": "success"
}
```

**Response (400):** `{ "error": "Text field is required" }`
**Response (404):** `{ "error": "Profile not found" }`
**Response (409):** `{ "error": "Profile is not running" }`
**Response (502):** `{ "error": "CDP port not found" }`

---

### POST /api/browser/:id/zerion-login

Auto-login to Zerion extension (extension ID: `klghhnkeealcohjjanjjdaeeggmfmlpl`).

**Request Body:**
```json
{
  "password": "zerion_password"
}
```

**Response (200):**
```json
{
  "status": "success"
}
```

**Response (404):** `{ "error": "Profile not found" }`
**Response (409):** `{ "error": "Profile is not running" }`
**Response (502):** `{ "error": "CDP port not found" }`

---

## Multi-Control (Window Sync) — v0.17.0

Broadcasts actions from master window to all slave windows via CDP (Chrome DevTools Protocol).

**Architecture:**
- **DOM input capture**: CDP binding `Runtime.addBinding('__MM_SYNC_BIND__')` injected into master page via `SYNC_EVENT_SCRIPT`. DOM events (mousemove, mousedown, mouseup, wheel [diagnostics only], click) + authoritative `scroll` (absolute `window.scrollX/scrollY` from a `window.scroll` listener, coalesced) + `visibilitychange` → `window.__MM_SYNC_BIND__(JSON)` → `cdpManager.onEvent` → `inputCapture.injectFromCdp()` → `controller`
- **Native hooks (OS-level)**: C++ addon `WH_KEYBOARD_LL` intercepts ALL keys at OS level, including browser shortcuts (Ctrl+T, Ctrl+W). HTTP POST → `/api/multi-control/os-keyboard`
- **Mouse smoothing**: MouseSmoother (ghost-cursor `path()`: cubic Bézier + Fitts's Law + overshoot) + `setTimeout` dispatch loop + `flush()` before click
- **Scroll**: Authoritative document scroll of master from the `window.scroll` event (absolute `scrollX/scrollY`, no delta accumulation). Applied in slaves via CDP `Runtime.callFunctionOn('window.scrollTo(x, y)')` with the session `executionContextId` (no `Runtime.evaluate` fallback). Wheel is diagnostics only and does not trigger scroll
- **Multi-tab**: HTTP `/json` polling every 300ms to detect natively opened tabs. Tab mapping 1:N via `Map<masterTargetId, Map<slaveId, slaveTargetId>>` + `tabIndex` matrix
- **Focus activation**: Chain `Target.activateTarget` → `Page.bringToFront` → `DOM.focus` → `body.focus()` for DOM input focus in slaves
- **Double dispatch eliminated**: CDP keyboard removed (v0.16.0), keys are sent to slaves exactly once via the native hook

> **Platform Limitation:** Native OS keyboard hooks (WH_KEYBOARD_LL) are only available on Windows. On macOS/Linux, keyboard synchronization uses CDP-only mode — browser chrome shortcuts (Ctrl+T, Ctrl+W) are not captured.

### GET /api/multi-control/status

Get multi-control status.

**Response (200):**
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

Start multi-control. Sets master profile.

**Request Body:**
```json
{
  "masterId": "f81d4fae-..."
}
```

**Response (200):**
```json
{
  "status": "active",
  "masterId": "f81d4fae-...",
  "mode": "cdp"
}
```

**Response (412):** `{ "error": "CDP port unavailable" }`

---

### POST /api/multi-control/stop

Stop multi-control. Detaches all slaves.

**Response (200):**
```json
{
  "status": "stopped"
}
```

---

### POST /api/multi-control/slave/add

Add slave profile.

**Request Body:**
```json
{
  "profileId": "uuid-slave-1"
}
```

**Response (200):**
```json
{
  "status": "added",
  "profileId": "uuid-slave-1",
  "slaveCount": 1
}
```

**Response (409):** `{ "error": "Multi-control not active" }`

---

### POST /api/multi-control/slave/remove

Remove slave profile.

**Request Body:**
```json
{
  "profileId": "uuid-slave-1"
}
```

**Response (200):**
```json
{
  "status": "removed",
  "profileId": "uuid-slave-1"
}
```

---

### POST /api/multi-control/window-position

Set window position for a slave profile.

**Request Body:**
```json
{
  "profileId": "uuid-slave-1",
  "x": 100,
  "y": 100,
  "width": 800,
  "height": 600
}
```

**Response (200):**
```json
{
  "status": "ok"
}
```

---

### GET /api/multi-control/cdp-status

Get CDP connection status.

**Response (200):**
```json
{
  "f81d4fae-...": true,
  "uuid-slave-1": true,
  "uuid-slave-2": true
}
```

---

### POST /api/multi-control/os-keyboard

Receive keyboard events from OS-level hook (Electron main process, WH_KEYBOARD_LL C++ addon).

Intercepts ALL keys at OS level, including browser shortcuts (Ctrl+T, Ctrl+W, etc.) and address bar input.

> **Double Dispatch:** When typing in a DOM element (textarea, input), the key is sent to slave twice — once via CDP SYNC_EVENT_SCRIPT and once via this endpoint.

**Request Body:**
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

**Response (200):**
```json
{
  "ok": true
}
```

---

### POST /api/multi-control/focus-windows

Focus all multi-control windows (slaves first, then master).

**Response (200):**
```json
{
  "focused": true
}
```

---

### Master auto-promotion (WebSocket)

When the master window is closed (browser close button or profile stop via MM)
during active sync, Core automatically picks a new master among the slave windows
and restarts the sync:

- successor — the window **to the right** of the closed master in the same row
  (vertical overlap, nearest by x);
- if none on the right — the **leftmost window of the next row below**;
- if none below either — the **top-left** of the remaining windows;
- if no slave windows remain — the sync is stopped.

The master position is cached while sync is active (WinAPI enumeration every 2 s);
without a fresh cache the top-left rule applies. The old master's tab mappings are
not transferred: sync fully restarts with the new master and the remaining slaves
are re-added in parallel (brief input interruption).

Core broadcasts to all WS subscribers:

```json
{
  "type": "multi_control_master_changed",
  "masterId": "new-master-uuid",
  "previousMasterId": "closed-master-uuid"
}
```

`masterId: null` means the sync was stopped (no slaves left). The GUI refreshes the
sync status and shows a master-changed message.

---

## Internal API

### GET /api/internal/profiles?range=001-010

Get profiles by number range. Secret fields (passwords, auth tokens, proxy credentials) are not returned.

**Parameters:** `range` — number range in `NNN-NNN` format

**Response (200):** Array of profiles (without secret fields)

**Response (400):** `{ "error": "Invalid range format: 001-010" }`

---

### GET /api/internal/profiles/:id/zerion-extension

Return the runtime ID of the Zerion extension for a specific profile. The runtime ID is computed via `resolveRuntimeId()` (priority: exact path match in `Default/Secure Preferences`, then `manifest.key`); the extension directory name is not the runtime ID.

**Parameters:** `:profileId` — profile UUID

**Response (200):**
```json
{ "id": "abcdefghijklmnopabcdefghijklmnop" }
```

**Errors (400):** `{ "error": "Invalid extension list in the profile" }`, `{ "error": "No Zerion extension found in the profile" }`, `{ "error": "Failed to resolve the Zerion runtime ID" }`, `{ "error": "Zerion runtime ID has an invalid format" }`

**Error (404):** `{ "error": "Profile not found" }`

---

### GET /api/internal/profile-storage

Return the actual directory where MultiManager stores its standard profiles.
Priority: the `profiles_dir` setting (`system_config`), then the default directory honoring
the `MULTIMANAGER_DATA_DIR` environment variable.

Requires the `Authorization: Bearer <token>` header.

**Parameters:** none

**Response (200):**
```json
{
  "profiles_dir": "C:\\Users\\user\\AppData\\Roaming\\MultiManager\\profiles"
}
```

The endpoint accepts no parameters and changes no state; it only reads the `profiles_dir`
setting. The directory is neither created nor checked for existence.

**Error (401):** missing or invalid Bearer token.

**Error (500):** configuration error (for example, an invalid `MULTIMANAGER_DATA_DIR`).

---

## Extensions

### GET /api/extensions

Get list of installed extensions.

**Response (200):**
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

> **Note:** If the extension's `manifest.json` uses i18n placeholders like `__MSG_appName__`, they are automatically resolved via `_locales/<locale>/messages.json`. The locale is chosen based on the system language with a fallback to `en`. If resolution fails, the raw manifest value is returned.

---

### POST /api/extensions

Install an extension from a directory on disk.

**Request Body:**
```json
{
  "name": "my-extension",
  "path": "/path/to/unpacked/extension"
}
```

**Response (201):** Installed extension

---

### DELETE /api/extensions/:id

Delete an extension.

**Response (204):** Deleted successfully

---

### POST /api/extensions/:id/toggle

Toggle extension enabled state.

**Response (200):**
```json
{
  "id": "my-extension",
  "enabled": true
}
```

---

### POST /api/extensions/:id/assign-all

Assign the extension to all profiles. The extension ID is added to the `extensions` field of every profile in the database. Profiles that already have the extension assigned are skipped.

**Response (200):**
```json
{
  "assigned": 5
}
```

`assigned` — number of profiles that were assigned the extension.

**Response (404):** `{ "error": "Extension not found" }`

---

### POST /api/extensions/from-store

Install an extension from Chrome Web Store by URL or ID.

**Request Body:**
```json
{
  "url": "https://chrome.google.com/webstore/detail/extension-name/abcdefghijklmnopqrstuvwxyzabcdef"
}
```

Extension ID is 32 `[a-z]` characters, auto-extracted from the URL.

**Response (201):** Installed extension

---

### POST /api/extensions/from-zip

Install an extension from a ZIP or CRX archive.

**Request Body:**
```json
{
  "name": "my-extension",
  "zipPath": "/path/to/extension.zip"
}
```

If the archive has a single root directory, it is stripped automatically.
Supports CRX v2 and CRX v3 formats.

**Response (201):** Installed extension

---

## Logs

### GET /api/logs

Get recent system log entries (core.log).

**Parameters:** `limit` (default 100)

**Response (200):** Array of log entries

---

### GET /api/logs/tail

Get last N bytes of system log.

**Parameters:** `bytes` (default 10240)

**Response (200):**
```json
{
  "content": "...",
  "size": 51200
}
```

---

### GET /api/logs/profile/:profileId

Get logs for a specific profile.

**Parameters:** `limit` (default 100)

**Response (200):** Array of log entries

---

### GET /api/logs/files

Get list of all log files.

**Response (200):**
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

## Window Arranger

### GET /api/window-arranger/windows

Get list of current windows on screen.

**Response (200):**
```json
[
  {
    "id": "12345",
    "name": "My Profile",
    "profileId": "f81d4fae-...",
    "windowTitle": "Untitled - Chromium",
    "x": 0,
    "y": 0,
    "width": 1920,
    "height": 1080
  }
]
```

Window fields:

- `id` — window HWND (identifier used by `Focus`, `Grid`, and `Cascade`);
- `name` — MultiManager profile name when the window PID matches a running
  profile (falls back to the profile `id` when the name is empty); otherwise
  the system window title;
- `profileId` — UUID of the running MultiManager profile matched by the window
  PID; `null` when there is no match (additive field);
- `windowTitle` — original Windows window title (diagnostic fallback);
- `x`, `y`, `width`, `height` — window position and size.

---

### POST /api/window-arranger/grid

Arrange all windows in a grid (tile mode).

**Response (200):**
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

Arrange windows in cascade (overlapping with 30px offset).

**Response (200):**
```json
{
  "arranged": 4,
  "offset": 30
}
```

---

### POST /api/window-arranger/focus/:windowId

Focus a specific window.

**Response (200):**
```json
{
  "focused": "12345"
}
```

---

### POST /api/window-arranger/close-all-tabs

Close all tabs in every running profile.

For each profile a new `about:blank` tab is created first, then the original
page tabs are closed (except the newly created one). The created tab is never
closed. An error in one profile does not stop the others. URLs and links are
never logged.

**Response (200):**
```json
{
  "total": 2,
  "success": 1,
  "failed": 1,
  "profiles": [
    {
      "profileId": "f81d4fae-...",
      "profileName": "My Profile",
      "success": true,
      "closed": 5,
      "kept": 1,
      "errors": []
    },
    {
      "profileId": "f81d4fae-...",
      "profileName": "Another Profile",
      "success": false,
      "closed": 0,
      "kept": 0,
      "errors": [],
      "error": "CDP port is unavailable for profile ..."
    }
  ]
}
```

Fields:

- `total` — number of processed running profiles;
- `success` / `failed` — profiles without errors / with errors;
- `profiles[]` — per-profile result:
  - `profileId`, `profileName`;
  - `success` — whether the operation finished without errors;
  - `closed` — how many original tabs were closed;
  - `kept` — how many tabs were kept (the created `about:blank`);
  - `errors[]` — partial close errors per target (`targetId` + `error`);
  - `error` — whole-profile error (e.g. CDP port unavailable).

---

### POST /api/window-arranger/open-links

Open the given links in every running profile.

**Request body:**
```json
{
  "links": ["https://example.com/page1", "https://example.com/page2"]
}
```

`links` — an array of strings. Empty strings are skipped, order is preserved. A
separate tab is created for each non-empty link in each running profile. Processing
continues after an individual link or profile error. URLs are never logged and do
not appear in error messages.

**Errors (400):** `links` is not an array of strings — `{ "error": "links must be
an array of strings", "code": "BAD_REQUEST" }`.

**Response (200):**
```json
{
  "total": 3,
  "created": 5,
  "failed": 1,
  "profiles": [
    {
      "profileId": "f81d4fae-...",
      "profileName": "My Profile",
      "success": true,
      "created": 3,
      "failed": 0,
      "errors": []
    },
    {
      "profileId": "f81d4fae-...",
      "profileName": "Another Profile",
      "success": false,
      "created": 2,
      "failed": 1,
      "errors": [{ "error": "CDP error" }]
    }
  ]
}
```

Fields:

- `total` — number of non-empty links;
- `created` — total tabs created;
- `failed` — total failed operations;
- `profiles[]` — per-profile result:
  - `profileId`, `profileName`;
  - `success` — whether all links of the profile were processed without errors;
  - `created` / `failed` — per-profile success / failure;
  - `errors[]` — per-link errors (no URL);
  - `error` — whole-profile error (e.g. CDP port unavailable).

---

## Fingerprint Generator

### POST /api/fingerprint/generate

Generate a random fingerprint for the specified platform. Does not create a profile.

**Request Body:**
```json
{
  "platform": "macos"
}
```

**Required Fields:** `platform` (windows | macos | linux)

**Response (200):**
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

## Settings

### GET /api/settings/automation

Get automation settings (scripts and projects directory paths).

If paths are not configured in the database, default values are used:
- `stAuto0Path`: `~/AI/stAuto0` (on Windows: `C:\Users\<user>\AI\stAuto0`)
- `pythonPath`: `~/AI/stAuto0/venv/Scripts/python.exe` (on Windows)

**Response (200):**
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

`proxyCheckParallel` — worker pool width for `POST /api/proxies/distribute/preview`
(`system_config.proxy_check_parallel`, 1..10, default 5). Applies to the next check
operation; does not change a running one. An invalid value in the config falls back
to the default.

`defaultRunParallelLimit`, `defaultScheduleParallelLimit`, `defaultScheduleMaxAttempts` —
creation defaults (`system_config`): parallel limit for new runs (1..20, default 2), new
schedules (1..20, default 2), and maximum retry attempts for a scheduled run (1..5,
default 3). **Applied to new entities only; existing runs/schedules/scheduled_runs are
not recalculated.** An empty or invalid value in the config falls back to the default.

`defaultRetryParallelLimit` — default for the Retry failed / Duplicate actions
(`system_config.default_retry_parallel_limit`, 1..20, default 1): the parallel limit of a
new run created from an existing one (`POST /api/runs/:id/retry`,
`POST /api/runs/:id/duplicate`) without an explicit `parallel_limit` in the body.
**Applied to new retry/duplicate runs only; existing runs are not recalculated.** An
explicit limit in the request takes precedence. An empty, invalid, or above-20 value in
the config falls back to the default 1.

`browserStartParallel` — bulk profile start parallelism in the GUI
(`system_config.browser_start_parallel`, 1..10, default 3). Applies to the bulk start button
for selected profiles; automation runs are unaffected (they have their own limits).
An invalid config value falls back to the default 3.

`taskStartDelayMin`, `taskStartDelayMax` — random profile start delay in automation
(`system_config.task_start_delay_min/max`, integer seconds 0..3600, default 0/0 = off).
The executor queue's global pacer keeps a random N1..N2 second pause between the starts
of any two profiles (all runs) — two profiles never start simultaneously. The manual
bulk start from the GUI is unaffected.

`telegramEnabled`, `telegramHasToken`, `telegramChatIds` — state of Telegram notifications
(`system_config.telegram_enabled`, `telegram_bot_token`, `telegram_chat_ids`). The token
itself is **not returned** — only the `telegramHasToken` flag. `telegramChatIds` is the
array of allowed chat ids. Setup and behavior details — see `TELEGRAM.md`.
**Without a token the module is disabled: no network calls, Core works as usual.**

`profilesDir`, `profilesDirDefault` — the configured profiles folder (`system_config.profiles_dir`)
and the default root (`<dataDir>/profiles`). An empty `profilesDir` means the default is used.
`cloakbrowserPath`, `cloakbrowserPathDetected` — the configured browser executable path
(`system_config.cloakbrowser_path`) and the auto-detection result in `~/.cloakbrowser`
(null if no browser is found). Both settings are stored in the DB and survive an app reinstall.

---

### PUT /api/settings/automation

Update automation settings (paths, parallelLimit, proxy_check_parallel). If paths are not provided, default values are used (`~/AI/stAuto0` and `~/AI/stAuto0/venv/Scripts/python.exe`).

**Request Body:**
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

Storage paths (each field independently optional; omitting a field does not overwrite the
stored value):

- `profiles_dir` — absolute path without `..`, up to 1024 characters; the directory is created
  if missing. Empty string or `null` resets to the default. Changing (including resetting)
  while profiles are running/starting is blocked — `409` with `code: 'PROFILES_RUNNING'`.
  Profile data is NOT moved to the new folder automatically (manual move). A value equal to
  the current effective root is a no-op.
- `cloakbrowser_path` — absolute path to an existing browser executable file (chrome.exe),
  up to 1024 characters; otherwise `400`. Empty string or `null` resets to auto-detection.
  If the configured file is missing, profile launch fails with `500 BROWSER_PATH_MISSING`
  (no fallback to auto-detection). An unchanged value is a no-op.

**Response (400):** `proxy_check_parallel` outside 1..10 — the value is not saved.
Likewise `browser_start_parallel` outside 1..10.
`task_start_delay_min`/`task_start_delay_max` — integers 0..3600, min ≤ max (considering
the stored second value on a partial PUT); otherwise 400.
Likewise `default_run_parallel_limit`/`default_schedule_parallel_limit` and
`default_retry_parallel_limit` outside 1..20 and `default_schedule_max_attempts` outside
1..5. Each field is independently optional.

The three creation-default fields are applied to **new** runs, schedules and their run
attempts only; existing entities are not changed. `default_retry_parallel_limit` is applied
to **new** retry/duplicate runs (Retry failed / Duplicate) only; existing runs are not
changed.

Telegram fields (each independently optional):
- `telegram_enabled` — `0/1` or boolean; anything else → `400`.
- `telegram_bot_token` — string of the form `<digits>:<token>` (otherwise `400`). An empty
  string or `null` deletes the stored token. Omitting the field does **not** overwrite the
  stored token (the GUI sends a token only when a new one is entered). The token is never
  returned by GET and never written to logs.
- `telegram_chat_ids` — array of numeric chat ids (strings or numbers; otherwise `400`).
  An empty array = send to nobody.

Telegram setting changes take effect without a Core restart.

**Response (200):**
```json
{
  "status": "success",
  "syncResult": { "added": 0, "removed": 0, "total": 0 }
}
```

---

## Telegram monitoring (automation TG client)

Core sends automation events to Telegram when `telegram_enabled=1` and a bot token is set.
The module uses long polling (no webhook, no inbound ports) and is a **read-only** event
subscriber: scheduler behavior, `execute/dismiss`, and the WS-GUI broadcast are unchanged.

**Events delivered:**

|| Event | Content |
||-------|---------|
|| Missed slot (`missed`) | Schedule name, slot time in local time + inline "Execute / Dismiss" buttons. One slot — one message. |
|| Run finished | Run name, status (completed/partial/cancelled), success/failed/total counts. One message per run: individual task failures are not pushed (errors are visible in run details). |
|| Scheduler failed | Schedule name, slot, launch error. |

**Buttons and `callback_data`:**
- `exec:<schedule_id>:<run_id>` — performs the same operation as `POST /api/schedules/:sid/runs/:rid/execute`;
- `dismiss:<schedule_id>:<run_id>` — same as `POST /api/schedules/:sid/runs/:rid/dismiss`;
- `trig:<schedule_id>` / `startrun:<run_id>` — the first tap asks for confirmation: the button row is replaced with `ctrig:<schedule_id>` / `cstartrun:<run_id>` + `cancelconfirm`; the confirmation performs the launch, cancel restores the original `/runs` message.
- `dup:<run_id>` / `retry:<run_id>` — create a run (duplicate / failed tasks only) and send a separate message confirming its launch: `cstartrun:<new run_id>` starts the new run, `cancelconfirm` removes the buttons;
- `cupd` — confirmation of the `/update` command: runs `git pull --ff-only` in the `stAuto0_path` directory (120 s timeout, fast-forward only); the result is a separate message, remote URL credentials are masked; `cancelconfirm` removes the buttons without any action.

After a button press the buttons disappear and the outcome is appended to the message.
Secrets (tokens, passwords, proxy credentials) never reach message texts or logs.

**Allowlist:** notifications, commands, and button presses are processed only for chat ids
from `telegram_chat_ids`; foreign chats are ignored (logged without content).

**Bot commands:** `/runs` — runs/schedules/missed counters; `/update` — code update
(`git pull --ff-only`) with confirmation. Commands are available only to allowlisted
chats.

---

### GET /api/settings/dataset/switchable

Guard for switching the data folder (datasets, ТЗ-18): whether the active dataset can be
switched right now (switching restarts the core on another data folder). The GUI calls the
endpoint before confirming the switch and shows `error` on refusal.

**Response (200):** `{ "switchable": true }`
**Response (409):** `{ "switchable": false, "error": "<reason>", "code": "PROFILES_RUNNING" | "RUNS_RUNNING" }` — running/starting profiles or active runs exist.

---

### GET /api/settings/cloakbrowser-version

Get current CloakBrowser version. Priority: (1) manual setting, (2) auto-detected from cache, (3) default.

**Response (200):**
```json
{
  "manual": "",
  "detected": "146.0.7680.177",
  "current": "146.0.7680.177",
  "default": "146.0.7680.177"
}
```

### PUT /api/settings/cloakbrowser-version

Set CloakBrowser version manually. Send `{"version": ""}` to reset to auto-detection.

**Request body:**
```json
{
  "version": "146.0.7680.177"
}
```

**Response (200):**
```json
{
  "status": "success",
  "version": "146.0.7680.177"
}
```

---

### GET /api/settings/backups

List of DB backups (`backups/app_*.db`, created on every Core start, 7-day retention).

**Response (200):**
```json
{
  "backups": [
    { "name": "app_20261120_120000.db", "bytes": 123456, "mtime": "2026-11-20T12:00:00.000Z" }
  ]
}
```

---

### POST /api/settings/backups/create

Create a fresh hot backup of the current DB (better-sqlite3 backup API).

**Response (200):** `{ "name": "app_....db", "bytes": 123456, "mtime": "..." }`

---

### POST /api/settings/backups/restore

Stage a safe DB restore from a file. Sequence: candidate validation (read-only `integrity_check`, required tables `profiles`, `system_config`, `projects`, `runs`) → guard (running profiles/active runs forbid restore) → safety backup of the current DB → staged copy + marker `restore/pending.json`. **The swap happens only on the next Core start** (before the DB is opened); on error — automatic rollback to the safety backup. After the response the GUI must restart Core (IPC `core:restart`).

**Request body:** `{ "filePath": "C:\\path\\to\\backup.db" }` (absolute path)

**Response (200):** `{ "status": "staged", "restartRequired": true, "safetyBackup": "C:\\...\\backups\\app_....db" }`
**Response (400):** path not absolute / file missing / invalid backup (reason in `error`).
**Response (409):** running/starting profiles or active runs exist.

---

### GET /api/settings/backups/restore-status

Result of the last restore (read after the Core restart).

**Response (200):**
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
`result: null` — no restore has happened.

---

## Projects (Automation Matrix)

### GET /api/projects

List of all projects from database.

**Response (200):**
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

Synchronize available automation projects: add new projects, update existing ones and deactivate removed ones. Uses `stAuto0_path` (default: `~/AI/stAuto0`).

**Response (200):**
```json
{
  "added": 2,
  "removed": 0,
  "total": 5
}
```

---

### GET /api/projects/:name

Get a single project with its profiles from the matrix.

**Response (200):**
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

**Response (404):** `{ "error": "Project not found" }`

---

### PUT /api/projects/:name

Update project settings (display_name, is_active, default_config, module_path, class_name).

**Request Body:**
```json
{
  "display_name": "Example Project",
  "is_active": 1,
  "default_config": "{\"referral_code\": \"ABC\"}"
}
```

**Response (200):** Updated project object

**Response (404):** `{ "error": "Project not found" }`

---

### DELETE /api/projects/:name

Delete a project from the database.

**Response (204):** Successfully deleted
**Response (404):** `{ "error": "Project not found" }`

---

## Matrix

### GET /api/matrix

Full matrix: Projects×Profiles. Projects from database (only `is_active=1`), profiles, and checkbox marks.

**Response (200):**
```json
{
  "projects": [
    {
      "name": "example_project",
      "display_name": "Example Project",
      "is_active": 1,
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

### PUT /api/matrix

Batch update matrix checkboxes. Atomic transaction.

**Request Body:**
```json
{
  "entries": [
    { "project_name": "example_project", "profile_id": "uuid", "is_enabled": 1 },
    { "project_name": "another_project", "profile_id": "uuid", "is_enabled": 0 }
  ]
}
```

**Response (200):**
```json
{
  "updated": 2
}
```

---

## Runs

### GET /api/runs

List runs with pagination. Sorted by `created_at DESC`.

**Parameters:** `?page=1&limit=20`

**Response (200):**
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

### POST /api/runs

Create a new run from currently enabled matrix entries (`is_enabled=1`).

**Request Body:**
```json
{
  "name": "Daily run 2026-07-13",
  "parallel_limit": 3
}
```

Optional `pairs` parameter — an explicit list of "profile × project" pairs: when provided,
the matrix is not read and tasks are created strictly from the list (used when editing a
run through the matrix). The structure is validated: duplicates or unknown references → 400.

**Example with `pairs`:**
```json
{
  "name": "Daily run 2026-07-13",
  "parallel_limit": 3,
  "pairs": [
    { "profile_id": "uuid", "project_name": "example_project" }
  ]
}
```

**Response (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 10,
  "name": "Daily run 2026-07-13"
}
```

**Response (400):** `{ "error": "No enabled entries in matrix" }` — without `pairs` and
without enabled matrix cells; `pairs` validation failure — `{ "error": "..." }`.

### GET /api/runs/:id

Get run with all run_tasks.

**Response (200):**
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

**Response (404):** `{ "error": "Run not found" }`

---

### GET /api/runs/:id/export

Run report export as a single text file (`text/plain; charset=utf-8`).
The response contains a header (name, status, dates, counters), a task table
(profile, project, status, attempts, error text) and the contents of all run logs with
separators `=== <profile> (ID <number>) ===`; a missing file is marked with
`[log missing]`. Log paths are only read inside the run logs directory
(path traversal protection).

**Response (200):** `text/plain` — summary, `=== TASKS ===`, then log blocks.

**Response (404):** `{ "error": "Run not found" }`

---

### GET /api/runs/:runId/tasks/:taskId/log

Task log text for the error modal (when `error_message` is empty). The log path is taken
from `run_tasks.log_file_path` and validated inside the run logs directory.

**Response (200):**
```json
{ "missing": false, "content": "…log text…" }
```
No log (no path or file): `{ "missing": true, "content": "" }`.

**Response (400):** `{ "error": "Invalid log path" }` — path outside the run logs directory.

**Response (404):** `{ "error": "Run not found" }` / `{ "error": "Task not found" }` — no run
or the task does not belong to this run.

---

### POST /api/runs/:id/start

Start run execution. Only for `pending` status.

**Response (200):**
```json
{
  "status": "started",
  "run_id": "uuid"
}
```

### POST /api/runs/:id/cancel

Cancel run execution. For each profile with an already running Python process, the browser is first stopped through the MultiManager lifecycle (`POST /api/browser/:id/stop` — CDP graceful shutdown), then the Python process is forcibly terminated. A repeated stop of one profile (concurrent stop requests) does not create a second shutdown flow — protected by `stoppingProfiles`. Marks all running/pending tasks as `failed` and sets the run status to `cancelled`.

**Response (200):**
```json
{
  "status": "cancelled",
  "run_id": "uuid"
}
```

### POST /api/runs/:id/retry

Create a new `pending` run from unfinished tasks of the source run. Only tasks with `status != 'success'` (pending, running, failed) are copied. The new run is ready to start and does not inherit execution results. Available for any source run status.

**Request Body:**
```json
{
  "name": "New name",
  "parallel_limit": 1
}
```

- `name` — optional, max 200 chars; empty string after `trim()` is replaced with auto name `Run YYYY-MM-DD HH:mm` using server time.
- `parallel_limit` — optional, `1..50`; default `1` if not provided.

All new `run_tasks` get `status='pending'` and null `exit_code`, `log_file_path`, `attempts`, `error_message`, `started_at`, `completed_at`. Run creation and task copying are performed atomically in a transaction.

**Response (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 5,
  "name": "Run 2026-08-22 12:00",
  "parallel_limit": 1
}
```

**Response (400):** `{ "error": "No tasks to retry: all tasks succeeded or source run has no tasks" }` — source run has no tasks with `status != 'success'`
**Response (404):** `{ "error": "Run not found" }`
**Response (500):** `{ "error": "Internal server error" }` — DB error, no partial data remains

---

### POST /api/runs/:id/duplicate

Create a full duplicate of the run. All tasks of the source run are copied regardless of status. New `pending` run is ready to start.

**Request Body:**
```json
{
  "name": "New name",
  "parallel_limit": 1
}
```

Parameters and atomicity are the same as for `retry`.

**Response (201):**
```json
{
  "run_id": "uuid",
  "tasks_created": 10,
  "name": "Run 2026-08-22 12:00",
  "parallel_limit": 1
}
```

**Response (400):** `{ "error": "Source run has no tasks to duplicate" }` — source run has no tasks
**Response (404):** `{ "error": "Run not found" }`
**Response (500):** `{ "error": "Internal server error" }`

---

## Internal API (stAuto0 Callback)

### POST /api/internal/runs/:id/task-status

Callback endpoint for stAuto0. Updates status of one matrix cell. Localhost only.

**Request Body:**
```json
{
  "project_name": "example_project",
  "profile_name": "auto_001",
  "status": "success",
  "attempts": 2
}
```

**Response (200):**
```json
{
  "ok": true
}
```

---

## Internal API (stAuto0 KV Store)

Endpoints for stAuto0: arbitrary JSON per profile. MM stores and returns the value as-is without interpreting it; stAuto0 parses it. One record per profile, 256 KB limit. Listing all records is not provided. All routes are localhost-only and require the same Bearer token. Seed phrases and secrets must not be written into `value` — MM does not interpret or inspect the content.

### GET /api/internal/profile-data/:profileId

Returns the stored value of the profile.

**Parameters:** `:profileId` — profile UUID

**Response (200):**
```json
{
  "profile_id": "uuid",
  "value": { "any": "json" },
  "updated_at": "2026-10-12 10:00:00"
}
```

**Response (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }` — profile missing; `{ "error": "Данные профиля не найдены", "code": "NO_DATA" }` — profile exists but no data was written yet.

### PUT /api/internal/profile-data/:profileId

Saves (fully overwrites) the profile value. No merge/patch — the new value replaces the previous one entirely.

**Request Body:** `{ "value": <any JSON> }` — serialized size must not exceed 262144 bytes (256 KB)

**Response (200):** `{ "profile_id": "uuid", "updated_at": "2026-10-12 10:00:00" }` — the `value` itself is not returned

**Response (400):** `{ "error": "Ошибка валидации тела", ... }` — `value` is missing or not serializable; `{ "error": "Размер value (N байт) превышает лимит 262144 байт", "code": "VALUE_TOO_LARGE", "details": { "size": N, "limit": 262144 } }` — limit exceeded.
**Response (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }`

### DELETE /api/internal/profile-data/:profileId

Deletes the profile value.

**Response (204):** no body
**Response (404):** `{ "error": "Профиль не найден", "code": "NOT_FOUND" }`; `{ "error": "Данные профиля не найдены", "code": "NO_DATA" }` — no data.

---

## Profile Statuses

| Status | Description |
|--------|-------------|
| `stopped` | Profile is stopped |
| `starting` | Profile is starting |
| `running` | Profile is running |

---

## Error Codes

| Code | Description |
|------|-------------|
| 200 | Success |
| 201 | Resource created |
| 204 | Deleted successfully |
| 400 | Bad request |
| 401 | Unauthorized |
| 404 | Resource not found |
| 409 | Conflict (running profile, etc.) |
| 412 | Proxy unavailable |
| 500 | Internal server error |
| 502 | Proxy/rotation error / CDP port not found |
| 503 | Auth token not initialized |

## Schedules (Scheduler) v1.6.0
All endpoints require Authorization: Bearer <token>.

### GET /api/schedules
Returns { items: [...] } where each item: id, name, template_run_id, time_of_day (HH:MM), days_of_week (0..6), is_active, parallel_limit, total_tasks, next_scheduled_run {id, planned_start_at, status}.

### POST /api/schedules
Body: { name, time_of_day, days_of_week, is_active?, parallel_limit?, pairs? | template_run_id? } exactly one of pairs/template_run_id. pairs: [{project_name, profile_id}] unique, projects active, profiles exist. Returns created schedule with next_scheduled_run. Validation 400, auth 401.

### PUT /api/schedules/:id
Body: { name?, time_of_day?, days_of_week?, is_active?, parallel_limit? }. Updates template run's parallel_limit. If time/days changed for active schedule, old future scheduled_run deleted and new computed in one transaction. Task replacement from matrix: if body contains `pairs`, the server replaces the template-run task set without changing name/time/days/active/limit/template_run_id (same pair validation as create; 400 on invalid, 409 with code PROCESSING when a processing scheduled run exists; single transaction; future slots untouched).

### DELETE /api/schedules/:id
Deletes future scheduled, missed->dismissed, template run and tasks, keeps executed/dismissed/failed and ordinary runs. 409 if processing.

### GET /api/schedules/missed
Returns { items: [...] } with id, schedule_id, planned_start_at, status, actual_run_id, attempt_count, last_error, last_error_at, next_retry_at.

### POST /api/schedules/:schedule_id/runs/:scheduled_run_id/execute
Missed->processing->executed via template copy, then launch via RunExecutor. Only missed allowed, else 409. On template has no valid tasks returns 409 with scheduled_run. Returns { scheduled_run, run_id }.

### POST /api/schedules/:schedule_id/runs/:scheduled_run_id/dismiss
Missed->dismissed, returns { scheduled_run }.

### POST /api/schedules/:id/trigger-now
Manual out-of-schedule start ("Start" button in the schedule list). Empty body. Creates a pending run copying the template's valid tasks (active project + existing profile) and hands it to the executor after commit; name and parallel_limit follow the template mechanism. Scheduled/missed slots and nextRun are untouched: the manual run is independent of planned slots and a repeat start is always allowed (a new run each time). Returns 201 {run_id, schedule_id}. Errors: 404 schedule or template run not found; 409 {code:'SCHEDULE_INACTIVE'} schedule is off; 409 {code:'INVALID_TEMPLATE'} no valid tasks in template (all projects inactive / profiles deleted).

Error format: { error, code?, scheduled_run? } with 400/404/409 handling. WebSocket events: scheduled_run_update and schedule_update.

## Batch account setup

All routes require `Authorization: Bearer <token>`. Seed phrases and setup passwords must not enter MM responses or logs. The top-level `password` field is omitted from operation responses.

### POST /api/account-setup

Starts an asynchronous operation and returns its state with HTTP `202`. Optional `id` is a UUID. A repeated valid request with the same ID returns the existing operation without starting another, while it remains in the current process.

| Field | create | distribute |
|---|---|---|
| `mode` | Required: `"create"` | Required: `"distribute"` |
| `id` | Optional UUID | Optional UUID |
| `count` | Integer, 1–500 | — |
| `start_number` | Optional integer ≥ 1 | — |
| `timezone` | String, 1–100 characters | — |
| `extension_id` | String, 1–200 characters; extension must exist and be enabled | — |
| `password` | String, 1–500 characters | — |
| `assign_emails` | Boolean, default `true` | — |
| `profile_ids` | — | Optional array of 1–500 UUIDs |

Create produces sequential `auto_NNN` profiles with `name`, `timezone`, `extensions`, `wallet_password`, public `wallet_evm_address` and `wallet_sol_address`; optional email assignment fills `email` when available. An unavailable email does not mean the profile was not created: inspect account results. Distribution creates no profiles and fills only empty `email` fields in selected profiles, or profiles with empty email when `profile_ids` is omitted. Existing email is preserved. MM enforces normalized email uniqueness; assigning the same address to its current profile is idempotent. Email assignment does not change `email_password`, wallets or social fields.

Initial state: `id`, `mode`, `status: "running"`, `stage: "queued"`, empty `accounts` and `skipped_emails`, and `created_at` (ISO timestamp). `completed_at` is added on completion. Errors: `400` for invalid input, unavailable launch/Python settings, uninitialized Core token or a missing/disabled extension. Failures after acceptance appear in operation state and do not change the earlier `202` response.

### GET /api/account-setup

HTTP `200`: array of operations known to the current process, including completed operations; `[]` if none.

### GET /api/account-setup/:id

HTTP `200`: operation object; `404`: unknown operation. Both GET routes read process memory. Previous operations are unavailable through these routes after restarting MM.

The GUI reads `status`, `stage`, optional `error`, `accounts` (`name`, `stage`, optional `email` or `error`) and `skipped_emails` (`email`, `reason`, optional `owner`). Final statuses handled by the GUI are `completed`, `partial`, `failed`, `stopped`. HTTP `202` does not mean all accounts completed successfully.

### POST /api/account-setup/:id/stop

No request body. HTTP `200` returns current state with `stop_requested: true` and `stage: "stop_requested"`. This acknowledges the stop request; obtain the final result through GET. Errors: `404` unknown operation; `409` status is no longer `running`; `400` unavailable launch settings or an invalid identifier while handling the request.

Common authentication errors: `401` missing/invalid token; `503` API token not initialized. Error format: `{error, code?, details?}`.
