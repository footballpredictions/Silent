# Деплой backend (ветка `main`)

**Репозиторий:** `Silent-Project/backend/`  
**Шпаргалка Agent:** полный список deploy-файлов — **этот файл**. Индекс по всем веткам: `backend/.cursor/MEMORY_BANK.md` → «Деплой».

Секреты SSH: `Silent-Project/.env.deploy` или `backend/.env.deploy` (шаблон `scripts/.env.deploy.example`).

С РФ `:22` Улья часто таймаут. `10.66.66.1:22` — SSH Улья **только если VPN на слоте Улья**. На соте `10.66.66.1` — шлюз соты, пароль Улья не подходит. `:9100` соты — HTTP API, **не деплой**. Обход: SSH-прыжок ПК → Сота 1/2 `:22` → Улей `:22` (`DEPLOY_JUMP_HOSTS` / `DEPLOY_JUMP_PASS`, иначе на соту тот же `DEPLOY_PASS`).

```powershell
pip install paramiko
cd backend
```

Для точечного обновления Python Улья предусмотрен `deploy_stable.py --python-only ... --rolling-api`. Режим сначала запускает и проверяет запасной процесс Uvicorn, затем заменяет два рабочих процесса по одному и снимает запасной. Проверка доступности API идёт на протяжении выкладки. При сбое восстанавливаются предыдущие файлы. Контейнеры, nginx, WDTT и DNAT остаются в работе.

Перед запуском Uvicorn на новой установке выполните `python -m app.schema_migrations` с настройками API. Обновлённый Dockerfile делает это до запуска главного процесса. При обновлении существующего образа через `deploy_stable.py` укажите модуль миграций среди изменённых файлов. Процесс API проверяет версию схемы при запуске. Ошибка миграции останавливает замену рабочих процессов. На тестовой базе PostgreSQL 16 с именем `silent_test` на localhost задайте `SILENT_TEST_DATABASE_URL` в формате SQLAlchemy с драйвером asyncpg и запустите `python scripts/test_schema_migrations_integration.py`.

Только для первого перехода с проверенной версии Улья на `api_schema_v1` используйте `python scripts/deploy_stable.py --python-only app/schema_migrations.py app/main.py --rolling-api --adopt-v1`. Команда сверяет контрольную сумму прежнего `main.py`, проверяет колонки и историю миграций, затем записывает одну отметку в `hive_schema_migrations`. Повторных изменений схемы и переназначения устройств нет. Если проверка не проходит, остановитесь и проверьте причину на копии БД. Откат исходников сохраняет совместимую отметку версии БД. Для последующих версий оформляйте отдельные транзакционные шаги миграции.

Для новых VPS, подключаемых через «Улей» → «Автоподключение», файл `app/.hive-cell-access.json` на хосте Улья может содержать `management_ips` (служебные источники пароля), `operator_ips` (маршруты доступа по ключу) и `operator_public_key` (только публичный Ed25519). Парольный SSH также разрешён с Улья и фактического адреса провижининга. Fail2ban применяется к TCP :22. При наличии ключа используется штатная учётная запись `ubuntu` с уже настроенным `sudo`. Улей проверяет новый SSH-сеанс, прежде чем запускать WDTT и агент.

`--enable-tunnel-acl` при точечном `--rolling-api` добавляет include списка новых сот в конфигурацию nginx. Автоподключение выдаёт доступ к туннельному HTTP API по одному IPv4, проверяет `nginx -t`, выполняет штатную перезагрузку конфигурации и проверяет HTTP с новой соты. Файл `ssl/hive-cell-<UUID>.allow` сохраняется на хосте. При ошибке подключения или удалении из админки снимается только запись этой соты. Статические разрешения старых узлов хранятся отдельно в `docker/nginx.conf`. Исходная конфигурация сохраняется как `docker/nginx.conf.before-hive-tunnel-acl`.

---

## Все файлы деплоя в этом репозитории

| Файл | Запуск | Что делает |
|------|--------|------------|
| `scripts/_deploy_common.py` | *(модуль)* | SSH, `.env.deploy`, upload — импортируется скриптами |
| `scripts/.env.deploy.example` | *(шаблон)* | Пример `DEPLOY_HOST`, `DEPLOY_PASS`, … |
| `scripts/deploy_balloon_deflate.py` | `python scripts/deploy_balloon_deflate.py` | Хост Улья: снять virtio balloon (MemTotal 10→16GiB), systemd oneshot+timer; **не** трогает wdtt |
| `scripts/deploy_helper.py` | `python scripts/deploy_helper.py <action>` | VPS: check / install / status / creds |
| `scripts/deploy_stable.py` | `python scripts/deploy_stable.py` | **Единственный** деплой backend на прод: все `app/**/*.py`, `ai/**/*.py`, `admin-ui/dist`, `docker-compose.yml` (volume app/ai) |
| `scripts/deploy_api.py` | `python scripts/deploy_api.py` | Алиас → `deploy_stable.py` (FILES-список больше не используется) |
| `scripts/restore_api_container.py` | `python scripts/restore_api_container.py` | Алиас → `deploy_stable.py` |
| `scripts/deploy_vk_calls.py` | `python scripts/deploy_vk_calls.py` | VK Calls, VK ID, агент + admin-ui/dist |
| `scripts/deploy_config_sync.py` | `python scripts/deploy_config_sync.py` | ConfigSync / sync-state |
| `scripts/deploy_update_backend.py` | `python scripts/deploy_update_backend.py` | OTA API (без .exe/.apk) + admin-ui/dist |
| `scripts/deploy_wdtt_systemd.py` | `python scripts/deploy_wdtt_systemd.py` | wdtt-server как systemd на VPS |
| `scripts/deploy_threat_dns.py` | `python scripts/deploy_threat_dns.py` | DNS-фильтр угроз (dnsmasq + HaGeZi TIF) на Улье |
| `scripts/deploy_vps_cleanup.py` | `python scripts/deploy_stable.py --python-only app/api/admin.py app/api/vpn.py app/schemas/vpn.py app/services/vps_cleanup_settings.py app/services/inactive_user_cleanup.py --with-admin-ui --with-vps-cleanup` | Установка host cleaner после проверки API; автоочистка и ручной запуск без перезапуска WDTT |
| `scripts/deploy_telegram_proxy.py` | `python scripts/deploy_telegram_proxy.py` | MTProto (mtg) для Telegram + theme URL |
| `scripts/deploy_hive.py` | `python scripts/deploy_hive.py` | Улей: Hive API, cell-agent, admin-ui/dist |
| `scripts/deploy_cell_agent.py` | `python scripts/deploy_cell_agent.py <cell_ip>` | cell-agent на отдельной VPS-соте |
| `scripts/apply_security_phase1.py` | `python scripts/apply_security_phase1.py` | UFW, fail2ban, bind API `127.0.0.1:8000` (+ sync кода) |
| `scripts/audit_hive_security.py` | `python scripts/audit_hive_security.py [--attempts N --pause SEC]` | Read-only аудит Улья: правила про 443/22, входы SSH, ключи, cron, docker, следы вторжения. Ничего не рестартит |
| `scripts/diag_hive_tls_443.py` | `python scripts/diag_hive_tls_443.py` | Read-only: жив ли вход HTTPS Улья (Host обязателен: на 443 `return 444`) |
| `scripts/install.sh` | на сервере / через `deploy_helper install` | Первичная установка Docker + clone |
| `scripts/gen_certs.sh` | на сервере | Перегенерация TLS |

**Не создавать** новые `deploy_*.py` вне `scripts/`.

---

## Куда на VPS

| Параметр | Значение |
|----------|----------|
| Путь backend | `/opt/silent-vpn/backend` (`DEPLOY_REMOTE`) |
| Docker API | `backend-api-1` (`DEPLOY_CONTAINER`) |
| OTA (хост) | `/opt/silent-vpn/backend/update/pc/`, `…/update/android/`, `…/update/linux/`, `…/update/mac/`, `…/update/openwrt/` |
| OTA (в контейнере) | `/app/update/pc/`, `/app/update/android/`, `/app/update/linux/`, `/app/update/mac/`, `/app/update/openwrt/` |

---

## `deploy_helper.py` — подкоманды

| Команда | Назначение |
|---------|------------|
| `check` | uname, docker, disk, RAM |
| `install` | Docker, clone `main`, `.env`, `docker compose up` |
| `status` | `docker compose ps`, логи api |
| `creds` | Admin login/password с VPS |

---

## Какие исходники заливает каждый скрипт

### `deploy_stable.py` — всё Python backend (**единственный деплой на прод**)

- **Все** `app/**/*.py`
- **Все** `ai/**/*.py`
- `admin-ui/dist/**` (нужен `npm run build`)
- `docker-compose.yml` (volume `./app`, `./ai`)
- `cell-agent/*.py`, bash `fix_tunnel_dnat`

`python scripts/deploy_api.py` и `restore_api_container.py` вызывают `deploy_stable.py`.

Перед заливкой скрипт сам гоняет шесть проверок: `test_vpn_kick_unit.py`, `test_vpn_kick_storm_unit.py`, `test_deleted_user_vpn_unit.py`, `test_cell_agent_build_id_unit.py`, `test_availability_refresh_unit.py`, `test_availability_polling_unit.py`. Если инварианты dataplane сломаны (kick-шторм unpaid leftover, доступ удалённого аккаунта) — деплой **не начинается**. После рестарта API: health < 1.5с и не больше 40 строк `queen wg kick` за 20с, иначе скрипт падает (код уже на volume, это сигнал откатиться, а не «успешный деплой»).

`docker compose build` в этот цикл **не** входит. Образ — только при смене `Dockerfile.api` / `requirements.txt`.

### `deploy_vk_calls.py`

| Файл на VPS |
|-------------|
| `app/services/vk_calls_auth.py` |
| `app/services/vk_agent_auth.py` |
| `app/api/admin.py` |
| `app/config.py` |
| `app/services/subscription_service.py` |
| `app/api/vk_auth.py` |
| `app/services/vk_id_service.py` |
| `ai/vk_manager.py` |
| `ai/tunnel_monitor.py` |
| `app/services/user_hash_service.py` |
| `admin-ui/dist/**` |

### `deploy_config_sync.py`

| Файл на VPS |
|-------------|
| `app/services/config_sync_service.py` |
| `app/api/vpn.py` |
| `app/schemas/vpn.py` |
| `app/api/admin.py` |

### `deploy_update_backend.py`

| Файл на VPS |
|-------------|
| `app/main.py` |
| `app/api/admin.py` |
| `app/api/updates.py` |
| `app/services/update_service.py` |
| `app/services/build_agent_service.py` |
| `ai/release_build_scheduler.py` |
| `admin-ui/dist/**` |

Создаёт в контейнере `/app/update/pc`, `/app/update/android`, `/app/update/linux`.  
Volumes в `docker-compose.yml`: `./update`, `./build-agent`, docker.sock.

### Build Agent (OTA-сборка на VPS)

```powershell
python scripts/pack_build_secrets.py      # android/keystore → build-agent/secrets/
python scripts/deploy_build_agent.py      # скрипты + secrets на VPS
```

На VPS: Android SDK в `/opt/android-sdk` (mount в api), Docker для PC (Wine). См. `build-agent/README.md`.

### `deploy_wdtt_systemd.py`

Серверный лимит VPN оплаты выкатывается только после проверки отдельно подготовленного WDTT на стенде. По умолчанию выдача разрешений `PAYMENT_VPN_LEASE_ENABLED` и фильтрация узла `WDTT_ENFORCE_TEMPORARY_VPN_POLICY` выключены. Разрешения включаются на Улье после того, как все выходы временного VPN умеют проверять их и ограничивать обычный гостевой трафик. На узле политика резервирует `10.66.254.0/24` и прекращает запуск режима, если в ней уже есть сохранённые клиенты или не установлены правила nftables.

Для каждого проверяемого узла задаются IPv4 управляемого DNS в `WDTT_TEMPORARY_DNS_IPV4` и проверенные адреса HTTPS в `WDTT_GUEST_HTTPS_IPV4` и `WDTT_PAYMENT_HTTPS_IPV4`. Временные IP всегда имеют доступ к туннельному API по TCP 8000 в пределах своих правил. До включения проверяются вход и почта старых версий, RollyPay, ЮMoney, переход между сотами и оплата через сеть, где публичный API недоступен. Правила добавляются в собственную таблицу `silent_temporary_vpn`. Их отключение планируется вместе с отключением выдачи разрешений и проверкой активных временных сессий.

Не копирует Python-файлы. На VPS: `/usr/local/bin/wdtt-server`, `/etc/wdtt/`, unit `wdtt.service`.  
Нужен `DEPLOY_WDTT_MASTER_PASSWORD` в `.env.deploy`.

---

## Типовые команды

```powershell
# Единственный деплой backend на прод (все .py в контейнер)
cd admin-ui; npm run build; cd ..
python scripts/deploy_stable.py

# Диагностика
python scripts/deploy_helper.py check
python scripts/deploy_helper.py status

# Улей не открывается снаружи (read-only, прод не трогают)
python scripts/audit_hive_security.py
python scripts/diag_hive_tls_443.py
```

При плавающем блоке 443/22 SSH встаёт не с первой попытки: `connect()` сам
повторяет, терпение — `DEPLOY_SSH_ATTEMPTS` и `DEPLOY_SSH_PAUSE_SEC`
(по умолчанию 4 попытки с паузой 6 с).

`deploy_api.py` = `deploy_stable.py`. Тематические `deploy_vk_calls.py` / `deploy_hive.py` / `deploy_config_sync.py` по-прежнему со своими FILES — для прода-фиксов не использовать.

Перед любым деплоем с admin-ui: `cd admin-ui && npm run build`.

---

## Клиентские OTA

Загрузка `.exe` / `.apk` — **не здесь**, а в:

- `pc/DEPLOY.md` → `pc/scripts/deploy_release.py`
- `android/DEPLOY.md` → `android/scripts/deploy_release.py`

---

## Быстрый старт на сервере

```bash
curl -sSL https://raw.githubusercontent.com/footballpredictions/Silent/main/scripts/install.sh | sudo bash
```

Или с Windows: `python scripts/deploy_helper.py install`

## Docker: код на volume, не overlay образа

`./app` и `./ai` смонтированы в контейнер **:ro** (как `admin-ui/dist`). Recreate `api` не откатывает Python. Канон: `python scripts/deploy_stable.py`. `restore_api_container.py` — алиас полного деплоя.

| Команда | Риск |
|---------|------|
| `deploy_stable.py` | ✅ Безопасно |
| `docker compose restart api` | ✅ Безопасно |
| `docker compose up -d api --no-deps` | ⚠️ Recreate меняет IP — скрипт чинит DNAT. Не трогать `wdtt` |
| Тематические `deploy_*.py` с FILES | ❌ Не для прода-фиксов |

См. `MEMORY_BANK.md` → «Docker: код в контейнере».

### Пересборка образа — не при каждом деплое

`docker compose build api` в обычный деплой **не входит**. Python и админка — volume с хоста.

Пересобирать образ только если менялись `docker/Dockerfile.api` или `requirements.txt` (системные пакеты, pip в image). Тогда на VPS: `docker compose build api`, сразу `python scripts/deploy_stable.py` с Windows (DNAT + health). `wdtt` не рестартить.

## Безопасность (скрипты)

| Скрипт | Назначение |
|--------|------------|
| `apply_security_phase1.py` | UFW, fail2ban, `127.0.0.1:8000` в compose |
| `restore_api_container.py` | Алиас `deploy_stable.py` |

## После установки

SMTP, YuMoney, VK — см. разделы ниже в исторической документации или `MEMORY_BANK.md`.

```bash
cd /opt/silent-vpn/backend
docker compose restart api
docker compose logs -f api
```

## Порты

| Порт | Протокол | Назначение |
|------|----------|-----------|
| 80 | TCP | HTTP → HTTPS |
| 443 | TCP | HTTPS (API + Admin UI) |
| 8000 | TCP | FastAPI — **только 127.0.0.1** на хосте (не с интернета) |
| 56000 | UDP | WDTT/DTLS |
| 56001 | UDP | WireGuard |

## Архитектура

```
Internet → Nginx (443/80) → FastAPI (8000)
                              ├── PostgreSQL
                              └── Redis
UDP 56000 → wdtt-server (systemd) → WireGuard (56001)
```
