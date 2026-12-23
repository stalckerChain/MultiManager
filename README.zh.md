# MultiManager v1.5.1

工业级跨平台反检测浏览器，配备图形界面和本地 REST API / WebSocket，支持自主 AI 代理（AdsPower 替代方案），基于 CloakBrowser C++ 内核构建。

## 架构与技术栈

项目采用单体仓库架构（全栈桌面应用）：

- **核心引擎（后端）：** Node.js、Express、SQLite（`better-sqlite3`）、Pino、WebSocket（`ws`）。以隐藏后台模式运行，管理数据库、网络指纹和 CloakBrowser 进程。
- **GUI（前端）：** Electron.js、Vue 3（Composition API）、Ant Design Vue、Tailwind CSS、Pinia、Vue Router、i18next。

### 跨平台系统集成：

- **Main / Renderer IPC：** 通过 `contextBridge` 实现安全的进程间通信，完全隔离（`contextIsolation: true`、`nodeIntegration: false`）。
- **动态端口分配：** 后端自动启动，自动扫描并预留 `3000–3100` 范围内的空闲端口，处理端口冲突（`EADDRINUSE` 错误）。
- **系统托盘：** 拦截窗口关闭事件，将界面隐藏到 Windows/macOS/Linux 系统托盘，确保 AI 代理在后台不间断运行。
- **无 Electron 自动更新：** MultiManager 仅支持手动更新。应用不会检查更新服务器、不会下载或自动安装更新。CloakBrowser 通过 `npx cloakbrowser update` 单独更新。
- **国际化（i18n）：** 通过 `i18next` 实现完整的热切换语言支持（English、Русский、简体中文）。
- **主题切换：** 通过 CSS 变量动态切换主题（深色/浅色/跟随系统）。
- **自动化矩阵：** 项目×配置文件矩阵，带复选框。分组运行，颜色状态指示器。并行执行限制。运行历史懒加载。设置中的项目管理（启用/禁用复选框，删除）。
- **WebSocket：** 将 Core 引擎的配置文件状态和日志实时广播到 GUI。
> **PowerShell 调用：** 所有 PowerShell 调用（`Get-RunningWindows`、`Move-Window`、`Set-WindowFocus`、`FocusByPID`、`FindWindowByPid`）均使用 `spawn('powershell', ['-EncodedCommand', ...])` — 通过 Base64 UTF‑16LE 编码直接调用 PowerShell（不经过 `cmd.exe` / 临时文件 / stdin），绕过 Execution Policy、ASR 规则以及命令行长度限制（~8191 字符）。`getScreenSize` 也已从 `execAsync(powershell -Command)` 迁移到 `spawn` + `-EncodedCommand`。

---

## 项目结构

```
MultiManager/
├── package.json              # 单体仓库依赖和构建脚本
├── tsconfig.json             # TypeScript 配置
├── vitest.config.js          # Vitest 测试环境配置
├── src/                      # 后端（核心引擎）
│   ├── index.js              # 后端入口文件
│   ├── core/
│   │   ├── app.js            # Express.js 服务器初始化和路由
│   │   └── websocket.js      # WebSocket 服务器（实时事件）
│   ├── api/                  # REST API 端点
│   │   ├── auth.js           # Bearer Token 认证
│   │   ├── profiles.js       # 配置文件 CRUD
│   │   ├── proxies.js        # 代理 CRUD + 检查
│   │   ├── cookies.js        # Cookie 导入/导出
│   │   ├── browser.js        # CloakBrowser 启动/停止
│   │   ├── multi-control.js  # 窗口同步（CDP）
│   │   ├── window-arranger.js # 窗口定位（Grid/Cascade）
│   │   ├── extensions.js     # Chrome 扩展管理
│   │   ├── logs.js           # 配置文件和系统日志访问
│   │   ├── internal.js       # Internal API（按范围获取配置文件）
│   │   ├── settings.js       # 设置（加密模块，自动化）
│   │   └── tasks.js          # 调度任务
│   ├── db/                   # SQLite（WAL 模式初始化、表结构、CRUD）
│   │   ├── index.js
│   │   ├── schema.js         # 表、索引、触发器
│   │   └── queries.js        # CRUD 操作
│   ├── fingerprint/          # 指纹验证器（跨平台异常保护）
│   │   └── index.js
│   ├── proxy/                # 解析、GeoIP 检查（ipify）、移动代理轮换逻辑
│   │   └── index.js
│   ├── cookie/               # 会话注入和导出（JSON / Netscape TXT）
│   │   ├── index.js
│   │   └── inject.js         # 将 Cookie 注入隔离的配置文件目录
│   ├── typing/               # 类人输入模拟
│   │   └── index.js
│   ├── multi-control/        # 窗口同步器（通过 CDP 广播鼠标/键盘）
│   │   └── index.js
│   ├── logger/               # 高性能 Pino 日志器（core.log + profile_[ID].log）
│   │   └── index.js
│   └── utils/
├── gui/                      # 前端（Electron + Vue 3 应用）
│   ├── package.json          # GUI 依赖
│   ├── vite.config.js        # Vite 配置
│   ├── tailwind.config.js    # Tailwind CSS 配置
│   ├── postcss.config.js     # PostCSS 插件
│   └── src/
│       ├── main/             # Electron 主进程
│       │   ├── index.js      # 窗口创建、IPC 处理、生命周期
│       │   ├── tray.js       # 系统托盘（上下文菜单）
│       │   ├── core-manager.js # Core 引擎 fork、动态端口分配
│       │   ├── browser-manager.js # CloakBrowser 检查/安装
│       │   ├── keyboard-hooks.js # 操作系统级键盘钩子
│       │   └── pty.js        # PTY 终端（IPC tail -f）
│       ├── preload/          # 隔离的 IPC 上下文桥
│       │   └── index.js      # 暴露 electronAPI（getPort、getToken、quitApp、事件）
│       ├── shared/
│       │   └── errors.js     # 共享错误码
│       └── renderer/         # Vue 3 应用
│           ├── main.js       # Vue 入口文件
│           ├── App.vue       # 根组件
│           ├── router.js     # 路由（Hash Router）
│           ├── style.css     # 全局样式 + Tailwind
│           ├── i18n/         # 国际化
│           │   ├── index.js  # i18next 初始化
│           │   ├── en.json   # English
│           │   ├── ru.json   # Русский
│           │   └── zh.json   # 简体中文
│           ├── stores/       # Pinia 状态管理
│           │   ├── app.js    # 应用全局状态
│           │   ├── profiles.js # 配置文件状态
│           │   ├── proxies.js  # 代理状态
│           │   └── browser.js  # 浏览器状态
│           ├── views/        # 页面
│           │   ├── Profiles.vue
│           │   ├── Proxies.vue
│           │   ├── WindowArranger.vue
│           │   ├── Extensions.vue
│           │   ├── Settings.vue
│           │   ├── ProfileModal.vue
│           │   └── CookieImportModal.vue
│           ├── components/   # 可复用组件
│           │   ├── Layout.vue
│           │   ├── StatusBar.vue
│           │   ├── LogPanel.vue
│           │   ├── AccountsTab.vue
│           │   └── WalletsTab.vue
│           ├── composables/  # Vue Composables
│           └── api/          # Core 请求的 HTTP 客户端
└── tests/                    # Vitest（551 测试）
    ├── unit/                 # 24 个文件：auth、proxy、fingerprint、typing、crypto、tasks 等
    └── integration/          # 5 个文件：SQLite WAL、API、生命周期、代理、扩展
```

---

## 快速开始（开发）

```bash
# 安装后端和前端依赖
npm install

# 以开发模式运行完整应用（Electron GUI + Core 后台自动启动）
npm run dev

# 运行完整测试套件
npm test
```

### 手动 Core 启动参数（无 GUI）

```bash
API_TOKEN=YOUR_SECRET_TOKEN PORT=3005 npm start
```

### 脚本说明

| 脚本 | 描述 |
|------|------|
| `npm run dev` | 启动后端并自动重启（`node --watch`） |
| `npm start` | 生产模式启动 Core 引擎 |
| `npm test` | 运行所有 Vitest 测试 |
| `npm run test:api` | 运行集成 API 测试 |
| `npm run test:all` | Vitest + API 测试 |
| `npm run lint` | ESLint 检查 `src/` |
| `npm run typecheck` | TypeScript 检查（不编译） |

## Telegram 通知

MM 可将自动化事件发送到 Telegram：错过的计划时段（聊天中直接带"执行 / 拒绝"按钮）、
运行完成、任务失败和调度器错误。设置在 Settings → Automation：开关、来自 @BotFather
的机器人令牌以及允许的 chat_id 列表。无令牌时模块关闭，不进行任何网络调用。
`/runs` 以单行列出最近 15 次运行（`✅ 23.11 18:03 Run … | 👥29 ✅28 ❌1 🔄0 ⏳0`）。
列表中的每一行本身就是按钮，点击后分两行打开该运行的操作（启动/停止、复制、重试、详情、失败项），
「详情」会发送账号 × 项目的任务状态表并带分页。
完整指南 — [docs/TELEGRAM.md](docs/TELEGRAM.md)。

---

## AI 代理集成（API 指南）

所有对本地服务器的请求必须包含授权头 `Authorization: Bearer <TOKEN>`。令牌在首次启动时生成并永久保存在 SQLite（`system_config.api_token`），重启后复用，可在设置中重新生成，并可在 GUI 状态栏中复制。手动启动可通过 `API_TOKEN` 环境变量覆盖。

### 1. 为 AI 启动浏览器配置文件

**请求：**
```
POST http://127.0.0.1:{PORT}/api/browser/{profile_id}/start
```

**引擎响应：**
成功验证代理和生成指纹后，Core 引擎启动 CloakBrowser 并返回 WebSocket 端点供 AI 代理自动化：
```json
{
  "status": "success",
  "profile_id": "8f3b201a-cb41-4c12-8671-50e50f3b4d11",
  "pid": 14208,
  "ws_endpoint": "ws://127.0.0.1:3000/devtools/browser/8f3b201a-cb41-4c12-8671-50e50f3b4d11"
}
```

### 2. AI 代理连接示例（Python / Playwright）

AI 代理读取 `ws_endpoint` 并立即接管会话控制：

```python
import asyncio
from playwright.async_api import async_playwright

async def run_ai_agent():
    ws_endpoint = "ws://127.0.0.1:3000/devtools/browser/8f3b201a-cb41-4c12-8671-50e50f3b4d11"

    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws_endpoint)
        context = browser.contexts[0]
        page = context.pages[0] if context.pages else await context.new_page()

        await page.goto("https://realsite.com")
        print(await page.title())

        await browser.close()

asyncio.run(run_ai_agent())
```

### 3. 类人输入方法（Human-like Typing API）

为绕过机器人检测（Cloudflare/Google），AI 代理通过特殊的 Core 引擎端点发送文本，模拟拼写错误和延迟：

```
POST http://127.0.0.1:{PORT}/api/multi-control/keyboard/type
```
```json
{
  "text": "MySecretPassword123"
}
```

### 4. 完整自动化周期（示例）

```python
import requests
import asyncio
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3000"
TOKEN = "your-api-token"
HEADERS = {"Authorization": f"Bearer {TOKEN}"}

# 1. 创建配置文件
profile = requests.post(f"{BASE}/api/profiles", headers=HEADERS, json={
    "name": "AI Worker #1",
    "platform": "windows"
}).json()

# 2. 启动浏览器
start = requests.post(f"{BASE}/api/browser/{profile['id']}/start", headers=HEADERS).json()
ws = start["ws_endpoint"]

# 3. 通过 Playwright 连接并工作
async def work():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws)
        page = browser.contexts[0].pages[0]
        await page.goto("https://example.com")
        # ... 自动化操作
        await browser.close()

asyncio.run(work())

# 4. 停止
requests.post(f"{BASE}/api/browser/{profile['id']}/stop", headers=HEADERS)
```

---

## 数据存储目录（数据完整性）

所有隔离的用户数据存储在以下路径：

| 平台 | 路径 |
|------|------|
| Windows | `%APPDATA%/MultiManager/` |
| macOS | `~/Library/Application Support/MultiManager/` |
| Linux | `~/.config/MultiManager/` |

### 系统目录结构：

- `app.db` — WAL 模式的 SQLite 数据库。配置文件（30 列，AES-256-GCM）、代理、Cookie、项目、项目配置矩阵、运行、运行任务、system_config。
- `profiles_data/` — 隔离的 Chromium 会话文件夹（每个账户的 `BrowserData/`：Cookies、LocalStorage、Cache）。配置文件根目录可配置：Settings → 存储 →「配置文件文件夹」（「恢复默认」按钮恢复标准路径）。数据不会自动迁移，请手动迁移；有配置文件运行时禁止更改。设置保存在 `app.db` 中，重新安装应用后仍然有效。
- `extensions/` — 已安装的 Chrome 扩展。
- `logs/core.log` — 通用系统日志（Pino JSON）。
- `logs/profile_[ID].log` — 各自动化会话的独立遥测日志。

---

## 设置标签页与界面缩放

设置页面分为标签页：**常规**（服务器/令牌、主题、语言、缩放）、**自动化**（stAuto0/Python 路径、并发限制、Telegram、项目）、**存储**（配置文件文件夹）、**浏览器**（CloakBrowser 路径）、**数据**（数据文件夹——数据集）。

界面缩放 50–200%：快捷键 **Ctrl+=**（放大）、**Ctrl−**（缩小）、**Ctrl+0**（重置）以及「常规」中的滑块。数值在重启后保留。整个 MultiManager 窗口的字体、图标和网格统一缩放；不影响浏览器配置文件。

**Ctrl+F 搜索**适用于任意 GUI 页面：搜索栏高亮匹配项、显示计数，并可通过 Enter/Shift+Enter 在匹配之间跳转（Esc 关闭）。浏览器配置文件窗口的行为不受影响。

## 存储路径、运行错误与窗口同步（v1.9.0）

- **CloakBrowser 路径** — Settings → 浏览器 →「CloakBrowser (chrome.exe)」：显式指定浏览器可执行文件路径；「恢复默认」按钮恢复 `~/.cloakbrowser` 自动检测。如果指定的文件丢失，配置文件启动将以明确的错误失败（不静默回退）。内置 GUI 安装器（首次运行对话框或 Settings → 浏览器 →「安装 / 更新 CloakBrowser」）**不需要系统 Node.js/npm**；「浏览器」标签页还显示诊断信息（CloakBrowser、CLI、Node.js、npm）。
- **运行错误** — 悬停红色单元格显示简短错误信息；点击打开模态窗口，显示完整错误文本、任务元数据和「打开日志」按钮（「运行」和「历史」两个网格均支持）。模态窗口可调整大小，并有「复制」按钮；当 `error_message` 为空时文本从任务日志中提取。
- **运行行操作** — Runs 页面账号分组行上的「启动」按钮直接从运行中启动配置文件（无需跳转到配置文件页面；已启动的配置文件会显示警告）。运行行上的「报告」按钮保存单个 `.txt`：运行摘要、任务表以及全部运行日志，以 `=== <配置文件> (ID <n>) ===` 分隔（缺失的日志会被标记）。Duplicate 与 Start 之间的 Edit 按钮打开预填该运行任务的矩阵；调度页面上的「编辑任务」对调度执行同样的操作。
- **批量启动配置文件** — 所选配置文件并行启动；并发上限在 Settings → Automation 中配置（1–10，默认 3）。单个配置文件失败不影响其他。自动化运行还支持随机启动延迟（Settings → 自动化，最小–最大秒，0/0 = 关闭）：全局 pacer 在任意两个配置文件启动之间保持 N1..N2 秒，配置文件不会同时启动。
- **窗口排列** — Windows 上 Grid/Cascade/Focus 直接调用 WinAPI（毫秒级，而非每个窗口启动一次 PowerShell）；PowerShell 路径保留为回退。
- **Sync 按钮** — 点击 Sync 立即以最左上角的窗口为主窗口开始同步；悬停打开主窗口选择菜单。从窗口并行连接，窗口聚焦批量执行。
- **主窗口自动交接** — 主窗口关闭时（浏览器关闭按钮或通过 MM 停止配置文件），其右侧的窗口成为新主窗口；右侧没有则为下一行最左侧的窗口；否则为剩余窗口中最左上角的窗口。GUI 显示主窗口更改消息；没有剩余窗口时同步停止。

---

## 存储维护

Settings → **存储** 标签页：

- **存储统计** — 模态窗口显示配置文件文件夹大小（总计和每个配置文件、文件数）。重新计算**仅通过「重新计算」按钮**触发：带进度和停止的后台扫描；结果被缓存 — 打开窗口时显示上次扫描，不自动重新扫描（200 个配置文件 × 数十万小文件不会隐式扫描）。
- **清理缓存** — 选择配置文件（单独或全部）的模态窗口。仅删除可再生的 A 组缓存：`Cache`、`Code Cache`、`GPUCache`、`DawnGraphiteCache`、`DawnWebGPUCache`、`GrShaderCache`、`ShaderCache`、`GraphiteDawnCache`、`BrowserMetrics`、`Crashpad`。Cookies、Local/Session Storage、IndexedDB、Service Worker、Login Data、扩展和 Preferences **绝不触碰**。运行中的配置文件会被跳过；操作在后台执行，带进度、停止和释放空间报告。
- **无数据库记录的文件夹** — 配置文件根目录中不在数据库里的目录（也未通过配置文件单独路径使用）。列表显示来自统计扫描的大小；可选择性或批量删除，需确认。活跃配置文件的目录、被引用的目录、符号链接或根目录本身绝不会被删除。
- **数据库备份** — 备份列表（每次 Core 启动时创建，保留 7 天）、「创建并下载」、「从文件恢复」。恢复是安全的：文件验证 → 当前数据库的安全备份 → 重启 Core → 启动时替换；出错时自动回滚。配置文件运行中或运行活跃时禁止恢复。

## 数据文件夹（数据集）

Settings → **数据** 标签页：同一安装下多个命名数据文件夹（数据集）——各自拥有独立的设置、配置文件和运行记录。第一条是「默认」（应用标准文件夹，`%APPDATA%/MultiManager/`）。

- **添加** — 「选择文件夹」（已存在的）或「新建文件夹」；除「默认」外的任何条目都可以**重命名**和**从列表中移除**——仅移除列表，文件夹中的文件不会被删除。
- **切换** — 选择单选按钮并确认：核心在所选文件夹上重启（界面重新加载）。存在正在运行的配置文件或活跃运行时禁止切换（`GET /api/settings/dataset/switchable` → 409 并给出原因）。
- 如果活动文件夹不存在（例如迁移到另一台电脑后），应用会使用默认数据启动并显示警告及跳转到设置的按钮。
- **迁移：** 数据文件夹可以整体迁移到另一台电脑（全新安装 MultiManager → 「数据」标签页 → 「选择文件夹」 → 切换）。不支持两个正在运行的 MultiManager 实例同时使用同一文件夹（网络共享/同步）：SQLite 只允许一个活动写入者。

## 测试

项目包含 27 个测试文件（524 测试）基于 **Vitest**：

| 测试 | 类型 | 描述 |
|------|------|------|
| `auth.test.js` | 单元 | Bearer Token 认证中间件 |
| `cookie.test.js` | 单元 | JSON/Netscape Cookie 解析 |
| `fingerprint.test.js` | 单元 | 指纹生成正确性 |
| `fingerprint-edge.test.js` | 单元 | 边界情况（跨平台异常） |
| `proxy.test.js` | 单元 | 代理字符串解析 |
| `proxy-checker.test.js` | 单元 | 通过 ipify 检查代理 |
| `typing.test.js` | 单元 | 类人输入模拟 |
| `multi-control.test.js` | 单元 | Multi-control 逻辑 |
| `multi-control-api.test.js` | 单元 | Multi-control API 路由 |
| `window-arranger.test.js` | 单元 | 窗口排列逻辑 |
| `window-filter.test.js` | 单元 | 窗口过滤工具 |
| `extensions.test.js` | 单元 | 扩展管理器测试 |
| `core-manager.test.js` | 单元 | 核心管理器生命周期 |
| `browser-shutdown.test.js` | 单元 | 浏览器关闭逻辑 |
| `app-store.test.js` | 单元 | 应用商店测试 |
| `api-client.test.js` | 单元 | API 客户端测试 |
| `race-condition.test.js` | 单元 | 竞态条件场景 |
| `database.test.js` | 集成 | SQLite CRUD 操作 |
| `wal-stress.test.js` | 集成 | WAL 模式压力测试 |
| `api-real.test.js` | 集成 | 完整 REST API 周期 |
| `profile-launch.test.js` | 集成 | CloakBrowser 启动和 PID 捕获 |
| `internal-profiles.test.js` | 单元 | Internal API 配置文件范围端点 |
| `tasks.test.js` | 单元 | 任务 CRUD 和执行 API |

```bash
# 运行所有测试
npm test

# 详细输出
npx vitest run --reporter=verbose
```

---

## 批量账户设置

在配置文件页面，可创建 1–500 个连续命名的 `auto_NNN` 配置文件，指定起始编号、时区、已启用的 Zerion 扩展和统一的钱包密码。配置文件保存 `name`、`timezone`、`extensions`、`wallet_password`、公开的 `wallet_evm_address` 和 `wallet_sol_address`；启用邮件分配时，如有可用地址则填写 `email`。邮件分配仅填写所选配置文件的空 email；未选择时处理 email 为空的配置文件。已有邮件不会覆盖，分配不改变邮件密码、钱包或社交账户字段。

对话框显示当前阶段、各账户结果、错误和跳过邮件的原因。停止请求是异步的。每 1.5 秒刷新状态；收到最终状态后刷新配置文件列表并清空密码输入框。重新打开对话框可找到当前 MM 进程中同一模式的运行中操作。MM 重启后，旧操作状态不可用。助记词不得进入 MM 数据库、API、日志或 GUI 内存，数据库备份不包含助记词。

请求和错误请参阅 [API](./docs/API.zh.md#批量账户设置)。

## 许可证

ISC
