# MultiManager v1.5.1

Industrial cross-platform anti-detect browser with a graphical interface and local REST API / WebSocket for autonomous AI agents (AdsPower alternative), built on the CloakBrowser C++ core.

## Architecture and Technology Stack

The project is built as a monorepo (Full-Stack Desktop Application):

- **Core Engine (Backend):** Node.js, Express, SQLite (`better-sqlite3`), Pino, WebSocket (`ws`). Runs as a hidden background service, managing the database, network fingerprints, and CloakBrowser processes.
- **GUI (Frontend):** Electron.js, Vue 3 (Composition API), Ant Design Vue, Tailwind CSS, Pinia, Vue Router, i18next.

### Cross-Platform System Integration:

- **Main / Renderer IPC:** Secure inter-process communication via `contextBridge` with full isolation (`contextIsolation: true`, `nodeIntegration: false`).
- **Dynamic Port Allocation:** Auto-start of the backend with automatic scanning and reservation of free ports in the range `3000–3100` on conflicts (`EADDRINUSE` error).
- **System Tray:** Window close event interception, hiding the UI to the system tray on Windows/macOS/Linux for uninterrupted AI agent operation in the background.
- **No Electron Auto-Update:** MultiManager updates are manual only. The app does not check update servers, download, or install updates automatically. CloakBrowser is updated separately via `npx cloakbrowser update`.
- **Localization (i18n):** Full on-the-fly language switching via `i18next` (English, Русский, 简体中文).
- **Theme Switcher:** Dynamic theme switching (Dark / Light / System) via CSS variables.
- **Automation Matrix:** Projects×Profiles matrix with checkboxes. Group runs with color status indicators. Parallel execution with limits. Run history with lazy loading. Project management in Settings (enable/disable checkboxes, delete).
- **WebSocket:** Real-time broadcasting of profile statuses and logs from Core Engine to the GUI.
> **PowerShell invocation:** All PowerShell calls (`Get-RunningWindows`, `Move-Window`, `Set-WindowFocus`, `FocusByPID`, `FindWindowByPid`) use `spawn('powershell', ['-EncodedCommand', ...])` — Base64 UTF‑16LE encoding via direct PowerShell invocation (no `cmd.exe` / temp files / stdin), bypassing Execution Policy, ASR rules, and the cmdline length limit (~8191 chars). `getScreenSize` was also migrated from `execAsync(powershell -Command)` to `spawn` + `-EncodedCommand`.

---

## Project Structure

```
MultiManager/
├── package.json              # Monorepo dependencies and build scripts
├── tsconfig.json             # TypeScript configuration
├── vitest.config.js          # Vitest test environment configuration
├── src/                      # BACKEND (Core Engine)
│   ├── index.js              # Backend entry point
│   ├── core/
│   │   ├── app.js            # Express.js server initialization and routes
│   │   └── websocket.js      # WebSocket server for real-time events
│   ├── api/                  # REST API endpoints
│   │   ├── auth.js           # Bearer token authentication
│   │   ├── profiles.js       # Profile CRUD
│   │   ├── proxies.js        # Proxy CRUD + checking
│   │   ├── cookies.js        # Cookie import/export
│   │   ├── browser.js        # CloakBrowser start/stop
│   │   ├── multi-control.js  # Window synchronization (CDP)
│   │   ├── window-arranger.js # Window positioning (Grid/Cascade)
│   │   ├── extensions.js     # Chrome extensions management
│   │   ├── logs.js           # Profile and system log access
│   │   ├── internal.js       # Internal API (profiles by range)
│   │   ├── settings.js       # Settings (API token, automation)
│   │   └── tasks.js          # Scheduler tasks
│   ├── db/                   # SQLite (WAL-mode initialization, table schemas, CRUD)
│   │   ├── index.js
│   │   ├── schema.js         # Tables, indexes, triggers
│   │   └── queries.js        # CRUD operations
│   ├── fingerprint/          # Fingerprint validator (cross-platform anomaly protection)
│   │   └── index.js
│   ├── proxy/                # Parsing, GeoIP checker (ipify), and mobile proxy rotation logic
│   │   └── index.js
│   ├── cookie/               # Session injection and export (JSON / Netscape TXT)
│   │   ├── index.js
│   │   └── inject.js         # Cookie injection into isolated profile directory
│   ├── typing/               # Human-like typing emulation
│   │   └── index.js
│   ├── multi-control/        # Window synchronizer (mouse/keyboard broadcast via CDP)
│   │   └── index.js
│   ├── logger/               # High-performance Pino logger (core.log + profile_[ID].log)
│   │   └── index.js
│   └── utils/
├── gui/                      # FRONTEND (Electron + Vue 3 Application)
│   ├── package.json          # GUI dependencies
│   ├── vite.config.js        # Vite configuration
│   ├── tailwind.config.js    # Tailwind CSS configuration
│   ├── postcss.config.js     # PostCSS plugins
│   └── src/
│       ├── main/             # Electron Main Process
│       │   ├── index.js      # Window creation, IPC handlers, lifecycle
│       │   ├── tray.js       # System tray (context menu)
│       │   ├── core-manager.js # Core engine fork, dynamic port allocation
│       │   ├── browser-manager.js # CloakBrowser check/install
│       │   ├── keyboard-hooks.js # OS-level keyboard hooks
│       │   └── pty.js        # PTY terminal (IPC tail -f)
│       ├── preload/          # Isolated IPC context bridge
│       │   └── index.js      # Exposes electronAPI (getPort, getToken, quitApp, events)
│       ├── shared/
│       │   └── errors.js     # Shared error codes
│       └── renderer/         # Vue 3 App
│           ├── main.js       # Vue entry point
│           ├── App.vue       # Root component
│           ├── router.js     # Routing (Hash Router)
│           ├── style.css     # Global styles + Tailwind
│           ├── i18n/         # Localization
│           │   ├── index.js  # i18next initialization
│           │   ├── en.json   # English
│           │   ├── ru.json   # Русский
│           │   └── zh.json   # 简体中文
│           ├── stores/       # Pinia (app, profiles, proxies, browser, tasks)
│           │   ├── app.js    # Global application state
│           │   ├── profiles.js # Profiles state
│           │   ├── proxies.js  # Proxies state
│           │   ├── browser.js  # Browser state
│           │   └── tasks.js    # Tasks state
│           ├── views/        # Screens
│           │   ├── Profiles.vue
│           │   ├── Proxies.vue
│           │   ├── WindowArranger.vue
│           │   ├── Extensions.vue
│           │   ├── Tasks.vue
│           │   ├── Settings.vue
│           │   ├── ProfileModal.vue
│           │   └── CookieImportModal.vue
│           ├── components/   # Layout, StatusBar, LogPanel, Terminal, BrowserDownload, AccountsTab, WalletsTab
│           │   ├── Layout.vue
│           │   ├── StatusBar.vue
│           │   ├── LogPanel.vue
│           │   ├── AccountsTab.vue
│           │   └── WalletsTab.vue
│           ├── composables/  # useTheme, useWebSocket
│           └── api/          # HTTP client for Core requests
└── tests/                    # Vitest (558 tests)
    ├── unit/                 # 24 files: auth, proxy, fingerprint, typing, tasks, etc.
    └── integration/          # 5 files: SQLite WAL, API, lifecycle, proxy, extensions
```

---

## Quick Start (Development)

```bash
# Install backend and frontend dependencies
npm install

# Run the full application in development mode (Electron GUI + Core auto-start in background)
npm run dev

# Run the full test suite
npm test
```

### Manual Core Launch Parameters (without GUI)

```bash
API_TOKEN=YOUR_SECRET_TOKEN PORT=3005 npm start
```

### Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start backend with auto-restart (`node --watch`) |
| `npm start` | Production Core engine launch |
| `npm test` | Run all Vitest tests |
| `npm run test:api` | Run integration API test |
| `npm run test:all` | Vitest + API test |
| `npm run lint` | ESLint check on `src/` |
| `npm run typecheck` | TypeScript check without compilation |

## Telegram Notifications

MM can deliver automation events to Telegram: missed schedule slots (with Execute /
Dismiss buttons right in the chat), finished runs, task failures and scheduler errors.
Setup lives in Settings → Automation: a toggle, a bot token from @BotFather, and the
list of allowed chat ids. Without a token the module is disabled and makes no network
calls. `/runs` lists up to 15 recent runs in one line each
(`✅ 23.11 18:03 Run … | 👥29 ✅28 ❌1 🔄0 ⏳0`). Each list row is itself a button that
opens the run's actions in two rows (start/stop, duplicate, retry, details, failures), and "Details"
sends an accounts × projects table of task statuses with paging.
Full guide — [docs/TELEGRAM.md](docs/TELEGRAM.md).

---

## AI Agent Integration (API Guide)

All requests to the local server must include the authorization header `Authorization: Bearer <TOKEN>`. The token is persistent, generated on first launch and stored in SQLite (`system_config.api_token`); it is reused after restarts and can be regenerated in Settings. It is available for copying in the GUI status bar.

### 1. Launching a Browser Profile for AI

**Request:**
```
POST http://127.0.0.1:{PORT}/api/browser/{profile_id}/start
```

**Engine Response:**
Upon successful proxy validation and fingerprint generation, the Core Engine launches CloakBrowser and returns a WebSocket endpoint to the AI agent for automation:
```json
{
  "status": "success",
  "profile_id": "8f3b201a-cb41-4c12-8671-50e50f3b4d11",
  "pid": 14208,
  "ws_endpoint": "http://127.0.0.1:9331"
}
```

### 2. AI Agent Connection Example (Python / Playwright)

The AI agent reads the `ws_endpoint` and instantly takes over session control:

```python
import asyncio
from playwright.async_api import async_playwright

async def run_ai_agent():
    ws_endpoint = "http://127.0.0.1:9331"

    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws_endpoint)
        context = browser.contexts[0]
        page = context.pages[0] if context.pages else await context.new_page()

        await page.goto("https://realsite.com")
        print(await page.title())

        await browser.close()

asyncio.run(run_ai_agent())
```

### 3. Human-like Typing Method for AI

To bypass bot detection (Cloudflare/Google), the AI agent sends text through a special Core Engine endpoint that simulates typos and delays:

```
POST http://127.0.0.1:{PORT}/api/browser/{profile_id}/type
```
```json
{
  "text": "MySecretPassword123"
}
```

### 4. Full Automation Cycle (Example)

```python
import requests
import asyncio
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3000"
TOKEN = "your-api-token"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}

# 1. Create a profile
profile = requests.post(f"{BASE}/api/profiles", headers=HEADERS, json={
    "name": "AI Worker #1",
    "platform": "windows"
}).json()

# 2. Launch browser
start = requests.post(f"{BASE}/api/browser/{profile['id']}/start", headers=HEADERS).json()
ws = start["ws_endpoint"]

# 3. Connect via Playwright and work
async def work():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws)
        page = browser.contexts[0].pages[0]
        await page.goto("https://example.com")
        # ... automation
        await browser.close()

asyncio.run(work())

# 4. Stop
requests.post(f"{BASE}/api/browser/{profile['id']}/stop", headers=HEADERS)
```

---

## Data Storage Directories (Data Integrity)

All isolated user data is stored at:

| Platform | Path |
|----------|------|
| Windows | `%APPDATA%/MultiManager/` |
| macOS | `~/Library/Application Support/MultiManager/` |
| Linux | `~/.config/MultiManager/` |

### System Directory Structure:

- `app.db` — SQLite database in WAL mode. Profiles (30 columns, AES-256-GCM), proxies, cookies, projects, project_profile_config, runs, run_tasks, system_config.
- `profiles/{UUID}/BrowserData/` — Isolated Chromium session folders (Cookies, LocalStorage, Cache). The profiles root is configurable: Settings → Storage → "Profiles folder" (the "Default" button restores the standard path). Data is NOT moved automatically — move it manually; changing is blocked while profiles are running. The setting is stored in `app.db` and survives an app reinstall.
- `extensions/` — Installed Chrome extensions.
- `logs/core.log` — General system logs (Pino JSON).
- `logs/profile_[ID].log` — Individual automation session telemetry.

---

## Settings Tabs and Interface Scale

The Settings page is split into tabs: **General** (server/token, theme, language, scale), **Automation** (stAuto0/Python paths, limits, Telegram, projects), **Storage** (profiles folder), **Browser** (CloakBrowser path), **Data** (data folders — datasets).

Interface scale 50–200%: hotkeys **Ctrl+=** (zoom in), **Ctrl−** (zoom out), **Ctrl+0** (reset) and a slider in General. The value persists across launches. Fonts, icons and grids of the whole MultiManager window scale together; browser profiles are not affected.

**Ctrl+F search** works on any GUI page: the search bar highlights matches, shows a counter and lets you move between them with Enter/Shift+Enter (Esc closes it). Browser profile windows are not affected.

## Storage Paths, Runs UX and Window Sync (v1.9.0)

- **CloakBrowser path** — Settings → Browser → "CloakBrowser (chrome.exe)": an explicit path to the browser executable; the "Default" button restores auto-detection in `~/.cloakbrowser`. If the configured file is missing, profile launch fails with a clear error (no silent fallback). The built-in GUI installer (first-run dialog or Settings → Browser → "Install / Update CloakBrowser") works **without system Node.js/npm**; the Browser tab also shows diagnostics (CloakBrowser, CLI, Node.js, npm).
- **Run errors** — hovering a red cell shows a short error message; clicking opens a modal with the full error text, task metadata and an "Open log" button (both Runs and History grids). The modal is resizable and has a "Copy" button; when `error_message` is empty the text is pulled from the task log.
- **Run row actions** — the account-group row on the Runs page has a "Start" button that launches the profile right from the run (no jump to the Profiles page; an already-running profile shows a warning). The "Report" button in the run row saves a single `.txt`: run summary, task table and all run logs with `=== <profile> (ID <n>) ===` separators (missing logs are marked). The Edit button between Duplicate and Start opens the matrix pre-filled with the run's tasks; on the Scheduler page "Edit tasks" does the same for the schedule.
- **Bulk profile start** — selected profiles start in parallel; the concurrency limit is configured in Settings → Automation (1–10, default 3). One profile's failure does not stop the others. Automation runs additionally support a random start delay (Settings → Automation, min–max seconds, 0/0 = off): a global pacer keeps N1..N2 seconds between any two profile starts so profiles never start simultaneously.
- **Window arrangement** — Grid/Cascade/Focus use WinAPI directly on Windows (milliseconds instead of a per-window PowerShell spawn); the PowerShell path remains as a fallback.
- **Sync button** — clicking Sync starts synchronization immediately with the top-left window as master; hovering opens the master picker. Slaves connect in parallel and window focusing is batched.
- **Master auto-promotion** — if the master window is closed (browser close button or profile stop via MM), the window to its right becomes the new master; if none on the right, the leftmost window of the next row below; otherwise the top-left of the remaining windows. The GUI shows a master-changed message; when no windows remain, sync stops.

---

## Storage Maintenance

Settings → **Storage** tab:

- **Storage statistics** — a modal with profile folder sizes (total and per profile, file counts). Recalculation starts **only via the Recalculate button**: a background scan with progress and stop; the result is cached — opening the modal shows the last scan, no auto-rescan (200 profiles × hundreds of thousands of files are never scanned implicitly).
- **Clean cache** — a modal to select profiles (individually or all). Only regenerable group A caches are removed: `Cache`, `Code Cache`, `GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache`, `GrShaderCache`, `ShaderCache`, `GraphiteDawnCache`, `BrowserMetrics`, `Crashpad`. Cookies, Local/Session Storage, IndexedDB, Service Worker, Login Data, extensions and Preferences are **never touched**. Running profiles are skipped; the operation runs in the background with progress, stop and a freed-space report.
- **Folders without a DB record** — directories in the profiles root that are not in the database (and not used via an individual profile path). Listed with sizes from the statistics scan; selective or bulk deletion with confirmation. A live profile's directory, a referenced directory, a symlink or the root itself can never be deleted.
- **Database backups** — backup list (created on every Core start, kept 7 days), "Create and download", "Restore from file". Restore is safe: file validation → safety backup of the current DB → Core restart → swap at startup; on error — automatic rollback. Forbidden while profiles are running or runs are active.

## Data Folders (Datasets)

Settings → **Data** tab: several named data folders (datasets) for one installation — each with its own settings, profiles and runs. The first entry is "Default" (the app's standard folder, `%APPDATA%/MultiManager/`.

- **Add** — "Choose folder" (an existing one) or "Create new"; any entry except "Default" can be **renamed** and **removed from the list** — the list only, files in the folder are not deleted.
- **Switching** — pick a radio button and confirm: the core restarts on the chosen folder (the UI reloads). Switching is forbidden while profiles are running or runs are active (`GET /api/settings/dataset/switchable` → 409 with the reason).
- If the active folder is missing (e.g. after moving to another computer), the app starts with default data and shows a warning with a shortcut to settings.
- **Migration:** a data folder can be moved to another computer as a whole (fresh MultiManager install → Data tab → "Choose folder" → switch). Running two working MultiManager instances on the same folder (network share/sync) is not supported: SQLite allows only one active writer.

## Testing

The project includes 30 test files (558 tests) based on **Vitest**:

| Test | Type | Description |
|------|------|-------------|
| `auth.test.js` | Unit | Bearer token authentication middleware |
| `cookie.test.js` | Unit | JSON/Netscape cookie parsing |
| `fingerprint.test.js` | Unit | Fingerprint generation correctness |
| `fingerprint-edge.test.js` | Unit | Edge cases (cross-platform anomalies) |
| `proxy.test.js` | Unit | Proxy string parsing |
| `proxy-checker.test.js` | Unit | Proxy checking via ipify |
| `typing.test.js` | Unit | Human-like input emulation |
| `multi-control.test.js` | Unit | Multi-control logic |
| `multi-control-api.test.js` | Unit | Multi-control API routes |
| `window-arranger.test.js` | Unit | Window arranger logic |
| `window-filter.test.js` | Unit | Window filter utilities |
| `extensions.test.js` | Unit | Extension manager tests |
| `core-manager.test.js` | Unit | Core manager lifecycle |
| `browser-shutdown.test.js` | Unit | Browser shutdown logic |
| `app-store.test.js` | Unit | App store tests |
| `api-client.test.js` | Unit | API client tests |
| `race-condition.test.js` | Unit | Race condition scenarios |
| `database.test.js` | Integration | SQLite CRUD operations |
| `wal-stress.test.js` | Integration | WAL-mode stress test |
| `api-real.test.js` | Integration | Full REST API cycle |
| `profile-launch.test.js` | Integration | CloakBrowser launch and PID capture |
| `internal-profiles.test.js` | Unit | Internal API profiles range endpoint |
| `tasks.test.js` | Unit | Tasks CRUD and execution API |

```bash
# Run all tests
npm test

# With verbose output
npx vitest run --reporter=verbose
```

---

## Batch account setup

From Profiles, create 1–500 sequential `auto_NNN` profiles with a starting number, timezone, enabled Zerion extension and shared wallet password. Profiles receive `name`, `timezone`, `extensions`, `wallet_password`, public `wallet_evm_address` and `wallet_sol_address`; optional email assignment fills `email` when available. Email distribution fills only empty email fields in selected profiles, or profiles with empty email when none are selected. Existing email is preserved; email passwords, wallets and social accounts are unchanged by distribution.

The dialog displays the current stage, account results, errors and skipped emails with reasons. Stop requests are asynchronous. Status is refreshed every 1.5 seconds; a final status refreshes the profiles list and clears the password field. Reopening the dialog finds a running operation of the same mode in the current MM process. Previous operation statuses are unavailable after restarting MM. Seed phrases must not enter MM database, API, logs or GUI memory; the MM database backup does not contain them.

See [API](./docs/API.en.md#batch-account-setup) for requests and errors.

## License

ISC
