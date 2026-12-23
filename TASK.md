# TASK — ТЗ-16. Прокси: очистка у аккаунта и распределение выбранным

Источник требований: `ToDo.md`, ТЗ-16 (п. 5, 10) — детали согласованы ранее.
Программа из 5 шагов: реализация → тесты → документация → проверка.
Коммит после каждого шага, без push. Версия **не бампается** (явного указания нет).

## Согласованные решения (из ToDo.md ТЗ-16)

1. **П.10 — распределение выбранным:** `profile_ids[]` (+ `only_without_proxy`)
   в `POST /api/proxies/distribute(/preview)`; кнопка «Распределить прокси» на
   Profiles по bulk-паттерну (`selectedRowKeys`) + галка «только без прокси».
   Источник — radio «Все прокси / Используемые» (как два режима на странице Proxies).
2. **П.5 — очистка прокси:** `a-select allow-clear` ставит `undefined`, JSON
   выбрасывает `proxy_id` → бэкенд сохраняет старый прокси. В `ProfileModal.handleOk`
   нормализовать `undefined → null` (бэкенд чистит по `null`: `src/api/profiles.js:255`).
3. Флоу распределения на Profiles повторяет страницу Proxies:
   модалка выбора → `ProxyPreviewModal` (фоновая проверка прокси) → подтверждение →
   distribute → обновление списков.
4. ТЗ-14 и ТЗ-15/ТЗ-17 не трогаем.

---

## Шаг 1. Бэкенд: `profile_ids` и `only_without_proxy`

### Требования
1. `src/api/validate.js`: `distributePreviewSchema` и `distributeSchema` —
   опциональные `profile_ids: uuid[] (1..500)` и `only_without_proxy: boolean`.
2. `src/api/proxies.js`:
   - общий хелпер целевых профилях: все → фильтр по `profile_ids` (только
     существующие) → фильтр «только без прокси»;
   - `startPreviewOperation` принимает опции, `profiles_count` — размер целевой
     выборки; опции попадают в публичный статус операции;
   - `POST /distribute` строит назначения только по целевой выборке; пусто → 400;
   - без `profile_ids`/`only_without_proxy` поведение не меняется.

### Критерии приёмки
- [x] Preview с `profile_ids`/`only_without_proxy` показывает корректный `profiles_count`.
- [x] Distribute назначает прокси только целевой выборке; иначе — как раньше.
- [x] Пустая целевая выборка → 400 с понятной ошибкой.
- [x] Тесты зелёные (44/44 в proxy-distribution.test.js).

---

## Шаг 2. Очистка прокси у аккаунта (ProfileModal)

### Требования
1. `gui/src/renderer/views/ProfileModal.vue`, `handleOk`: если `form.proxy_id`
   стал `undefined` (allow-clear) — отправлять `null`, чтобы бэкенд очистил прокси.
2. Создание профиля без прокси тоже уходит с `proxy_id: null` (не `undefined`).

### Критерии приёмки
- [x] Снятие прокси крестиком в модалке сохраняется (прокси у аккаунта очищается).
- [x] Тест фиксирует нормализацию в `handleOk` (gui-proxy-bulk.test.js).

---

## Шаг 3. GUI: распределение прокси выбранным аккаунтам

### Требования
1. `Profiles.vue`: кнопка «Распределить прокси» в bulk-панели (disabled без
   выделения) → модалка: radio источник (все/используемые), галка «только без
   прокси», счётчик выделенных → «Далее».
2. `ProxyPreviewModal.vue`: пропсы `profileIds`/`onlyWithoutProxy` → тело
   `POST /distribute/preview`; при восстановлении активной операции сверять
   выборку (не подхватывать чужую).
3. После preview с `working_count > 0` — подтверждение (паттерн Proxies:
   «Будет выполнено распределение по N аккаунтам») → `distribute` с теми же
   опциями → `distributeSuccess` → обновить `profilesStore`/`proxiesStore`.
   `working_count === 0` → ошибка, без distribute.
4. `stores/proxies.js`: `previewProxies(mode, opts)` и
   `distributeProxies(mode, workingProxyIds, opts)` — проброс опций.
5. i18n ru/en/zh: кнопка, модалка, radio, галка, счётчик.

### Критерии приёмки
- [x] Выбрали аккаунтов → «Распределить прокси» → галка/источник → проверка →
      подтверждение → прокси назначены только выделенным.
- [x] Галка «только без прокси» не трогает аккаунты с прокси.
- [x] Отмена/закрытие на любом шаге ничего не меняет.
- [x] Тесты gui-паттернов зелёные (76/76 в gui-proxy-bulk + gui-proxies-store +
      proxy-distribution).

---

## Шаг 4. Документация

### Требования
1. `CHANGELOG.md` (Unreleased): обе возможности.
2. `docs/API.md` + `API.en.md` + `API.zh.md`: новые поля `profile_ids`,
   `only_without_proxy` в `distribute/preview` и `distribute`.
3. `ToDo.md`: ТЗ-16 → «В РАБОТЕ (см. TASK.md)»; ТЗ-14 → «ВЫПОЛНЕНО (v1.12.0)».

### Критерии приёмки
- [x] Документация синхронна ru/en/zh (CHANGELOG Unreleased, API.md ×3 — `profile_ids`/
      `only_without_proxy` в preview и distribute, ToDo.md: ТЗ-14 → v1.12.0,
      ТЗ-16 → выполнено).

---

## Шаг 5. Проверка

### Требования
1. `npm test` (полный), `npm run lint` (0 errors), `git diff --check`.
2. Коммит шага.

### Критерии приёмки
- [x] Сьют зелёный (119 файлов, 2075 passed / 5 skipped), линт 0 errors
      (106 warnings), `git diff --check` чистый.
