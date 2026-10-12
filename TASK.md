# TASK — ТЗ-2. Фоновая проверка прокси при распределении + динамический лимит

## 1. Цель
Убрать суммарный таймаут `POST /api/proxies/distribute/preview` при 50–200 прокси.
Сейчас preview синхронный и последовательный, клиент рвёт запрос через 30 с, сервер при этом продолжает писать в БД молча.
Нужно: фоновая операция как `account-setup` (`202 + polling + stop`) + динамический суммарный лимит `N × 10с / parallel + 60с` + настраиваемый `parallel` в Settings.

Очередь остальных согласованных ТЗ — в начале `ToDo.md` (ТЗ-3, ТЗ-4, ТЗ-5, ТЗ-6). В этой задаче делаем только ТЗ-2.

## 2. Исходное состояние (подтверждено кодом)
- `src/api/proxies.js:57-93` — `POST /distribute/preview` идёт строго по одному: `performProxyCheck` → `persistProxyCheckResult` → следующий. На один прокси: `rotateProxy` 10 с (`src/proxy/index.js:254`) + `sleep 3000` (`proxies.js:12`) + `checkProxy` 10 с, для `http` до 2 попыток = до 20 с (`proxy/index.js:230-251`) + `getTimezoneByIp` 5 с (`proxy/index.js:326`, вызывается в `persistProxyCheckResult`). Итого худший случай ~30+ с на один прокси, на 50–200 — минуты.
- `gui/src/renderer/api/client.js:15` — `axios timeout: 30000` на весь preview-запрос. Отсюда «добавил прокси — начала вылетать ошибка таймаута 30 с».
- Пер-прокси пропуск медленных уже есть (10 с → `failed`), но суммарно не спасает.
- `POST /api/proxies/distribute` (`proxies.js:95-135`) — синхронный, оставляем как есть, вызывается после preview по `working_proxy_ids` с валидацией источника режима (`used`/`all`).
- Эталон фонового режима: `src/api/account-setup.js:47-115` — `spawnOperation`, `operations Map`, `202 + GET / + GET /:id + POST /:id/stop`, `publicOperation` без секретов, polling из GUI каждые 1.5 с (`AccountSetupModal.vue:38`).

## 3. Граница задачи
Входит:
- фоновый `preview` с прогрессом и остановкой;
- динамический суммарный лимит и пер-прокси 10 с без изменений;
- новый параметр `proxy_check_parallel` в `system_config` + Settings GUI;
- переделка `Proxies.vue` + `stores/proxies.js` под новый поток;
- тесты + `docs/API.md` (ru как минимум, en/zh — тем же патчем если есть генератор, иначе только ru + пометка).
Не входит:
- изменение логики `checkProxy`/`rotateProxy`/`getTimezoneByIp` (кроме вызова через пул и, опционально, пропуска timezone в preview — см. п.5);
- изменение `POST /distribute` (назначение, транзакция, циклическое неиспользование внутри цикла);
- ТЗ-3…ТЗ-6.

## 4. Функциональные требования
1. `POST /api/proxies/distribute/preview` стартует операцию и сразу возвращает `202 {id, mode, status:'running', stage:'queued', ...}`. Повторный POST с тем же `id` (если клиент передал) возвращает `202` с текущей операцией (идемпотентность как в `account-setup.js:106-109`). Без `id` — генерировать `uuidv4`.
2. Статус: `GET /api/proxies/distribute/preview` (список активных/последних) и `GET /api/proxies/distribute/preview/:id` → `{id, mode, status: running|completed|failed|stopped, stage, checked_count, working_count, failed_count, profiles_count, working_proxy_ids, error?, created_at, completed_at}`. `working_proxy_ids` отдавать и в процессе (нарастающе), и в финале.
3. Остановка: `POST /api/proxies/distribute/preview/:id/stop` → `stop_requested`, воркеры прекращают брать новые прокси, уже летящую проверку не рвём насильно, дожидаемся её таймаута (10 с), статус `stopped`. Повторный stop → `409`. Stop несуществующей → `404`.
4. После `completed` GUI показывает то же подтверждающее окно, что сейчас (`ConfirmDeleteModal` в `Proxies.vue:109-117`), и по подтверждению вызывает без изменений `POST /api/proxies/distribute {mode, working_proxy_ids}`.
5. Перезапуск Core: операции preview в памяти сбрасываются (как `account-setup` — Map процесса). Восстановление из журнала не обещаем и не делаем. В `GET /:id` после рестарта — `404`.

## 5. Бэкенд: детали реализации
- Менеджер операций в `src/api/proxies.js` (или новый `src/api/proxy-distribute.js`, роуты монтировать туда же): `Map<id, operation>`, поля как в п.4 + `mode`, `sourceIds`, `stop_requested`.
- Источник кандидатов — как сейчас: `getSourceProxyIds(mode)` → `getSourceProxyRows` (`proxies.js:44-53`). Снапшот `sourceIds` фиксировать на старте.
- Параллелизм: пул воркеров шириной `parallel` (читать из `system_config.proxy_check_parallel` на старте операции). Пер-прокси таймауты не менять: `checkProxy(..., 10000)`, `rotateProxy(..., 10000)`, sleep 3 с после успешной ротации оставить. Ошибка отдельного прокси (включая `isRotationError`) → `failed_count++`, batch не прерывается.
- `persistProxyCheckResult` оставить, но решить и зафиксировать в коде один вариант: либо вызывать как сейчас (с `getTimezoneByIp`), либо пропустить timezone в preview ради скорости и обновлять `location` только в `/:id/check`. Рекомендовано — пропустить в preview (экономия до 5 с на каждый рабочий), явно указать решение в PR.
- Credentials (`username/password`) не возвращать в статусах и не логировать (как сейчас в `distribute`). В лог писать только `proxyId`, `mode`, счётчики (`logger.info`), без host/port/user.
- Динамический суммарный лимит: `totalMs = ceil(N × 10000 / parallel) + 60000`. Это не обрыв HTTP, а сторожевой таймер операции: по истечении — прекратить брать новые прокси, финализировать с тем, что проверено (`status completed`, частичные `working_proxy_ids`), в ответе выставить `truncated: true` + `checked_count`. Значение вернуть в статусе (`time_budget_ms`, `truncated`).
- Конфликт параллельных preview: если уже есть `running`-операция того же `mode`, новый POST → `409 {code:'ALREADY_RUNNING', operation_id}` (GUI предложит открыть активную). Разных `mode` это тоже касается — максимум одна активная preview-операция на процесс (упрощение, зафиксировать в docs).
- Валидация тел через `zod` в `src/api/validate.js`: расширить `distributePreviewSchema` (`{mode, id?}`), добавить схемы статуса/stop. Ошибки — `400` в формате `validate()`.

## 6. Настройка `proxy_check_parallel`
- Ключ `system_config.proxy_check_parallel`, integer `1..10`, дефолт `5`.
- Миграция/сид при старте по образцу `ensureGlobalParallelLimitDefault` (`src/db/schema.js:543-550`): `INSERT OR IGNORE ... '5'`.
- `GET /api/settings/automation` отдаёт `proxyCheckParallel`, `PUT` принимает и валидирует `1..10 → 400` иначе. Хранить оба нейминга не нужно, только snake `proxy_check_parallel`; в GUI маппить.
- GUI: поле в Settings → Automation рядом с `global_parallel_limit`, подсказка «применяется к следующему preview, текущий не меняет ширину».

## 7. Фронтенд
- `gui/src/renderer/stores/proxies.js`: `previewProxies(mode)` → `202` + `id`; `getPreview(id)`; `stopPreview(id)`; `distributeProxies(mode, ids)` без изменений.
- `gui/src/renderer/views/Proxies.vue`: кнопки `handleDistributeUsed/All` стартуют операцию, открывают прогресс-модалку в стиле `AccountSetupModal.vue` (этап, `checked/working/failed`, profiles, кнопка Stop, polling 1.5 с, повторное открытие цепляет активную операцию того же режима). Ошибка `ALREADY_RUNNING` → открыть активную вместо новой. Клиентский `axios timeout 30 с` для polling-запросов статуса не должен убивать UX: статус-запросы короткие; сам preview больше не висит на одном HTTP.
- i18n `ru/en/zh`: ключи для стадий/ошибок (`previewRunning`, `previewStopped`, `previewTruncated`, `alreadyRunning`), русский обязателен.

## 8. Контракт API (итог)
- `POST /api/proxies/distribute/preview {mode:'used'|'all', id?: uuid}` → `202 {id, mode, status, stage, checked_count:0, working_count:0, failed_count:0, profiles_count, working_proxy_ids:[], time_budget_ms, truncated:false}`; `409` при активной.
- `GET /api/proxies/distribute/preview/:id` → `200` тот же объект + `completed_at/error` по готовности; `404`.
- `POST /api/proxies/distribute/preview/:id/stop` → `200` операция со `status stopped`; `404/409`.
- `POST /api/proxies/distribute` — без изменений контракта.
- Ошибки валидации — `400 {error, details}` через общий `validate`.

## 9. Тесты (обязательно)
- unit: формула бюджета (`N×10000/parallel+60000`), снапшот источника `used` vs `all`, идемпотентность по `id`, `409 ALREADY_RUNNING`, stop переводит в `stopped` и больше не берёт новые, `truncated:true` при исчерпании бюджета, `working_proxy_ids` только из источника режима.
- integration (vitest, supertest): старт → polling до `completed` на моках `checkProxy/rotateProxy` (не ходить в сеть), stop в середине, затем `distribute` по выданным ids; проверка `parallel` из `system_config` (подмена значения между кейсами); секреты прокси отсутствуют в ответах статусов.
- GUI-тест store (`tests/unit/gui-proxies-store.test.js` дополнить): `preview → 202`, polling, stop.
- Ручная приёмка: 200 записей в `proxies` (моки), preview завершается без клиентского таймаута, медленные → failed.

## 10. Документация
- `docs/API.md` (и `API.en.md`/`API.zh.md` тем же патчем): заменить описание синхронного preview на фоновый поток, добавить три эндпоинта, поля статуса, `409 ALREADY_RUNNING`, формулу бюджета, `proxy_check_parallel`. Старый пример ответа синхронного preview удалить, не оставлять двух версий.
- `CHANGELOG.md`: одна запись без деталей реализации (только поведение).

## 11. Критерии приёмки
- [ ] 200 прокси: ни один HTTP не висит дольше ~2 с (старт/status/stop короткие), клиентского таймаута 30 с нет.
- [ ] Медленный прокси (>10 с) → `failed`, остальные проверяются; счётчики сходятся (`checked = working + failed`).
- [ ] `proxy_check_parallel` читается из конфига, меняется из Settings (1..10), применяется со следующего preview.
- [ ] Stop останавливает взятие новых, статус `stopped`, `distribute` после stop работает с частичным списком.
- [ ] Бюджет `N×10/parallel+60с` при исчерпании даёт `completed + truncated:true`, а не вечное висение.
- [ ] Повторный старт при активной → `409` + GUI открывает активную.
- [ ] Credentials нигде не возвращаются/логируются; `git diff --check` чист; unit+integration зелёные.
- [ ] Поведение `POST /distribute` не изменилось (транзакция, порядок `profiles.number`, цикличность, пустой набор → 400 без записи).

## 12. Риски и запреты
- Не менять `checkProxy`/`rotateProxy` таймауты 10 с и sleep 3 с без отдельного согласования.
- Не писать host/port/user/pass в логи и статусы.
- Не обещать восстановление операций после рестарта.
- Параллельные проверки ходят в сеть — держать ширину ≤10, моки в тестах обязательны (реальные `api.ipify.org` в CI запрещены).
