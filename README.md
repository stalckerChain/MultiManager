# MultiManager

AI-Driven Web Automation Platform — кроссплатформенный антидетект-браузер с графическим интерфейсом и локальным REST API / WebSocket для автономных ИИ-агентов (аналог AdsPower) на базе C++ ядра CloakBrowser.

> **Полная спецификация:** [TS.md](./TS.md)
> **Текущая задача и план:** [TASK.md](./TASK.md)

## История изменений

Подробная история выпусков, исправлений и изменений без смены версии — в [CHANGELOG.md](./CHANGELOG.md).

## Обновление

- **MultiManager** обновляется **только вручную** пользователем: скачайте новый установщик/портативную сборку и запустите её. Приложение не проверяет update-серверы, не скачивает и не устанавливает обновления автоматически.
- **CloakBrowser** обновляется отдельно — `npx cloakbrowser update` (см. раздел «CloakBrowser» ниже).

## Архитектура и технологический стек

Монорепозиторий (Full-Stack Desktop Application):

- **Core (бэкенд):** Node.js, Express, SQLite (`better-sqlite3`, WAL+ACID), Pino, WebSocket (`ws`). Работает в фоновом режиме, управляет БД, отпечатками, процессами CloakBrowser и задачами автоматизации.
- **GUI (фронтенд):** Electron, Vue 3 (Composition API), Ant Design Vue, Tailwind CSS, Pinia, Vue Router, i18next.

### Системная интеграция

- **Main / Renderer IPC:** безопасное межпроцессное взаимодействие через `contextBridge` с полной изоляцией (`contextIsolation: true`, `nodeIntegration: false`).
- **Dynamic Port Allocation:** автозапуск бэкенда с автоматическим сканированием свободных портов в диапазоне `3000–3100`.
- **System Tray:** закрытие окна скрывает приложение в трей; полное завершение — только через трей.
- **Automation Matrix (v2.0.0):** матрица Проекты×Профили с чекбоксами, групповые запуски (runs), история.
- **WebSocket:** реалтайм-статусы профилей, аутентификация через `?token=`.
- **Автообновление Electron отсутствует** — обновление MultiManager выполняется вручную.

## Структура проекта

```
MultiManager/
├── TS.md                     # ТЕХНИЧЕСКОЕ ЗАДАНИЕ
├── CHANGELOG.md              # История изменений по версиям
├── ToDo.md                   # Реестр нереализованного функционала
├── TASK.md                   # Текущая задача разработки
├── package.json              # Зависимости бэкенда и скрипты
├── vitest.config.js          # Vitest
├── src/                      # БЭКЕНД (Core-движок)
│   ├── index.js              # Точка входа (постоянный API-токен из system_config)
│   ├── core/                 # Express app, WebSocket
│   ├── api/                  # REST API (auth, profiles, proxies, cookies, browser, ...)
│   ├── executor/             # RunExecutor (spawn, parallel limit)
│   ├── db/                   # SQLite (WAL, schema, queries)
│   ├── fingerprint/          # Генератор отпечатков
│   ├── proxy/                # Парсинг, чекер, ротация прокси
│   ├── cookie/               # Инжекция/экспорт сессий
│   ├── typing/               # Human-like Typing (CDP)
│   ├── multi-control/        # Синхронизация окон
│   ├── os-input/             # Захват ввода (CDP + C++ WH_KEYBOARD_LL)
│   ├── logger/               # Pino (core.log + profile_[ID].log)
│   └── utils/
├── gui/                      # ФРОНТЕНД (Electron + Vue 3)
│   ├── package.json          # Зависимости GUI
│   ├── vite.config.js
│   ├── tailwind.config.js
│   └── src/
│       ├── main/             # Electron Main Process
│       │   ├── index.js      # Окно, IPC, graceful shutdown
│       │   ├── tray.js       # Системный трей
│       │   ├── core-manager.js # Fork Core, динамические порты
│       │   ├── browser-manager.js # CloakBrowser check/install
│       │   ├── keyboard-hooks.js # OS-level keyboard hooks
│       │   └── pty.js        # PTY-терминал (IPC tail -f)
│       ├── preload/          # Контекстный мост IPC
│       ├── shared/errors.js  # Коды ошибок
│       └── renderer/         # Vue 3 App (views, components, stores, i18n)
└── tests/                    # Vitest
    ├── unit/                 # Unit-тесты
    └── integration/          # Интеграционные тесты
```

## Быстрый старт (разработка)

```bash
# Установка зависимостей
npm install
cd gui && npm install && cd ..

# Сборка нативного addon (hooks.node для OS keyboard hooks)
npm run build:native

# Запуск (Electron GUI + Core бэкенд автоматически)
npm run dev

# Прогон тестов
npm test
```

## API-токен

API-токен хранится постоянно:

1. Приоритет источников: `--api-token=...` → env `API_TOKEN` → сохранённый `system_config.api_token` → генерация нового (только при отсутствии сохранённого).
2. В обычном режиме токен генерируется один раз при первом запуске, сохраняется в БД и переиспользуется при перезапусках.
3. Ручной standalone-запуск с override:

```bash
API_TOKEN=YOUR_SECRET_TOKEN node src/index.js
# или с портом: API_TOKEN=YOUR_SECRET_TOKEN PORT=3005 node src/index.js
```

Токен копируется из статус-бара GUI; ротация доступна в Settings → **Regenerate API Token**.

## Настройки: вкладки и масштаб интерфейса

Страница настроек разбита на вкладки: **Основные** (сервер/токен, тема, язык, масштаб), **Автоматизация** (пути stAuto0/Python, лимиты, Telegram, проекты), **Хранилище** (папка профилей), **Браузер** (путь CloakBrowser), **Данные** (папки данных — датасеты).

Масштаб интерфейса 50–200%: горячие клавиши **Ctrl+=** (увеличить), **Ctrl−** (уменьшить), **Ctrl+0** (сбросить) и слайдер в «Основных». Значение сохраняется между запусками. Масштабируются шрифты, иконки и сетки всего окна MultiManager; на браузерные профили масштаб не влияет.

**Поиск Ctrl+F** работает на любой странице GUI: панель поиска подсвечивает совпадения, показывает счётчик и позволяет переходить между ними Enter/Shift+Enter (Esc — закрыть). Поведение окон браузерных профилей при этом не меняется.

## CloakBrowser

```bash
npx cloakbrowser install   # Установка
npx cloakbrowser info      # Версия и путь
npx cloakbrowser update    # Обновление (отдельно от MultiManager)
```

GUI автоматически проверяет наличие CloakBrowser при первом запуске. Установка из GUI (диалог первого запуска или Settings → Браузер → «Установить / Обновить CloakBrowser») **не требует системных Node.js/npm** — встроенный CLI исполняется через Electron. Системный Node нужен только для ручного пути `npx cloakbrowser install/update`. Статусы (CloakBrowser, CLI, Node.js, npm) видны в диагностике вкладки «Браузер».

Если браузер лежит в нестандартном месте, укажите путь к `chrome.exe` в Settings → Браузер → «CloakBrowser (chrome.exe)» (кнопка «По умолчанию» возвращает автоопределение в `~/.cloakbrowser`). Если указанный файл пропал, запуск профиля завершится понятной ошибкой — молчаливого отката на автопоиск нет.

## Массовый запуск профилей

Выбранные в списке профили запускаются параллельно: лимит одновременных запусков настраивается в Settings → Automation → «Параллельный запуск профилей» (1–10, по умолчанию 3). Ошибка запуска одного профиля не прерывает запуск остальных.

Для automation-runs действует отдельная настройка «Задержка старта профилей, сек (мин — макс)» (Settings → Автоматизация): между стартами любых двух профилей выдерживается случайная пауза N1..N2 секунд (0/0 — выключено), чтобы профили не стартовали одновременно.

На странице Runs в строке группы аккаунта есть кнопка «Запустить» — профиль стартует прямо из прогона, без перехода на страницу профилей; если уже запущен — предупреждение. Кнопка «Отчёт» в строке ранса сохраняет один `.txt`: сводка прогона, таблица задач и содержимое всех логов с разделителями. Клик по квадрату задачи (включая красный) открывает модалку ошибки с ресайзом и кнопкой «Копировать»; «Открыть лог» поднимает файл лога. В строках расписаний кнопка «Редактировать задачи» и кнопка Edit у ранса открывают матрицу уже с отмеченными задачами.

## Синхронизация окон (Multi-Control)

Кнопка Sync: клик сразу запускает синхронизацию, главным становится самое верхнее-левое окно; наведение на кнопку открывает меню выбора главного окна вручную. Если главное окно закрыто (крестиком или остановкой профиля), роль главного автоматически переходит к окну справа от него, при отсутствии — к самому левому окну следующего ряда ниже, затем — к самому верхне-левому из оставшихся; GUI показывает сообщение о смене. Когда других окон не остаётся, синхронизация останавливается.

## Telegram-уведомления

MM может присылать события автоматизации в Telegram: пропущенные слоты расписаний
(с кнопками «Выполнить / Отклонить» прямо в чате), завершение прогонов, провалы задач
и сбои шедулера. Настройка — Settings → Automation: тоггл, токен бота от @BotFather
и список разрешённых chat_id. Без токена модуль выключен и не делает сетевых вызовов.

Команда `/runs` показывает до 15 последних прогонов одной строкой
(`✅ 23.11 18:03 Run … | 👥29 ✅28 ❌1 🔄0 ⏳0`). Каждая строка списка — кнопка:
нажатие открывает действия в два ряда (запуск/стоп, дублирование, повтор, детали, упавшие), а
«Детали» присылают таблицу аккаунты × проекты со статусами задач и пагинацией.
Подробная инструкция — [docs/TELEGRAM.md](docs/TELEGRAM.md).

## Сборка Windows Installer / Portable

```bash
# Предварительно собрать нативный addon
npm run build:native

# Собрать GUI
cd gui && npm install && npm run build
# Результат: gui/release/
#   MultiManager Setup 1.x.x.exe  — NSIS installer
#   MultiManager 1.x.x.exe        — Portable (single file)
```

Production-сборка выполняется без публикации: `npm run build -- --publish never`. Публикация release-артефактов — только вручную, по инструкциям [docs/DEPLOY.md](./docs/DEPLOY.md) и [docs/CICD.md](./docs/CICD.md).

## Скрипты

| Скрипт | Описание |
|--------|----------|
| `npm run dev` | Бэкенд с авто-рестартом (`node --watch`) |
| `npm start` | Production запуск Core |
| `npm test` | Все Vitest-тесты |
| `npm run test:api` | Интеграционный API-тест |
| `npm run test:all` | Vitest + API-тест |
| `npm run build:native` | Сборка hooks.node (node-gyp rebuild) |
| `npm run lint` | ESLint для src/ |
| `npm run typecheck` | TypeScript-проверка |

## Интеграция с ИИ-Агентами (API Руководство)

Все запросы содержат `Authorization: Bearer <TOKEN>`.

### 1. Запуск профиля

```
POST http://127.0.0.1:{PORT}/api/browser/{profile_id}/start
```

**Ответ:**
```json
{
  "status": "success",
  "profile_id": "8f3b201a-cb41-4c12-8671-50e50f3b4d11",
  "pid": 14208,
  "cdp_port": 9331,
  "ws_endpoint": "http://127.0.0.1:9331"
}
```

> **Примечание:** `ws_endpoint` содержит реальный CDP-порт CloakBrowser (динамический). Статус профиля переходит в `running` только после обнаружения CDP-порта.

### 2. Подключение (Python / Playwright)

```python
import asyncio
from playwright.async_api import async_playwright

async def run_ai_agent():
    ws_endpoint = "http://127.0.0.1:9331"  # реальный CDP-порт из /start

    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws_endpoint)
        context = browser.contexts[0]
        page = context.pages[0] if context.pages else await context.new_page()

        await page.goto("https://realsite.com")
        print(await page.title())
        await browser.close()

asyncio.run(run_ai_agent())
```

### 3. Human-like Typing (CDP)

```
POST http://127.0.0.1:{PORT}/api/browser/{profile_id}/type
Content-Type: application/json
{ "text": "MySecretPassword123" }
```

**Ответ:** `{ "status": "success" }`

### 4. Multi-Control API

| Метод | Путь | Описание |
|-------|------|----------|
| `GET` | `/api/multi-control/status` | Текущее состояние |
| `POST` | `/api/multi-control/start` | Активация `{ "masterId": "uuid" }` |
| `POST` | `/api/multi-control/stop` | Остановка |
| `POST` | `/api/multi-control/slave/add` | Добавить slave |
| `POST` | `/api/multi-control/slave/remove` | Удалить slave |
| `GET` | `/api/multi-control/cdp-status` | Статус CDP |
| `POST` | `/api/multi-control/focus-windows` | Окна на передний план |
| `POST` | `/api/multi-control/os-keyboard` | Приём OS-level хуков |

### 5. Массовый импорт профилей

```
POST http://127.0.0.1:{PORT}/api/profiles/batch
Content-Type: application/json
{
  "accounts": [
    { "name": "Worker #1", "platform": "windows", "timezone": "Europe/Berlin" },
    { "name": "Worker #2", "platform": "macos", "timezone": "Asia/Tokyo" }
  ]
}
```

**Ответ (201):** Массив созданных профилей (одна транзакция, автооткат при ошибке).

### 6. Полный цикл

```python
import requests, asyncio
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:3000"
HEADERS = {"Authorization": "Bearer YOUR_TOKEN"}

# 1. Создаём профиль
profile = requests.post(f"{BASE}/api/profiles", headers=HEADERS, json={
    "name": "AI Worker #1", "platform": "windows"
}).json()

# 2. Запускаем браузер
start = requests.post(f"{BASE}/api/browser/{profile['id']}/start", headers=HEADERS).json()
ws = start["ws_endpoint"]

# 3. Подключаемся и работаем
async def work():
    async with async_playwright() as p:
        browser = await p.chromium.connect_over_cdp(ws)
        page = browser.contexts[0].pages[0]
        await page.goto("https://example.com")
        await browser.close()

asyncio.run(work())

# 4. Останавливаем
requests.post(f"{BASE}/api/browser/{profile['id']}/stop", headers=HEADERS)
```

## Пакетное создание и распределение почт

На странице профилей можно создать пакет последовательных `auto_NNN`: указать количество (1–500), начальный номер, часовой пояс, включённое расширение Zerion и общий пароль кошелька. Профили получают имя, часовой пояс, расширение, пароль и публичные EVM/Solana-адреса; при включённом назначении доступной почты заполняется `email`. Распределение почт заполняет только пустой `email` выбранных профилей, а без выбора — профилей с пустой почтой. Заполненные адреса не перезаписываются; пароль почты, кошельки и соцсети при распределении не изменяются.

Окно операции показывает текущий этап, результаты по аккаунтам, ошибки и причины пропуска почт. Во время работы доступна остановка; её запрос не означает немедленного завершения. GUI обновляет статус каждые 1,5 секунды, а после итогового статуса обновляет список профилей и очищает пароль в форме. Повторное открытие окна находит активную операцию того же режима в текущем процессе MM. После перезапуска MM прежние статусы через API недоступны.

Контракты запросов и ошибок: [API](./docs/API.md#пакетная-настройка-аккаунтов).

## Директории хранения данных

| Платформа | Путь |
|-----------|------|
| Windows | `%APPDATA%/MultiManager/` |
| macOS | `~/Library/Application Support/MultiManager/` |
| Linux | `~/.config/MultiManager/` |

### Структура:

- `app.db` — SQLite (WAL). Профили (AES-256-GCM), прокси, куки, projects, runs, run_tasks, system_config.
- `profiles/{UUID}/BrowserData/` — сессии Chromium. Корень папки профилей можно перенести в любое место: Settings → Хранилище → «Папка профилей» (кнопка «По умолчанию» возвращает стандартный путь). Данные автоматически не переносятся — перенесите папку вручную; смена запрещена при запущенных профилях. Настройка хранится в `app.db` и сохраняется при переустановке приложения.
- `extensions/` — установленные расширения Chrome.
- `logs/core.log`, `logs/profile_[ID].log` — логи.
- `backups/` — бэкапы app.db (rolling 7 дней).

Сид-фразы не должны попадать в БД, API, логи или память GUI MultiManager. Резервная копия базы MM не содержит сид-фраз.

## Обслуживание хранилища

Вкладка Settings → **Хранилище**:

- **Статистика хранилища** — модалка с размерами папок профилей (общий итог и по каждому профилю, число файлов). Пересчёт запускается **только кнопкой** «Пересчитать»: фоновый скан с прогрессом и остановкой, результат кэшируется — при открытии окна показывается последний скан, автопересчёта нет (200 профилей × сотни тысяч файлов не сканируются сами).
- **Очистить кэш** — модалка выбора профилей (выборочно или все). Удаляются только регенерируемые кэши группы A: `Cache`, `Code Cache`, `GPUCache`, `DawnGraphiteCache`, `DawnWebGPUCache`, `GrShaderCache`, `ShaderCache`, `GraphiteDawnCache`, `BrowserMetrics`, `Crashpad`. Cookies, Local/Session Storage, IndexedDB, Service Worker, Login Data, расширения и Preferences **не трогаются никогда**. Запущенные профили пропускаются; операция фоновая, с прогрессом, остановкой и отчётом об освобождённом месте.
- **Папки без записи в БД** — каталоги в корне профилей, которых нет в базе (и не используемые через индивидуальный путь профиля). Список с размерами из скана статистики, выборочное или массовое удаление с подтверждением. Каталог живого профиля, referenced-каталог, symlink и сам корень удалить нельзя.
- **Бэкапы БД** — список бэкапов (создаются при каждом старте Core, хранятся 7 дней), «Создать и скачать», «Восстановить из файла». Восстановление безопасное: проверка файла → safety-бэкап текущей базы → перезапуск Core → замена на старте; при ошибке — автоматический откат. Запрещено при запущенных профилях и активных прогонах.

## Папки данных (датасеты)

Вкладка Settings → **Данные**: несколько именованных папок данных (датасетов) на одном приложении — со своими настройками, профилями и прогонами. Первая запись — «По умолчанию» (стандартная папка приложения, `%APPDATA%/MultiManager/`).

- **Добавить** — «Выбрать папку» (уже существующую) или «Создать новую»; **переименовать** и **убрать из списка** можно любую запись (кроме «По умолчанию») — из списка, файлы в папке не удаляются.
- **Переключение** — выбор радиокнопки с подтверждением: ядро перезапускается на выбранной папке (перезагрузка интерфейса). Переключение запрещено, пока есть запущенные профили или активные прогоны (`GET /api/settings/dataset/switchable` → 409 с причиной).
- Если активная папка не найдена (например, после переноса на другой компьютер), приложение стартует с данными по умолчанию и показывает предупреждение с кнопкой перехода к настройкам.
- **Перенос:** папку данных можно целиком перенести на другой компьютер (отдельная установка MultiManager → вкладка «Данные» → «Выбрать папку» → переключиться). Одновременная работа двух работающих экземпляров MultiManager на одной папке (общая папка в сети/синхронизация) не поддерживается: SQLite допускает только один активный писатель.

## Коды ошибок API

| Код | Описание |
|-----|----------|
| 200 | Успешный запрос |
| 201 | Ресурс создан |
| 400 | Неверный запрос (валидация) |
| 401 | Не авторизован |
| 404 | Ресурс не найден |
| 409 | Конфликт (профиль запущен/остановлен) |
| 412 | Прокси недоступен |
| 500 | Внутренняя ошибка сервера |
| 502 | Ошибка ротации прокси / CDP порт не найден |

## Документация

| Файл | Описание |
|------|----------|
| [TS.md](./TS.md) | Полное ТЗ MultiManager |
| [ToDo.md](./ToDo.md) | Реестр нереализованного функционала |
| [TASK.md](./TASK.md) | Текущая задача разработки |
| [CHANGELOG.md](./CHANGELOG.md) | История изменений |
| [docs/DATABASE.md](./docs/DATABASE.md) | Схема БД (таблицы, индексы, триггеры) |
| [docs/API.md](./docs/API.md) | REST API Reference |
| [docs/API.en.md](./docs/API.en.md) | REST API Reference (English) |
| [docs/API.zh.md](./docs/API.zh.md) | REST API Reference (中文) |
| [docs/DEPLOY.md](./docs/DEPLOY.md) | Сборка и развёртывание |
| [docs/CICD.md](./docs/CICD.md) | CI/CD пайплайн |
| [docs/MULTI-CONTROL.md](./docs/MULTI-CONTROL.md) | Архитектура синхронизации окон |

## Лицензия

ISC
