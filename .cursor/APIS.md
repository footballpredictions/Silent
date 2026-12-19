# APIS — Silent VPN

## План маршрута: прямое подключение не равно подтверждённому UDP (2026-11-09)

В `GET /api/admin/hive/availability` report.relay_plan и hops добавлено optional `ru_udp_status`: `unverified|reachable|unreachable`. Прежний action=direct сохраняется при отсутствии достоверных измерений как default, а не утверждение доступности. При unverified UI явно подписывает это и не показывает «UDP доходит». Ping, pending и одиночный отказ не подтверждают блокировку UDP. Незавершённые dry-run relay plans пересчитываются из сохранённых измерений при чтении, без изменения timestamp/архива или запуска новых проб. `executed` остаётся false; Endpoint/туннели не применяются. TCP9100 замечания оцениваются отдельно от VPN.

## Качество общего онлайна и границы проверки доступности (2026-11-09)

`GET /api/admin/stats` users и `GET /api/admin/hive/summary` дополнены optional `online_status` (`fresh|stale|unknown`), `online_snapshot_at`, `online_observed_at` (Unix seconds), `online_stale_nodes`, `online_unknown_nodes`. `connected_devices` / `total_online_vpn` / `total_online_all` равны null при неизвестном общем итоге; это не ноль. `/api/admin/hive/cells` сохраняет integer online_count/total_online_count для совместимости и добавляет optional online_status/online_observed_at; новый UI скрывает число при unknown.

Пропавшее `/v1/status` не заменяет измеренный онлайн числом is_connected из БД: до90с используется последнее подтверждённое измерение этой ноды с явным stale, далее unknown. Неуспешные опросы и чтения кеша не продлевают срок измерения. Новые успешные уменьшения/ноль отображаются сразу; shared Redis snapshot и старый scalar обновляются атомарно с защитой от старого параллельного сбора. При штатном отсутствии fresh snapshot обновление запрашивается не реже чем через20с следующего полла. Это только admin presentation; WG/WDTT/подписки/клиентские DTO не изменены.

Availability UI показывает число фактических/запрошенных точек РФ и отдельно обозначает проверку IP/API: успешный ping/TCP/API не равен подтверждённой VPN-сессии с передачей данных. Прежние conservative verdicts/классификатор/автосмена IP/портов сохранены. Подробнее `backend/research/2026-11-09-online-snapshot-hotfix.md`.

## Аналитика промокодов: оплаты и активность (2026-11-03)

`GET /api/admin/promo` сохраняет use_count/max_uses как число применений при оплате/лимит, добавляет users_count/paid_users_count/subscribed_users_count/paid_active_users_count. Новый read-only promo_analytics объединяет уникальные пары user_id+нормализованныйкод из pending_promo_code, Payment.promo_code и Subscription.promo_code. После успешной оплаты pending-код очищается прежним способом, но пользователь остаётся в аналитике через историю платежа. Никаких изменений квоты, сумм, скидок, checkout/notification или подписок.

`GET /api/admin/bonuses/stats` дополнен promo_campaigns и promo_summary (уникальные пользователи, без двойного счёта нескольких кодов); прежние referral/pending поля сохранены. `GET /api/admin/bonuses/promo-users?code=...&activity=all|paid|paid_active|unpaid&offset=0&limit=50`: admin auth, limit1..100, items/total/summary. В items email/display_id, код, даты регистрации/активности, оплаченная сумма/число/последняя дата, действующая подписка/срок, paid_active_7d, vpn_online. Оплаты — только completed с положительным paid_amount (fallback amount); pending/expired/failed и бесплатная выдача не считаются оплатой. paid_active_7d — есть успешная оплата, действующая подписка и last_seen за7дней строго после первой оплаты; регистрация без оплаты не даёт этот статус. Это активность приложения, не измеренный объём трафика. VPNonline — существующий shared presence snapshot, без изменения WG/WDTT.

BonusesPage: отдельные показатели «Пользователи»/«Применения при оплате», переход по коду к общему списку, фильтры оплативших/оплативших с активностью/без оплат, процент оплативших, суммы/даты/подписки/активность, пагинация50, retry/loading/empty. Новые строки на телефоне отображаются целиком, desktop сохраняет прежнюю таблицу и стиль; остальные разделы не менялись. 8SQL/HTTP regression tests: RED5fail+1error→GREEN8, сохранённый payer послеconsumption, unique counts/пагинация/фильтры/admin401/pending≠paid/expired&stale≠retained. UI1280/390/build/detector[] PASS. Реальный «ЧЕЧИЛ»:11пользователей/10pending/1completed/3сдействующейподпиской/1paid+active, use_count1/max10000. Canonical2Python+UI/28preflight/33sourceguard/443+2083/4allowlist,health78мс/kick0 PASS. Live3GET200/noauth401, financialSHAexact,1358аккаунтов и5WDTT PID/NRestarts/ifindex/liveAllowedIPs/DNAT сохранены. Push этой задачи не поручен.

## Автоочистка Улья и неактивные аккаунты (2026-11-03)

`GET/POST /api/admin/settings/vps-cleanup`: прежние поля сохранены, добавлены optional `inactive_users_enabled` (defaultFalse), run_id/status/started_at/finished_at/error/result. Ручной run_now работает при enabled=False. Запрос атомарно ставит одну задачу, BackgroundTasks будит host service; timer1min — запасной запуск. UI опрашивает статус3с при выполнении/15с в покое, сохраняет черновики числовых настроек. `GET /api/admin/settings/vps-cleanup/inactive-preview` — предварительное число аккаунтов/устройств, cutoff, batch_limit100; только admin auth, без удаления. Включение очистки аккаунтов и ручной запуск с этой опцией требуют подтверждения в текущем UI.

Host использует secret-protected `POST /api/vpn/internal/vps-cleanup/claim`, `/inactive-users` сrun_id, `/meta` сrun_id/status/summary/result/error. Старый GET и legacy summary DTO остаются. AppSetting JSON jobrow+FORUPDATE и host flock не допускают параллельных запусков; ответы старых run_id отклоняются409, userphase/finalack идемпотентны. Нет новой таблицы/миграции. Первичная причина203/EXEC: пробелы перед shebang tick изdedent/heredoc; теперь явный Python ExecStart и header regression test.

Неактивность — строго более3календарныхмесяцев; также учитываются устройства, подтверждённые token grants, VKlink и платежи. Любая active Subscription с будущим expires_at, админы/ADMIN_LOGIN/BOOTSTRAP, DBconnected, pending/recent payments защищены. Перед удалением свежая read-only проверка WG+GETCONF на всех зарегистрированных сотах и Улье; ошибка любой ноды отменяет userphase целиком. До100 аккаунтов за запуск, parent/device locks+recheck+transactional cascade и UUIDdeny tombstones. Затем invalidate VPNaccess/manifest cache и штатная deny/manifest sync, без wg set/remove/restart. WDTT passwords.json/in-memory cache принудительно не переписывается (безопасного reload API нет); доступ удалённых UUID/FP отзывается через DB/deny, мёртвые WGextras уходят обычным GC.

Canonical публикация5Python+UI+5host artifacts прошла27preflight/34source guards; первый реальный прогон освободил4677.5МБ, journal4.0GB→132.3МБ, все6шаговok. Повторный реальный adminPOST→queued→succeeded с новымrun_id прошёл. Inactive option OFF,1463→1463 аккаунта,5WDTT PID/NRestarts/ifindex/liveAllowedIPs/DNAT unchanged;18новыхtests (1installer+17SQL/HTTP/runner), UI1280/390/build/detectorPASS. Push этой задачи не поручен.

## Диск выбранной соты на дашборде (2026-11-03)

`GET /v1/status` агента дополнен optional `disk_total_gb`, `disk_used_gb`, `disk_percent` для корневого диска хоста. Существующий status-cache/CPU/RAM/network/WDTT-поля сохраняются; ошибка чтения диска даётnull только этим метрикам. Backend fetch_worker_cell_load пропускает валидные finite/nonnegative числа (нулевое использование допустимо), а dashboard_system_for_node передаёт данные выбранной соты в прежние поля `system`. Старый агент без новых полей остаётся совместим. `/api/admin/stats?light=true&fast=true&node_id=UUID` теперь может показать существующий Disk ProgressBar; frontend/стили/прочие карточки не меняются. Защита от регрессии: test_cell_disk_metrics_unit.py, test_dashboard_node_stats_unit.py и runtime source guard dashboard_node_stats.

## Удаление промокода из админки (2026-11-03)

`DELETE /api/admin/promo/{promo_id}`: действующая admin-сессия, UUID,404 для неизвестного ID,200 при повторном удалении. Строка PromoCode остаётся для истории и завершения созданных платежей; `is_active=False`, `deleted_at` UTC. Добавочная nullable `promo_codes.deleted_at TIMESTAMP` мигрируется startup; GET `/api/admin/promo` исключает только строки с deleted_at, прежние inactive без удаления сохраняются. Public promo/check/checkout применяют прежний is_active gate; суммы/выданные подписки/история и счётчики при удалении не меняются. Активный UI BonusesPage для /promo и /bonuses: Trash2+тёмное подтверждение, отмена/Escape/busy/retry/error. Старый неиспользуемый PromoPage не менялся. DELETE действительного production-промокода в QA не вызывается: реальныеHTTPпроверки только на отсутствующемUUID послеDBпроверки.

## Локальное восстановление API на сотах (2026-11-03)

Добавлен encrypted `offline_api` в существующий `/v1/sync-manifest`, опциональный/по умолчанию выключен. На соте поддерживаются прежние DTO и маршруты `POST /api/auth/login`, `/auth/refresh`, `/vpn/device/register` (только уже зарегистрированное устройство), `/vpn/servers/select`, `/vpn/connect`, `/vpn/disconnect`; GET `/vpn/config`, `/vpn/servers`, `/vpn/hashes`, `/users/me`. Подробные границы/rollout/отключение: `STANDBY-RECOVERY.md`.

Основной путь proxy к Улью сохраняется. Успешные ответы и4xx Улья авторитетны, network/5xx допускают snapshot; recovery proxy ограничен общим бюджетом8с. После прежних3healthfail готовый snapshot обслуживается сразу. DNAT-controller/пороги не менялись. Новый offline handler не меняет WG/WDTT, peer manifest не превращён в глобальный список устройств. Работает прежний GETCONF и старый config schema; Android/PC/UI не менялись.

Для старых JWT используется отдельная verified-only таблица SHA256-grants; неизвестный JWT→503 (без logout/доверия к произвольному sub). При нормальных запросах/выдаче token grants пишутся асинхронно,2DBtasks/queue32/3с, в свежий snapshot попадают на очередной синхронизации. Offline password login выдаёт предписанную Ульем пару scope`vpn-recovery-v1`, абсолютный срок1ч; refresh не расширяет scope/срок. Offline refresh прежнего клиента сохраняет его исходный refresh-token для нормального продолжения после возвращения Улья. Улей не выдаёт scoped-токену admin/account writes/новое устройство.

Ключи per-cell Fernet передаются SSH0600; основной JWT_SECRET не реплицируется. Срок снимка1ч, кеш сборки/шифрованиядо60с с invalidate для revoke, manifest readcache по inode/mtime/size. Регистрация нового аккаунта/нового устройства, платежи и изменение аккаунта остаются центральными. Доступность VK/TURN, физической ноды и достижимого клиентом API этот режим не заменяет.

## Availability: локальные ошибки и неполный охват (2026-10-30)

Опубликован warning-kind `local_health` для conclusive local HTTP/DNS ошибок:
он даёт report.status=degraded, без вывода о блокировке VPN/автосмены IP/порта.
При успешных проверенных узлах и неполных внешних измерениях прежний statusok
сохраняет scoped summary, UI показывает «Часть проверок не подтверждена».
В деталях видны локальные и peer причины; UDP silence остаётся inconclusive.
DNS-проба больше не использует общую очередь SSH/provisioning; HTTP проверяет
целевойIP с прежнимHost/SNI. Клиентский DNS/API-маршрут не менялся.
Ручной POST `/api/admin/hive/availability/run` проверен: цикл57с, HTTP/DNSOK,
history/last_status/3GET согласованы. Сота2 TCP9100 с2RU unconfirmed при живом
локальномAPI; сведения о неполном охвате не скрываются. Canonical20preflight,
source19 и публикацияUI443/2083PASS. По последующей команде «запуш» исходники
опубликованы в origin/main0bea6c4, remote HEAD проверен; повторного деплоя не было.

## Пуш исходников (2026-10-30)

По явнойкоманде «пуш»: backend/main78d4f13 — генераторGitHubdescriptionKeenetic;
OpenWrt/openwrt d2959cb — очисткаRU/DNSOFF иошибкаCGI500при неудачномвосстановлении;
Keenetic/keenetic25a5814 — толькоdisconnect-regressiontest. RemoteHEADвсех3подтверждены.
БинарныйRelease/admin171 ужеопубликованы; повторныхдеплоев иизмененияAPIконтрактов нет.

## Публикация OpenWrt171 и описание Keenetic (2026-10-30)

По явному запросу владельца4новыхCPU пакетаOpenWrt171 опубликованы вserverupdate,
GitHubReleasev1.0.171 иPagesreleases.json (3804b56). Версиясохранена.
РеальныйGET `/api/admin/updates`200 показывает4новыеSHA/size/unpacked_size/build_id;
publicGitHub4GET иserverdownload4SHAverified. Остальныеplatformmanifest иKeenetic7assets
сохранены. ГенераторGitHubdescription теперь включаетKeenetic, модуль опубликован
canonicalselecteddeploy; APIконтракты прежние. Sourcecommit/pushне выполнялись.

## OpenWrt disconnect (локальный фикс, 2026-10-30)

POST локальной панели `/cgi-bin/silent-api/disconnect` сохраняет прежний200
`{"ok":true,"connected":false}` при успешной очистке. При ошибке восстановления
сети возвращает500+detail, транспорт всё равно останавливается; раньше ошибка
терялась и всегда возвращался200. Серверный API и Keenetic API не менялись.
RU preference хранится, но runtime правила/DNS разрешены только при path.up.
4CPU OpenWrt171 собраны локально; публикации и аппаратной приёмки пока нет.

## Точность availability (2026-10-29)

GET `/api/admin/hive/availability` и `/availability/history` пересчитывают выводы
по архивным измерениям текущим классификатором без изменения timestamps и БД.
Ответ отчёта дополнен optional `classification_version: 2`; `agent_port` теперь
сохраняется в target. `settings.last_status` GET соответствует интерпретации report.
Служебный `agent_tcp` при отсутствии локального отказа: `probe_unconfirmed/info`,
не блокировка VPN и не incident. Локальный отказ службы сохраняет `service_down`.
Нужны минимум2 разных node IDs для пер-канального вывода; pending/probe_error
не отказы. Внешний HTTPS TCP timeout без установленной причины —
`https_degraded/warning`, без смены IP/портов. SNI/UDP/DNS/RST/client diagnoses
сохранены. Неполный legacy JSON остаётся с прежним выводом, не озеленяется.

## Профили всех узлов / контроль деплоя (2026-10-29)

По команде «деплой пуш» исходники опубликованы в main/android/pc/ios/keenetic/openwrt.
Админка повторно опубликована canonical без restart API/VPN; source17 и все5
health200 подтверждены. Клиентские бинарные релизы отдельно не выпускались.

Добавлен admin-auth `PATCH /api/admin/hive/cells/{uuid}/profiles`: опциональные
`ai`, `gaming` (хотя бы одно) и `expected_revision>=0`. Ответ содержит
`profiles` с последними подтверждёнными флагами, revision, state ready/running/error,
requested во время операции, error и wg_mtu. 409 при параллельной операции
или устаревшей revision. `GET /api/admin/hive/cells` включает profiles каждого
узла, в том числе Улья. Изменение старого `ai_exit` в admin PATCH делегирует
новой операции; legacy HiveCell.ai_exit как security/routing роль не меняется.

VpnConfigResponse дополнен опциональным `wg_mtu` (1200..1420), включая сохранение
в offline VK-конфиге. Старые клиенты игнорируют поле; новые клиенты принимают
рекомендацию с проверкой диапазона, Mac сохраняет1280, роутеры normal1280/game1420.
DNS/клиентский MTU меняются при следующем подключении, активные сессии не рвутся.
Threat filter/custom DNS имеют приоритет над DNS ИИ-профиля.

Source/runtime/user-data детали: backend/NODE_PROFILES.md. Публикация Python9+UI
выполнена, затем только UI уточнения availability без restart API/VPN. Внешние
TCP9100 таймауты двух RU проверочных нод Соты2 сохраняются при DE/local success;
это не доказательство блокировки VPN/причины РКН. Данные report не подменялись,
UI отдельно подписывает недоступность служебного API.

Canonical deploy_stable проверяет source17, единственный API и ro bind mounts
до/после публикации; unselected drift блокируется до изменений, selected
проверяются после. CRLF/конечные пустые строки нормализуются. Manifest хоста
`/opt/silent-vpn/backend/.deploy-manifest.json` (0600, не публичный). Остановленный
API остаётся ремонтопригоден через проверку того же bind source.

Все endpoint'ы, внешние сервисы и переменные окружения проекта.
**Секреты не хранятся в этом файле** — только имена переменных и расположение.

Cell-agent HTTP (2026-10-10): прежний plain HTTP9100 status/bootstrap сохранён. Entry `python -m agent_http` ограничивает ожидание полных HTTP-заголовков15с и256 незавершёнными соединениями; полные запросы, streaming body и медленные ответы не обрываются этим таймером. Nginx Улья разрешает tunnel/bootstrap от всех4сот; canonical deploy проверяет allowlist по active/draining узлам БД. WireGuard/WDTT и клиентские API-контракты прежние.

Предоплата (2026-09-28): `POST /api/payments/preview` возвращает `plan_type`, `purchased_days`, `carried_days`, `expires_at`, `amount`, `message`, `calculated_at`. `/api/users/me` и профиль в client_sync_bundle дополнены опциональным `payment_previews` (map по id шести тарифов). Клиенты используют quotes не старше 5 минут для мгновенного предупреждения; при активации срок всегда пересчитывается по актуальным данным. Старые клиенты игнорируют новые поля.

`remaining_days`, `carried_days`, `purchased_days` и текст предупреждения показывают целые дни (округление вверх). Это отображение; точный денежный остаток, ставка дня и `expires_at` сохраняют исходную точность.

---

## Production URLs

| Сервис | URL |
|--------|-----|
| HTTPS API | `https://89-125-188-100.nip.io` |
| VPS IP | `89.125.188.100` |
| Приёмник уведомлений ЮMoney (отдельный, без VPN) | `https://153-52-117-159.nip.io/api/payments/yumoney/notify` → постоянная очередь → старый webhook Улья по HTTPS 443/2083 |
| WDTT (UDP) | `89.125.188.100:56000` |
| WireGuard (UDP) | `89.125.188.100:56001` |
| Tunnel API (через WG) | `http://10.66.66.1:8000` |
| wdtt-server binary | `https://github.com/amurcanov/proxy-turn-vk-android/releases/latest/download/wdtt-server-linux-amd64` |
| GitHub repo | `https://github.com/footballpredictions/Silent.git` |
| **Landing (скачивание)** | `https://silentvpn3.github.io` → репо [`silentvpn3/silentvpn3.github.io`](https://github.com/silentvpn3/silentvpn3.github.io) (**отдельный** от Silent). Файлы — **GitHub Releases** (`v1.0.x`), fallback `releases.json` на Pages |

---

## Backend API

OpenWrt architecture packages (сервер и админка задеплоены 2026-10-14):
`POST /api/admin/updates/upload` принимает `platform=openwrt`,
`arch=aarch64|arm|mipsel|x86_64`, файл `silent-vpn-openwrt-VERSION-ARCH.tar.gz`.
Внутри ARCH, VERSION, PACKAGE.json (schema_version1/arch/version/build_id), один
проверенный little-endian ELF. `files[arch]` хранит свою version/build_id/size/
unpacked_size/sha256; DELETE `/api/admin/updates/openwrt?arch=...` удаляет один слот.
Public check/download используют `arch`; без него split-пакеты не предлагаются
старым клиентам. Прежний universal manifest скачивается как раньше.
GitHub publish требует все4 одной версии и build_id, сохраняет старый universal
asset/Pages tgz; новые4 — Releases, согласованный bootstrap — Pages,
`releases.json.openwrt.arches[arch]` содержит version/filename/download_url/size/
unpacked_size/sha256. Bootstrap проверяет ресурсы и SHA256, не скачивает общий архив.
Для выбранного canonical deploy нужны оба API файла admin.py/updates.py,
services update_service.py/github_release_service.py/НОВЫЙ openwrt_package.py и UI dist;
старый deploy_update_backend.py не использовать вместо deploy_stable.py.

Общая политика обхода (2026-10-13): `GET /api/vpn/routing-policy` — публичный
несекретный JSON `{schema_version:1, revision, direct_domains:[], vpn_domains:[],
refresh_seconds:300}`. Домены — DNS-суффиксы (включая поддомены); VPN-исключения
приоритетнее прямого обхода. `GET/POST /api/admin/settings/routing-policy` —
Admin; POST принимает оба списка. Домен/HTTP(S)-ссылка нормализуются в нижний
регистр/IDNA; IP и некорректные домены отклоняются400. Хранение: AppSetting
`routing_policy_v1`; исходные OpenWrt списки перенесены и сохранены на Улье.
Существующий публичный failover сот пропускает `vpn/*`, поэтому новый GET
проксируется на Улей без изменения cell-agent. Пока использует только OpenWrt,
контракт общий для будущих клиентов. Старые API и клиенты не меняются.

Уведомления оплаты (2026-09-28): кошельки переключены пользователем на отдельный
приёмник 153.52.117.159; два теста кабинетов приняты и переданы в Улей с 200.
Старый `/api/payments/yumoney/notify` сохраняется, клиентские init/status и API URL
не меняются. Приёмник подтверждает вход после записи SQLite, повторяет при сбоях;
активация после доставки в Улей. Подлинное уведомление может завершить pending
или expired заявку, completed/failed повторно срок не начисляют. Секреты только
на сервере в `/etc/silent-payment-relay/config.json`, не в Git. Инструкция:
`backend/payment-relay/README.md`; health: `https://153-52-117-159.nip.io/health`.

**Базовый префикс:** `/api`  
**Health:** `/health`, `/api/health`  
**Авторизация пользователя:** `Authorization: Bearer <access_token>`  
**Админка:** `Authorization: Bearer <admin_token>` (от `POST /api/auth/admin/login`)  
**S2S (wdtt-server):** `X-Internal-Secret: <INTERNAL_API_SECRET>`

### Auth — `/api/auth`

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| POST | `/register` | — | Регистрация `{ email, password, referral_or_promo? }`. Поле — либо реф-код пользователя, либо промокод (взаимоисключающе). Реф → `referred_by` + `ReferralReward(pending)`; промо → `pending_promo_code` (скидка при `/payments/init`). При `app_settings.registration_disabled=true` → **503** «Ведутся технические работы. Регистрация временно недоступна.» (админка «Доп. настройки»). При `skip_email_confirmation=true` аккаунт сразу `is_verified`, письмо не шлётся, ответ `{ message, email_confirmation_required: "false" }` (строка, чтобы старые Map<String,String> не падали); `/login` пускает и ранее неподтверждённых. Анти-абуз: **429** при >`REGISTER_RATE_LIMIT_MAX` попыток с одного IP за `REGISTER_RATE_LIMIT_WINDOW_MINUTES` (Redis fixed-window, fail-open без Redis); **400** если: hard-block анонимайзеров (`internet.ru`, Apple Hide My Email, Duck/Firefox Relay…), disposable-домен, `+alias`, или домен не в `ALLOWED_EMAIL_DOMAINS` (whitelist; `internet.ru` убран — Mail.ru анонимайзер). Gmail uniqueness по canonical (точки/googlemail). См. `email_validation.py`. Пробный период выдаётся один раз на аккаунт на 3 дня от первой активации; другие аккаунты на том же устройстве не ограничивают trial. Повторный вход не продлевает срок; после истечения или отмены новый trial не выдаётся |
| GET | `/verify-email?token=` | — | HTML-подтверждение email |
| POST | `/login` | — | JWT access + refresh; опционально `device` → ensure_device_session |
| POST | `/qr/start` | — | Сессия QR для устройства без входа. `{ device? }` → `{ token, expires_in, payload }` (`silentvpn://qr?k=s&c=…`, TTL 120с) |
| GET | `/qr/poll?token=` | — | `pending` / `expired` / `approved` + JWT (одноразово). Device из start |
| POST | `/qr/approve` | User | Подтвердить сессию ТВ: `{ token }` или `{ payload }` |
| POST | `/qr/user-code` | User | Короткий уникальный QR пользователя `{ code, expires_in, payload }` (`k=u`, TTL 120с, ротация) |
| POST | `/qr/redeem` | — | Войти по коду пользователя `{ code\|payload, device? }` → JWT |
| POST | `/refresh` | — | Обновление токенов |
| POST | `/forgot-password` | — | Письмо сброса пароля |
| POST | `/reset-password` | — | Смена пароля по токену |
| GET | `/app-reset?token=` | — | Редирект на web form сброса пароля |
| GET | `/reset-password-page?token=` | — | HTML-форма смены пароля |
| POST | `/admin/login` | — | Пароль + опц. `device_token`; при новом устройстве `requires_mfa` + код на `ADMIN_MFA_EMAIL` (TTL 2 мин, `mfa_ttl_seconds`) |
| POST | `/admin/mfa/verify` | — | Код из письма → JWT + опц. `device_token` (trusted device) |
| POST | `/admin/mfa/resend` | — | После истечения TTL — новый код; body `{ challenge_id }` → новый `challenge_id` |
| POST | `/resend-verification` | — | Повторная отправка письма верификации |

### VK Auth — `/api/auth/vk` (на сервере)

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| POST | `/link/attach` | User | Привязка VK к аккаунту |
| POST | `/guest/link/start` | — | Гостевая привязка VK |
| GET | `/callback?code&state` | — | OAuth callback |
| GET | `/status` | User | Статус VK-привязки |

### Users — `/api/users`

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| GET | `/me` | User | Профиль, подписка, устройства, лимиты |
| GET | `/me/referral` | User | Реф-код, `silentvpn://ref?code=…`, счётчики invited/rewarded/pending |
| POST | `/logout` | User | Выход: end_device_session по fingerprint |
| POST | `/change-password` | User | Смена пароля (авторизован) |
| PATCH | `/devices/{device_id}` | User | Переименование устройства |
| DELETE | `/devices/{device_id}` | User | Удаление сессии устройства |

### VPN — `/api/vpn`

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| POST | `/bootstrap-config` | — | Pre-login VPN (bootstrap hash) |
| POST | `/device/register` | User | Регистрация устройства + WG-конфиг |
| GET | `/config?fingerprint=` | User | Свежий конфиг для устройства |
| GET | `/hashes` | User | VK-хеши (bootstrap + server slots) |
| POST | `/hashes/request-refresh` | User | Запрос серверных хешов |
| POST | `/hashes/report-failure` | User | Отчёт о сбое hash/tunnel |
| POST | `/connect` | User | VPN on, лимит одновременных подключений |
| POST | `/disconnect` | User | VPN off (сессия остаётся) |
| POST | `/internal/online` | S2S | Keepalive от wdtt-server |
| GET | `/internal/threat-filter` | S2S | Хост sync DNAT: `{ enabled }` (`X-Internal-Secret`) |
| POST | `/internal/threat-filter/meta` | S2S | Хост updater: `{ domains_count, list_updated_at }` после скачивания HaGeZi TIF |
| GET | `/internal/vps-cleanup` | S2S | Хост cleaner: `{ enabled, interval_days, journal_max_mb, run_now, last_run_at }` |
| POST | `/internal/vps-cleanup/meta` | S2S | Хост cleaner: `{ summary }` после прогона (сбрасывает `run_now`) |
| POST | `/exclusions` | User | Исключения приложений (Android) |
| GET | `/exclusions/{device_id}` | User | Получить исключения |
| GET | `/theme` | — | **Публичная** тема UI (`ThemeResponse`) |
| GET | `/olcrtc-config`, `/olcrtc2-config` | — | Совместимость со старыми клиентами. HTTP 200, `enabled=false`, `pool_denied=true`, без выдачи комнаты |
| POST | `/olcrtc-heartbeat`, `/olcrtc2-heartbeat` | — | HTTP 200, `ok=true`, `disabled=true` |
| POST | `/olcrtc-room-failure`, `/olcrtc2-room-failure` | — | HTTP 200, `ok=true`, `disabled=true` |
| GET | `/sync-state` | User | ConfigSync: ревизии theme/profile/hashes |
| POST | `/reachability-report` | User | Репорт клиента об отказе подключения (rate limit по IP) — вход агента доступности |

**reachability-report body** (обязателен только `stage`; старые клиенты эндпоинт не вызывают):

```json
{
  "stage": "dns|tcp|tls|handshake|tunnel_dead|api",
  "transport": "udp|tcp|olcrtc",
  "network_type": "wifi|mobile|ethernet|offline",
  "carrier": "MTS",
  "server_slot": "server1",
  "tunnel_uptime_sec": 4,
  "platform": "android|pc|ios",
  "app_version": "1.0.161",
  "detail": "timeout",
  "age_sec": 0
}
```

Ответ: `{ "ok": true, "accepted": true }`. `accepted: false` — сработал rate limit
(`detail: too many reports`) или репорт старше срока хранения (`detail: stale report`).

**Про `age_sec`.** Отказ и означает, что отправить сразу не вышло: клиент кладёт репорт
в очередь и досылает, когда канал появится (main VPN, сота `:9100`, bootstrap-туннель).
`age_sec` — сколько репорт пролежал; сервер метит запись временем **самого отказа**
(`now − age_sec`), иначе отложенная пачка попала бы в текущее окно агрегации и агент
увидел бы блокировку, которой уже нет. Репорт старше 48 ч отбрасывается.
Поле опционально: без него репорт считается свежим (поведение старых клиентов).

**Как репорт доходит при блокировке.** Прямой путь до Улья не единственный: путь
`vpn/*` входит в белый список публичного failover соты (`is_public_failover_path`),
и сота проксирует запрос на Улей — у неё другой IP и порт `9100`. Плюс bootstrap-туннель
по VK-хешу. Полный blackhole клиентская телеметрия не покрывает, но его и так видят
российские ноды `check-host`.

**sync-state query params:**

```
GET /api/vpn/sync-state?hashes_since=0&theme_since=0&profile_since=0
```

### Payments — `/api/payments` (на сервере, кастомный YuMoney QuickPay, без API YuMoney)

**Предоплата (2026-09-28):** `POST /preview` (User) с `{plan_type, promo_code?}` — без создания платежа и расходования промокода. Возвращает `amount`, `expires_at` (UTC ISO), `remaining_days`, `carried_days`, `old_devices`, `new_devices`, `message`, `promo_code`. Перед init клиент показывает предупреждение. `/init` сохраняет прежние обязательные поля и добавляет `renewal` с расчётом. `/status/{label}` добавляет optional `subscription_applied`; для применённой оплаты — `expires_at`, `max_devices`. Активная старая подписка не подтверждает новую оплату; новые клиенты ждут completed + applied != false. Фактический срок пересчитывается в момент webhook/manual activation, а не фиксируется на экране preview.

При том же числе устройств — добавить календарный купленный срок к текущему expires. При смене 3↔5 — остаток секунд × сохранённая стоимость дня / стоимость дня выбранного тарифа, затем добавить к новому периоду от сейчас. Покупка оплачивается целиком (с действующей promo-скидкой), остаток влияет только на дни. `subscriptions.renewal_daily_rate` хранит стоимость дня с переносом более ранних продлений; legacy NULL вычисляется из последней оплаты и одного календарного периода. Trial/referral/test не стекаются в покупку; unlimited не заменяется. Блокировки Payment/User и savepoint не допускают повторного начисления/частичной отмены старой подписки.

Единый флоу для **всех** клиентов (PC/Android/iOS): `POST /init` → открыть `url` в системном браузере (не WebView, не проксируется через бекенд) → `GET /status/{label}` poll каждые ~4с до `completed`/`failed`/`expired` или таймаута (10 мин). Реализация: `app/services/payment_service.py`, план: `.cursor/PLAN_PAYMENTS_YUMONEY.md` (реализован + покрыт тестами `scripts/test_payment_unit.py`, 37/37 OK).

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| POST | `/init` | User | `{ plan_type, promo_code? }` → `{ url, wallet, label, amount }`. `label` — `silent_<32 hex>` (высокая энтропия, `secrets.token_hex(16)`), кошелёк выбирается случайно из настроенных `YUMONEY_WALLET_1..10`. `url` — прямая ссылка `yoomoney.ru/quickpay/confirm.xml` (urlencoded), клиент открывает её во внешнем браузере как есть. Если `promo_code` пуст — берётся `user.pending_promo_code` (снимается только при успешной оплате, не здесь) |
| GET | `/status/{label}` | User | Poll для клиента: `{ label, status, plan_type, amount }`, `status` = `pending`/`completed`/`failed`/`expired`. Только свои платежи (по `user_id`) — 404 на чужой label. `pending` дольше `YUMONEY_PAYMENT_TTL_MINUTES` (30) лениво помечается `expired` |
| POST | `/promo/check` | User | Проверка промокода |
| GET | `/plans` | — | Магазин: monthly / two_months / quarterly |
| GET | `/success-page` | — | Публичная HTML-страница — `successURL` в QuickPay-ссылке; куда YuMoney возвращает браузер после оплаты. Не источник правды — активацию клиент узнаёт через poll `/status/{label}` |
| POST | `/yumoney/notify` | YuMoney (HTTP-уведомление) | Webhook — см. **YuMoney webhook flow** ниже |

#### YuMoney webhook flow (`POST /api/payments/yumoney/notify`)

Источник правды об оплате — **только** этот webhook (не `success-page`, не клиентский poll). Код: `app/api/payments.py` → `process_payment_notification` в `app/services/payment_service.py`.

```mermaid
sequenceDiagram
  participant App as Client_PC_Android
  participant API as Silent_API
  participant YM as YuMoney
  App->>API: POST /payments/init
  API-->>App: url + label + wallet
  App->>YM: открыть QuickPay URL в браузере
  YM->>API: POST /payments/yumoney/notify (form)
  API-->>YM: 400 invalid signature / 200 ok
  App->>API: GET /payments/status/{label} poll
  API-->>App: pending|completed|failed|expired
```

1. **Кабинет YuMoney (каждый кошелёк):** [HTTP-уведомления](https://yoomoney.ru/transfer/myservices/http-notification) → URL `https://89-125-188-100.nip.io/api/payments/yumoney/notify` (если ЮMoney из РФ не достучится до Улья `:443` — `http://87.58.213.193:9100/api/payments/yumoney/notify`) → секрет → `YUMONEY_SECRET_N` в `.env` (пара к `YUMONEY_WALLET_N`). Тест кабинета 19.09: `sign` ok, HTTP 200, `unknown_label`.
2. **Тело:** `application/x-www-form-urlencoded` (form). Ключевые поля: `label`, `operation_id`, `amount` / `withdraw_amount`, `currency`, `codepro`, `unaccepted`, подпись `sign` (с 2026-05-18) или legacy `sha1_hash`.
3. **Подпись:** `_verify_yumoney_sign` — HMAC-SHA256 по всем параметрам **кроме** `sign`, ключи A–Z, значения URL-encoded (RFC 3986), секрет кошелька. Fallback: старый `sha1_hash`. Секрет берётся от **кошелька платежа** (`Payment.wallet` → `YUMONEY_SECRET_N`), не «любой из списка» после нахождения payment; до нахождения — проверка «хоть один кошелёк» для отсечения мусора.
4. **Блокировка строки:** `SELECT … FOR UPDATE` по `Payment` где `label=…`.
5. **Чеклист отказа (payment → `failed` или ignore, ответ всё равно 200 если подпись валидна):** `codepro=true`, `unaccepted=true`, `currency≠643`, сумма `< expected * YUMONEY_AMOUNT_TOLERANCE` (0.93) — защита от `sum=1`.
6. **Идемпотентность:** повтор с тем же `operation_id` → 200, без повторной активации подписки.
7. **Успех:** `Payment.status=completed` → активная `Subscription` по `plan_type` → `PromoCode.use_count += 1` + очистка `pending_promo_code` → реферальный бонус (если есть) → email.
8. **HTTP-коды наружу:**
   - **400** — только `invalid signature` (YuMoney **не** должен считать доставленным; иначе можно «подтвердить» подделку ретраями).
   - **200** `{status:ok, reason:…}` — подпись ок (в т.ч. duplicate / already completed / amount mismatch уже записан) — чтобы не было бесконечных ретраев.
9. **Клиент:** после оплаты poll `GET /status/{label}` ~каждые 4 с до 10 мин; `success-page` — только UX возврата браузера, не активация.
10. **Тесты:** `backend/scripts/test_payment_unit.py` (подпись `sign`/`sha1_hash`, commission, sum=1, идемпотентность).

**Реферальная программа**

- Deep link: `silentvpn://ref?code=<REFERRAL_CODE>`
- Награда: после первой оплаты invitee — +`REFERRAL_BONUS_DAYS` (30) обоим; один бонус на invitee; самоприглашение запрещено
- Антиабуз: не более `REFERRAL_MONTHLY_REWARD_LIMIT` (10) наград inviter за скользящие 30 дней — invitee всё равно получает бонус, inviter нет
- Growth-фаза до ~1000 пользователей; условия могут ужесточиться (см. MEMORY_BANK → Реферальная политика)
- Раздел клиентов «Бонусы»: реф-ссылка + проверка промокода
- Theme-поля: `menu_bonuses_label`, `bonuses_*`, `register_referral_or_promo_*` (в `bonuses_rules_text` — лимит и «условия могут измениться»)
- `GET /users/me/referral` также отдаёт `monthly_reward_limit`, `rewarded_last_30_days`

### Updates — `/api/updates`

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| GET | `/check?platform=pc\|android\|linux&version=` | — | OTA: доступность обновления |

### Admin — `/api/admin`

Админ UI/API: `Host: ADMIN_PUBLIC_HOST` (nip.io) **или** `Host: 10.66.66.1` (VPN tunnel — PC открывает админку при включённом VPN без bypass). Сырой публичный IP / чужой Host → 404. JWT админки содержит `jti` серверной сессии (отзыв через DELETE).

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| GET | `/sessions` | Admin | Активные сессии + trusted devices |
| DELETE | `/sessions/{id}` | Admin | Отозвать сессию (+ устройство) |
| DELETE | `/devices/{id}` | Admin | Отозвать trusted device и его сессии |
| GET | `/stats` | Admin | CPU/RAM/disk, users (`connected_devices`, `peak_online_devices`, `peak_online_at`), VK hashes; `vk_users[].created_at`. Опционально `fast=1` — быстрые карточки без обновления онлайн/VK (при отсутствии кэша `connected_devices=null`); `compact=1` — без дублирующего `vk_hashes` при наличии `vk_users`. Обычный ответ прежний. |
| GET | `/users` | Admin | Список пользователей; `max_devices` — действующий лимит (0 для админа), `plan_max_devices` — по тарифу, `device_limit_override` — ручные 3/5 или `null`; `is_online`, `online_devices` — опционально |
| GET | `/users/paged?q=&page=&page_size=&sort=` | Admin | Страница пользователей `{items,total,matched,page,page_size}`. Поиск по email/display_id во всей базе, сортировка `online`, `unverified`, `email_az`, `email_za`, `registered_new`, `registered_old`, `subscription`; размер страницы 1–200. Старый `/users` остаётся массивом. |
| PUT | `/users/{id}/device-limit` | Admin | `{ "max_devices": 3 \| 5 \| null }` — ручной лимит одного пользователя или возврат к тарифу; срок и цена не меняются, существующие сессии не удаляются |
| GET | `/users/{id}/devices` | Admin | Сессии устройств пользователя (без WG-ключей) |
| DELETE | `/users/{id}/devices/{device_id}` | Admin | Удалить одну сессию устройства |
| DELETE | `/users/{id}/devices` | Admin | Удалить все сессии пользователя |
| POST | `/users/{id}/grant-subscription` | Admin | Выдача подписки |
| POST | `/users/{id}/end-trial` | Admin | Снять только пробный период (без kick VPN) |
| POST | `/users/{id}/revoke-subscription` | Admin | Отзыв подписки |
| POST | `/users/{id}/ban` | Admin | Ban/unban |
| POST | `/users/{id}/verify` | Admin | Ручная верификация email |
| DELETE | `/users/{id}` | Admin | Удаление пользователя + каскад; UUID устройств сохраняются для server-side VPN deny и манифестов сот, включая уже открытые туннели |
| GET | `/vk/status` | Admin | Статус VK-агента |
| POST | `/vk/bot-auth/start` | Admin | OAuth для AI-агента |
| POST | `/vk/bot-auth/paste` | Admin | Вставка OAuth URL |
| POST | `/vk/oauth/finish` | Admin | Android token → сервер |
| GET | `/vk/oauth/callback` | — | Code exchange fallback |
| POST | `/vk/bot-auth/password` | Admin | Password grant |
| GET | `/vk/bot-auth/status?state=` | Admin | Poll OAuth сессии |
| POST | `/vk/agent/connect` | Admin | Запуск VkManager, heal hashes |
| POST | `/vk/agent/sync-env` | Admin | Перечитать VK_AGENT_ACCESS_TOKEN |
| POST | `/vk/agent/disconnect` | Admin | Отключить AI-агент |
| GET | `/vk/hashes` | Admin | Список хешов |
| POST | `/vk/hashes/manual` | Admin | Ручное добавление хеша |
| DELETE | `/vk/hashes/{slot}` | Admin | Удаление слота |
| POST | `/vk/publish-configs` | Admin | Push конфигов в VK |
| POST | `/maintenance/cleanup-bootstrap` | Admin | Удалить bootstrap user |
| GET | `/theme` | Admin | Чтение темы |
| POST | `/theme` | Admin | Запись темы |
| GET | `/settings/registration` | Admin | Флаг `registration_disabled` + `skip_email_confirmation` + текст для клиентов |
| POST | `/settings/registration` | Admin | Body `{ disabled?: bool, skip_email_confirmation?: bool }` — отдельно вкл/выкл регистрацию и подтверждение почты |
| GET | `/settings/threat-filter` | Admin | DNS-фильтр угроз: `enabled`, `wg_dns`, `domains_count`, `list_updated_at` (HaGeZi TIF) |
| POST | `/settings/threat-filter` | Admin | Body `{ enabled: bool }` — вкл/выкл; клиентам нужен reconnect для нового DNS |
| GET | `/settings/vps-cleanup` | Admin | Автоочистка Улья: `enabled`, `interval_days`, `journal_max_mb`, `last_run_*` |
| POST | `/settings/vps-cleanup` | Admin | Body `{ enabled, interval_days?, journal_max_mb?, run_now? }` — вкл + расписание; при первом вкл. ставит `run_now` |
| GET | `/bypass/olcrtc` | Admin | Сохранённые настройки и пул комнат для старой админки. Клиентский транспорт отключён |
| GET/POST | `/olcrtc2` | Admin | Сохранённые настройки OLCRTC2. Улей учитывает IP выходных сот при балансировке WDTT даже при `enabled=false` |
| PUT | `/bypass/olcrtc` | Admin | Сохранить настройки olcrtc |
| POST | `/bypass/olcrtc/generate-key` | Admin | Новый crypto.key |
| GET | `/bypass/olcrtc/server-yaml` | Admin | Превью server.yaml (+ files pc/android) |
| POST | `/bypass/olcrtc/apply` | Admin | Записать YAML по данным пула комнат. Клиентский транспорт остаётся отключённым |
| GET | `/bypass/olcrtc/room-agent` | Admin | Состояние агента и учётных записей, `agent.enabled=false` |
| PUT | `/bypass/olcrtc/room-agent` | Admin | Агент отключён, HTTP 410 |
| POST | `/bypass/olcrtc/room-agent/run` | Admin | Агент отключён, HTTP 410 |
| PUT | `/bypass/olcrtc/room-accounts` | Admin | Playwright storage_state аккаунтов (без рандом-рег) |
| POST | `/promo` | Admin | Создание промокода |
| GET | `/promo` | Admin | Список промокодов |
| GET | `/logs` | Admin | Буфер логов |
| GET | `/updates` | Admin | Манифесты PC (Windows) / Android / PC (Linux) в `update/` |
| POST | `/updates/upload` | Admin | Загрузить .exe / .apk / .deb (.AppImage) |
| DELETE | `/updates/{platform}` | Admin | Удалить обновление |
| POST | `/updates/build/{platform}` | Admin | Сборка на сервере → `update/` |
| POST | `/updates/publish-github/{platform}` | Admin | GitHub Release + `releases.json` на silentvpn3.github.io |
| POST | `/updates/publish-github` | Admin | Опубликовать все доступные платформы |
| GET | `/updates/github-status` | Admin | `GITHUB_TOKEN` настроен? |

### Admin Hive — `/api/admin/hive`

SPA админки: `/`, deep links и `/index.html` отдаются с `Cache-Control: no-store`. `GET /admin-ui-version.json` (тот же admin host guard, без токена) возвращает `{version, assets}` актуального JS/CSS entry, тоже no-store; браузер использует его для обновления восстановленной вкладки. Авторизация при этом сохраняется.

В `GET /cells` профиль `capacity` дополнен опциональными `measurement_version` (2) и `online_count_used` — число DB/WG online, использованное расчётом. Сам лимит по CPU/RAM/сети остаётся оценкой для админки и автоподбора; ручной `max_clients` сохраняет приоритет. История расчёта использует только новые замеры v2; legacy v1 сохраняется до штатного retention. Старые клиенты совместимы.

| Метод | Путь | Auth | Описание |
|-------|------|------|----------|
| GET | `/cells` | Admin | Список сот + онлайн VPN, CPU/RAM |
| GET | `/summary` | Admin | Сводка: нагрузка Улья, пороги, режим балансировки |
| POST | `/cells/auto` | Admin | Подключить новый VPS (IP + SSH root) и настроить VPN, агента и защиту SSH в фоне |
| POST | `/cells/manual` | Admin | Ручное добавление (без SSH) |
| POST | `/cells/connect` | Admin | Подключить через cell-agent URL + пароль |
| POST | `/cells/{id}/probe` | Admin | Проверка cell-agent |
| POST | `/cells/{id}/upgrade-agent` | Admin | Обновить cell-agent на соте (body: SSH password) |

Автоподключение включает Fail2ban по журналу systemd для входящего TCP :22, учитывает список доверенных IP и требует ключ для SSH вне служебных адресов. Улей обязан подтвердить новый SSH-сеанс до запуска VPN и снятия таймера отката. На VPS с уже активным WDTT или cell-agent полная настройка прерывается. Публичный API :9100 и порты WDTT сохраняют прежний контракт. Необязательный файл `app/.hive-cell-access.json` на Улье задаёт публичный ключ оператора и его маршруты. Ручное добавление соты выполняется без SSH.

После проверки нового SSH-входа автоподключение добавляет публичный IPv4 в отдельный список nginx для туннельного HTTP API на :80 и проверяет доступ с самой соты перед установкой VPN. При ошибке удаляется запись, добавленная этой попыткой. Действующие записи и правила DNAT Улья сохраняются.

Удаление из админки отзывает динамическое разрешение по UUID соты. При наличии назначенных устройств или живых подключений API возвращает 409. Если nginx не применил отзыв, сота остаётся в реестре. Установленные вручную статические разрешения остаются в конфигурации.
| PATCH | `/cells/{id}` | Admin | Имя, priority, status (`active` / `draining` / `offline`) |
| DELETE | `/cells/{id}` | Admin | Удалить соту (`?force=true` для provisioning/error) |
| GET | `/availability` | Admin | Последний отчёт агента доступности + настройки + `running` общей очереди всех воркеров |
| GET | `/availability/history?limit=N` | Admin | История прогонов (`ts`, `status`, `summary`) |
| GET | `/availability/knowledge` | Admin | Справочник методов блокировок РФ + решения |
| POST | `/availability/run` | Admin | Поставить проверку в общую очередь лидера (409, если заявка уже есть); старт обычно ≤10 с, без изменения портов |
| PUT | `/availability/settings` | Admin | `enabled`, `external_enabled`, `interval_sec`, `ru_nodes`, `world_nodes` |

После успешного `/cells/auto` (`active` + commit) пробы запрашиваются автоматически.
По умолчанию внешние ping/TCP покрывают все активные узлы; лимит количества узлов = 0 (авто).
UDP без ответа — неопределённый результат, нормальный для WDTT/WG, а не доказательство живого порта.

**cell-agent на соте** (порт 9100, заголовок `X-Cell-Agent-Secret`):

| Метод | Путь | Описание |
|-------|------|----------|
| GET | `/health` | Health |
| POST | `/v1/handshake` | Параметры VPN для Улья |
| GET | `/v1/status` | CPU/RAM, wdtt_active |
| POST | `/v1/net-probe` | Пробы TCP/UDP с соты (агент доступности): `{ targets: [{ name, host, port, proto }], timeout_sec }` — только чтение |

**Env Hive:** `HIVE_CPU_PERCENT_THRESHOLD`, `HIVE_MEM_PERCENT_THRESHOLD`, `HIVE_CELL_AGENT_PORT`, `HIVE_PROVISION_SSH_USER`, `HIVE_PROVISION_STALE_MINUTES`, `HOST_PROC_ROOT` (опц. `/host/proc`).

### Статические маршруты

| Путь | Описание |
|------|----------|
| `/dashboard` | Admin UI (React SPA) |
| `/subscriptions` | Страница подписок (admin-ui) |
| `/update/pc/{filename}` | OTA PC installer |
| `/update/android/{filename}` | OTA Android APK |
| `/static/vk-agent-oauth.html` | OAuth helper page |

---

## ThemeResponse — поля server-driven UI

Endpoint: `GET /api/vpn/theme` (публичный, без auth).

| Поле | Назначение |
|------|------------|
| `background_color` | Фон |
| **text_color** | Текст |
| `toggle_on_color` / `toggle_off_color` | Тумблер VPN |
| `font_family` | Шрифт |
| `app_name` | Название приложения |
| `update_bar_background_color` | OTA bar — фон |
| `update_bar_text_color` | OTA bar — текст |
| `update_bar_progress_color` | OTA bar — progress |
| `update_bar_label_available` | «Доступно обновление» |
| `update_bar_label_downloading` | «Скачивание…» |
| `login_step1_title` | Заголовок шага 1 (bootstrap hash) |
| `login_step1_instruction` | Инструкция шага 1 |
| `login_hash_placeholder` | Placeholder хеша |
| `login_hash_button_text` | Кнопка «Подключить» |
| `login_vk_mobile_url` / `login_vk_mobile_link_text` | Ссылка VK (mobile) |
| `login_vk_pc_url` / `login_vk_pc_link_text` | Ссылка VK (PC) |
| `login_link_color` | Цвет ссылок |
| `login_step2_title` | Заголовок шага 2 (login) |
| `login_remember_me_label` | «Запомнить меня» |
| `login_forgot_password_label` | «Забыли пароль?» |
| `login_forgot_title` / `login_forgot_instruction` | Forgot password |
| `login_reset_title` / `login_reset_button_text` | Reset password |
| `login_qr_tab_label` / `login_qr_title` / `login_qr_show_hint` / `login_qr_scan_hint` / `login_qr_scan_label` / `login_qr_code_label` / `login_qr_waiting` / `login_qr_expired` | QR-вход на экране логина |
| `menu_qr_label` | Пункт меню «QR-вход» |
| `payment_waiting_title` / `payment_waiting_text` | Экран ожидания оплаты (после открытия браузера) |
| `payment_success_title` / `payment_success_text` | Оплата подтверждена (poll вернул `completed`) |
| `payment_failed_title` / `payment_failed_text` | Оплата не подтверждена (`failed`) |
| `payment_timeout_title` / `payment_timeout_text` | Poll не дождался ответа за 10 мин |
| `payment_retry_button_text` / `payment_cancel_button_text` | Кнопки экрана оплаты |
| `skip_email_confirmation` | Extra Settings: без подтверждения почты (дефолт `false`) |

---

## Внешние сервисы

### check-host.net (агент доступности)

Точки наблюдения внутри РФ — единственный способ увидеть нас так, как видят клиенты из-за ТСПУ.
Ключ не нужен, поэтому важно не превышать бюджет запросов.

| Параметр | Значение |
|----------|----------|
| Ноды | `GET https://check-host.net/nodes/hosts` (`Accept: application/json`) |
| Запуск проверки | `GET /check-{tcp,ping,http,dns}?host=…&node=…` → `request_id` |
| Результат | `GET /check-result/{request_id}` — опрашивать, пока ноды не ответят |
| Российские ноды | по полю страны `ru` (обычно 3–5 штук из ~58) |
| Бюджет | `AVAILABILITY_MAX_EXTERNAL_CHECKS` (12 проверок за цикл), интервал 15 мин |

Клиент и парсер: `ai/availability_probes.py`. `3xx` в HTTP-ответе считается успехом
(ответ от нашего nginx дошёл), `4xx/5xx` — подменой ответа.

### VK API

| Параметр | Значение |
|----------|----------|
| API base | `https://api.vk.com/method/*` v5.199 |
| OAuth redirect | `https://oauth.vk.com/blank.html` |
| Android client_id | `6287487` (PC OAuth) |
| Calls app (AI agent) | `7793118` (silent_token auth) |

**Env-переменные** (файл `/opt/silent-vpn/backend/.env`):

```
VK_ID_APP_ID
VK_ID_CLIENT_SECRET
VK_GROUP_ID
VK_COMMUNITY_TOKEN
VK_AGENT_ACCESS_TOKEN
VK_BOT_WRITE_URL
VK_LOGIN
VK_PASSWORD
```

### SMTP (email)

```
SMTP_HOST
SMTP_PORT
SMTP_USER
SMTP_PASS
EMAIL_FROM
EMAIL_FROM_NAME
FRONTEND_URL
```

Реализация: `backend/app/services/email_service.py` (465=SSL, 587=STARTTLS).  
Шаблоны: verification, password reset, subscription activated.

### YuMoney

```
YUMONEY_WALLET_1..YUMONEY_WALLET_10       # номер кошелька YuMoney (пусто = слот выключен)
YUMONEY_SECRET_1..YUMONEY_SECRET_10       # секрет HTTP-уведомлений ИМЕННО этого кошелька (из кабинета YuMoney)
YUMONEY_SECRET                            # фолбэк-секрет, если у кошелька свой не задан (не рекомендуется на проде)
YUMONEY_AMOUNT_TOLERANCE=0.93             # допуск на комиссию YuMoney при сверке суммы webhook
YUMONEY_PAYMENT_TTL_MINUTES=30            # pending-платёж дольше этого — лениво помечается expired
PRICE_MONTHLY=199
PRICE_TWO_MONTHS=359
PRICE_QUARTERLY=478
PRICE_YEARLY=1499
```

Логика: `app/services/payment_service.py` (план: `.cursor/PLAN_PAYMENTS_YUMONEY.md`). До **10 кошельков** — расширение только через новую пару `YUMONEY_WALLET_N`/`YUMONEY_SECRET_N` в `.env`, без правок кода. Случайный выбор кошелька на каждый `/payments/init`. **Настройка на стороне YuMoney (обязательно на каждый кошелёк):** кабинет → «Настройки для разработчиков» → «HTTP-уведомления» → включить, URL `https://<домен>/api/payments/yumoney/notify`, скопировать секретное слово в `YUMONEY_SECRET_N`.

Магазин в приложении (`GET /api/payments/plans`): `monthly` (30д/199₽), `two_months` (60д/359₽), `quarterly` (90д/478₽). `yearly` остаётся в `PLAN_PRICES` для старых клиентов 1.0.160/161. Админская выдача (`GRANTABLE_PLANS`): + `two_months`, `half_year` (180д).

Тесты: `backend/scripts/test_payment_unit.py` (unit, без реальной БД — кошельки/подпись/весь чеклист notify/idempotency/статус, 37 тестов), `backend/scripts/smoke_payments.py` (прод, без реальной оплаты).

### Прочие secrets (`.env` на VPS)

```
SECRET_KEY
JWT_SECRET
POSTGRES_PASSWORD
REDIS_PASSWORD
ADMIN_LOGIN
ADMIN_PASSWORD
VPN_SERVER_IP
VPN_SERVER_PORT
WDTT_MASTER_PASSWORD
WDTT_PORT
WDTT_WG_PORT
INTERNAL_API_SECRET
MAX_DEVICES_PER_USER=3
```

### Анти-абуз регистрации (`.env`, не секреты — настройки)

```
ALLOWED_EMAIL_DOMAINS=["gmail.com","mail.ru","yandex.ru","icloud.com","vk.ru", ...]   # JSON-массив; [] = whitelist выключен
REGISTER_RATE_LIMIT_MAX=8            # попыток /auth/register с одного IP
REGISTER_RATE_LIMIT_WINDOW_MINUTES=30
```

Дефолты — в `app/config.py` (не нужно задавать в `.env`, если устраивает дефолтный список/лимит). Disposable-блоклист (`disposable-email-domains`, requirements.txt) работает всегда, без настроек — обновляется через `pip install -U` при деплое/пересборке. Логика: `app/services/email_validation.py`, `app/services/rate_limiter.py` (Redis fixed-window, fail-open без Redis).

Сгенерированные пароли при install: `/root/silent_credentials.txt`

---

## GitHub

| Параметр | Значение |
|----------|----------|
| Repo | `footballpredictions/Silent` |
| Ветки | `main`, `pc`, `android`, `ios` |
| Deploy token | PAT только в `.env.deploy` / локальном git config — **не коммитить** |

---

## Deploy-скрипты (Windows → VPS)

**Каноническое расположение** — только `scripts/` внутри каждой ветки.  
**Agent: не создавать** новые `deploy_*.py` / `check_*.py` в корне проекта.

SSH-секреты: `Silent-Project/.env.deploy` или `backend/.env.deploy` (шаблон `backend/scripts/.env.deploy.example`).

| Переменная | По умолчанию |
|------------|--------------|
| `DEPLOY_HOST` | `89.125.188.100` |
| `DEPLOY_USER` | `root` |
| `DEPLOY_PASS` | *(обязательно)* |
| `DEPLOY_REMOTE` | `/opt/silent-vpn/backend` |
| `DEPLOY_CONTAINER` | `backend-api-1` |

### Backend — `backend/scripts/` (ветка `main`)

Запуск: `cd backend` → `python scripts/<скрипт>.py`

| Скрипт | Назначение |
|--------|------------|
| `deploy_helper.py check` | Диагностика VPS |
| `deploy_helper.py install` | Первичная установка VPS (clone main, docker) |
| `deploy_helper.py status` | `docker compose ps` + логи |
| `deploy_helper.py creds` | Admin credentials с сервера |
| `deploy_stable.py` | Полный деплой: все `app/` + `ai/` + admin-ui/dist |
| `deploy_api.py` | Алиас `deploy_stable.py` (полный `app/`+`ai/`) |
| `deploy_vk_calls.py` | VK Calls auth + vk_manager + admin-ui |
| `deploy_config_sync.py` | ConfigSync / sync-state |
| `deploy_update_backend.py` | OTA API (без загрузки бинарников) |
| `deploy_wdtt_systemd.py` | wdtt-server как systemd service |

Общий модуль: `_deploy_common.py` (SSH, upload, `load_env()`).

**Полные списки файлов по каждому скрипту:** `backend/DEPLOY.md`, `pc/DEPLOY.md`, `android/DEPLOY.md`.

### PC OTA — `pc/scripts/` (ветка `pc`)

См. `pc/DEPLOY.md`.

```powershell
python scripts/deploy_release.py "<path-to-setup.exe>" <version>
```

### Android OTA — `android/scripts/` (ветка `android`)

См. `android/DEPLOY.md`.

```powershell
python scripts/deploy_release.py "<path-to.apk>" <version>
```

---

## Клиентские fallback URL (hardcoded)

PC-клиент (`pc/src/renderer/`):

| Константа | Значение |
|-----------|----------|
| `SERVER_URL` / `FALLBACK_PUBLIC` | `https://89-125-188-100.nip.io` |
| `SERVER_HOST` | `89.125.188.100` |
| `SERVER_PORT` (WDTT) | `56000` |
| `WG_TUNNEL_GATEWAY` | `10.66.66.1` |

Эти значения — fallback до загрузки конфига с сервера; не дублировать theme/UI-строки.
