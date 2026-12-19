from pydantic_settings import BaseSettings, SettingsConfigDict
from typing import List
import secrets


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", case_sensitive=True, extra="ignore")

    # App
    APP_NAME: str = "Silent VPN"
    APP_VERSION: str = "1.0.0"
    DEBUG: bool = False
    SECRET_KEY: str = secrets.token_hex(32)

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://silent:silent_pass@db:5432/silent_vpn"
    REDIS_URL: str = "redis://redis:6379"

    # JWT
    JWT_SECRET: str = secrets.token_hex(32)
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 дней
    # Долгоживущий refresh: клиент остаётся авторизованным до явного «Выйти».
    # При каждом /auth/refresh выдаётся новый refresh — активные пользователи обновляют срок.
    REFRESH_TOKEN_EXPIRE_DAYS: int = 3650  # ~10 лет

    # Email
    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASS: str = ""
    EMAIL_FROM: str = "noreply@silent-vpn.ru"
    EMAIL_FROM_NAME: str = "Silent VPN"
    FRONTEND_URL: str = "https://89-125-188-100.nip.io"

    # YuMoney — до 10 кошельков, каждый со своим секретом уведомлений.
    # Добавление нового кошелька = только новая пара env-переменных, без изменения кода.
    YUMONEY_WALLET_1: str = ""
    YUMONEY_SECRET_1: str = ""
    YUMONEY_WALLET_2: str = ""
    YUMONEY_SECRET_2: str = ""
    YUMONEY_WALLET_3: str = ""
    YUMONEY_SECRET_3: str = ""
    YUMONEY_WALLET_4: str = ""
    YUMONEY_SECRET_4: str = ""
    YUMONEY_WALLET_5: str = ""
    YUMONEY_SECRET_5: str = ""
    YUMONEY_WALLET_6: str = ""
    YUMONEY_SECRET_6: str = ""
    YUMONEY_WALLET_7: str = ""
    YUMONEY_SECRET_7: str = ""
    YUMONEY_WALLET_8: str = ""
    YUMONEY_SECRET_8: str = ""
    YUMONEY_WALLET_9: str = ""
    YUMONEY_SECRET_9: str = ""
    YUMONEY_WALLET_10: str = ""
    YUMONEY_SECRET_10: str = ""
    # Фолбэк-секрет, если у конкретного кошелька свой не задан (не рекомендуется для прода)
    YUMONEY_SECRET: str = ""
    YUMONEY_RELAY_SYNC_TOKEN: str = ""
    # Допуск на комиссию YuMoney при сверке суммы платежа (0.93 = принимаем от 93% ожидаемой суммы)
    YUMONEY_AMOUNT_TOLERANCE: float = 0.93
    # TTL ожидания оплаты — после этого pending платёж считается просроченным
    YUMONEY_PAYMENT_TTL_MINUTES: int = 30
    PAYMENT_VPN_LEASE_ENABLED: bool = False
    # RollyPay. Ключ и секрет только в env сервера, в репозиторий не класть.
    ROLLYPAY_API_KEY: str = ""
    ROLLYPAY_SIGNING_SECRET: str = ""
    ROLLYPAY_TERMINAL_ID: str = "9735ac36-6b4d-48d4-8202-098268a5d970"
    ROLLYPAY_API_URL: str = "https://api.rollypay.io/api/v1/payments"

    # Admin
    ADMIN_LOGIN: str = "admin"
    ADMIN_PASSWORD: str = "change_me_123"
    # MFA: код подтверждения входа на эту почту (пустая строка = MFA выключен)
    ADMIN_MFA_EMAIL: str = "silent27@bk.ru"
    # Публичный Host админки (nginx). Tunnel 10.66.66.1 тоже разрешён в AdminHostGuard.
    ADMIN_PUBLIC_HOST: str = "89-125-188-100.nip.io"
    ADMIN_SESSION_HOURS: int = 12
    ADMIN_MFA_CODE_TTL_MINUTES: int = 10
    ADMIN_MFA_MAX_ATTEMPTS: int = 5
    ADMIN_LOGIN_RATE_LIMIT_MAX: int = 10
    ADMIN_LOGIN_RATE_LIMIT_WINDOW_SECONDS: int = 300
    # Сколько браузеров/устройств можно держать как trusted (ПК + телефон = 2).
    # При полном лимите чужое устройство не получит MFA и не войдёт.
    ADMIN_TRUSTED_DEVICES_MAX: int = 2

    # VK AI Assistant (Android client token for calls.create / TURN hashes)
    VK_LOGIN: str = ""
    VK_PASSWORD: str = ""
    # Токен Android-клиента (6287487): vk1.a.... — приоритет над OAuth/БД
    VK_AGENT_ACCESS_TOKEN: str = ""
    VK_CLIENT_IDS: List[int] = [6287487, 8202606]

    # VK Community bot (config delivery via messages)
    VK_GROUP_ID: int = 0
    VK_COMMUNITY_TOKEN: str = ""

    # VK Звонки (AI-агент: silent_token → calls.start, app calls.vk.com)
    VK_CALLS_CLIENT_SECRET: str = ""

    # VK ID (user linking)
    VK_ID_APP_ID: int = 0
    VK_ID_CLIENT_SECRET: str = ""
    VK_ID_REDIRECT_URI: str = "https://89-125-188-100.nip.io/api/auth/vk/callback"
    VK_MESSAGES_REDIRECT_URI: str = "https://89-125-188-100.nip.io/api/auth/vk/messages-callback"
    VK_BOT_WRITE_URL: str = "https://vk.com/write-239092728"

    # VPN Server
    VPN_SERVER_IP: str = ""
    VPN_SERVER_PORT: int = 56000
    WG_PORT: int = 56001
    # wdtt0 на проде уже 10.66.0.0/16; /24 (~253 IP) — искусственный потолок backend.
    WG_SUBNET: str = "10.66.0.0/16"
    MAX_DEVICES_PER_USER: int = 3
    WDTT_MASTER_PASSWORD: str = ""
    # Shared secret for server-to-server online reports from wdtt-server
    INTERNAL_API_SECRET: str = ""
    WG_SERVER_PUBLIC_KEY: str = ""
    SESSION_ONLINE_TIMEOUT_MINUTES: int = 10
    SESSION_MAX_AGE_DAYS: int = 7
    SESSION_IDLE_HOURS: int = 6
    TRIAL_DAYS: int = 3

    # Hive (Улей / Соты) — лимит по CPU/RAM/каналу + ёмкость по активным пользователям
    HIVE_CPU_PERCENT_THRESHOLD: float = 85.0
    HIVE_MEM_PERCENT_THRESHOLD: float = 88.0
    HIVE_BANDWIDTH_PERCENT_THRESHOLD: float = 80.0
    HIVE_LINK_CAPACITY_MBPS: float = 1000.0
    HIVE_LINK_TARGET_UTILIZATION_PERCENT: float = 70.0
    HIVE_TARGET_ACTIVE_USER_MBPS: float = 10.0
    HIVE_NETWORK_INTERFACE: str = ""
    HIVE_CELL_HTTP_TIMEOUT_SEC: float = 15.0
    HIVE_PROVISION_SSH_TIMEOUT_SEC: int = 45
    HIVE_PROVISION_STALE_MINUTES: int = 20
    HIVE_CELL_AGENT_PORT: int = 9100
    # Запасной HTTPS Улья (не 443). Пусто = старое поведение: публикуем только то,
    # что кто-то реально открыл на Улье (nginx listen + ufw). Иначе клиенты и письма
    # получают мёртвые адреса и ждут таймаут на каждом фолбэке (регресс 2026-09-16).
    HIVE_API_ALT_PORTS: str = ""
    # На проде включает docker-compose (true). Локально/по умолчанию выкл — fail-safe.
    HIVE_API_PORT_AUTOSWITCH: bool = False
    HIVE_API_PORT_CONFIRM_CYCLES: int = 2
    HIVE_PROVISION_SSH_USER: str = "root"
    HIVE_WDTT_BINARY_PATH: str = ""
    HIVE_REBALANCE_EXISTING_DEVICES: bool = True

    # Proxy fleet (SOCKS) — отдельно от VPN/Улья; не меняет маршрутизацию WG
    PROXY_PROVISION_SSH_USER: str = "root"
    PROXY_PROVISION_SSH_TIMEOUT_SEC: int = 60
    PROXY_AGENT_PORT: int = 9101
    PROXY_AGENT_HTTP_TIMEOUT_SEC: float = 10.0
    PROXY_SOCKS_PORT: int = 1080
    PROXY_SOCKS_USER: str = "silent"
    PROXY_HTTP_PORT: int = 3128
    PROXY_HTTP_USER: str = "top10proxy"
    # Пароль HTTP-прокси: задавать в .env на Улье (PROXY_HTTP_PASS), не в git
    PROXY_HTTP_PASS: str = ""
    PROXY_MTPROTO_PORT: int = 8443
    PROXY_HEALTH_INTERVAL_SEC: int = 60
    PROXY_HEALTH_FAIL_THRESHOLD: int = 3
    # Адаптивная ёмкость: сэмплы нагрузки и p95 на онлайн-пользователя
    HIVE_CAPACITY_SAMPLE_INTERVAL_SEC: int = 10
    HIVE_CAPACITY_SAMPLE_RETENTION_HOURS: int = 168
    HIVE_CAPACITY_MAX_SAMPLES_PER_CELL: int = 3000
    HIVE_CAPACITY_MIN_SAMPLES: int = 5
    HIVE_CAPACITY_MIN_ONLINE_FOR_LEARN: int = 1
    # Живой лимит: пересчёт от текущего онлайн и CPU/RAM/канала (обновляется каждые 10 с)
    HIVE_CAPACITY_MIN_ONLINE_FOR_LIVE: int = 2
    HIVE_CAPACITY_LIVE_WEIGHT: float = 0.65
    # p50 маржинальной нагрузки (не p95 — иначе один 4K-зритель занижает лимит для всех)
    HIVE_CAPACITY_PERCENTILE: float = 50.0
    # Доля онлайн, которые одновременно качают тяжёлый трафик (остальные — лёгкий фон)
    HIVE_CAPACITY_PEAK_ACTIVE_SHARE: float = 0.10
    HIVE_CELL_CPU_POWER_RATIO_DEFAULT: float = 0.35
    HIVE_CELL_MEM_POWER_RATIO_DEFAULT: float = 0.35
    # Ширина канала сот: по умолчанию 1 Гбит; первая сота — 10 Гбит (см. hive_service.default_link_capacity_for_new_cell)
    HIVE_CELL_DEFAULT_LINK_CAPACITY_MBPS: float = 1000.0
    HIVE_CELL_FIRST_LINK_CAPACITY_MBPS: float = 10000.0
    HIVE_CAPACITY_FALLBACK_CPU_PER_USER: float = 2.0
    HIVE_CAPACITY_FALLBACK_MEM_PER_USER: float = 0.5
    # Гистерезис: пороги «остыл» (~70% от порога перегрузки)
    HIVE_COOLDOWN_CPU_PERCENT: float = 60.0
    HIVE_COOLDOWN_MEM_PERCENT: float = 62.0
    HIVE_COOLDOWN_NET_PERCENT: float = 56.0
    HIVE_COOLDOWN_STABLE_SEC: int = 180
    # Фоновая балансировка офлайн-устройств по CPU/RAM/каналу
    HIVE_REBALANCE_INTERVAL_SEC: int = 30
    HIVE_REBALANCE_ON_HARDWARE: bool = True
    HIVE_REBALANCE_HARDWARE_BATCH: int = 3
    HIVE_REBALANCE_RETURN_BATCH: int = 5
    # На соты только когда онлайн на Улье ≥ этой доли от лимита (CPU/RAM сами по себе не трогают)
    HIVE_SPILL_ONLINE_FRACTION: float = 0.85
    HIVE_SPILL_MIN_QUEEN_ONLINE: int = 0
    # Manifest устройств на соты (не полный дамп БД)
    HIVE_CELL_MANIFEST_SYNC_ENABLED: bool = True
    # Автообновление cell-agent на сотах (SSH из БД), интервал как в админке Улей
    HIVE_CELL_MAINTENANCE_INTERVAL_SEC: int = 10
    HIVE_CELL_AGENT_AUTO_UPGRADE_ENABLED: bool = True
    # После фейла SSH/апгрейда не долбить соту каждые 2 мин (ночные флапы сети).
    HIVE_CELL_AGENT_UPGRADE_FAIL_COOLDOWN_SEC: int = 1800
    # True = новые VPN на соты при перегрузке Улья; офлайн переносится фоном
    HIVE_WORKER_ROUTING_ENABLED: bool = True
    # Standby / HA: локальный API на соте, если Улей недоступен (без GitHub-backup)
    HIVE_STANDBY_ENABLED: bool = True

    # --- Агент доступности (детекция DPI/ТСПУ) ---
    # Только чтение: пробы не меняют состояние сервера и не рестартят сервисы.
    AVAILABILITY_AGENT_ENABLED: bool = True
    AVAILABILITY_AGENT_INTERVAL_SEC: int = 1800
    # Внешние пробы с российских нод (check-host.net). False = только локальные + клиенты.
    AVAILABILITY_EXTERNAL_ENABLED: bool = True
    AVAILABILITY_RU_NODES: int = 4
    AVAILABILITY_WORLD_NODES: int = 2
    # Бюджет дополнительных каналов; ping/TCP выбранных узлов покрываем всегда.
    AVAILABILITY_MAX_EXTERNAL_CHECKS: int = 12
    # 0 = все активные узлы, включая новые соты; положительное число = явный лимит.
    AVAILABILITY_MAX_EXTERNAL_TARGETS: int = 0
    AVAILABILITY_CLIENT_WINDOW_MINUTES: int = 30
    # Пробы «сота → Улей / сота → сота» через cell-agent /v1/net-probe
    AVAILABILITY_PEER_PROBE_ENABLED: bool = True
    AVAILABILITY_LOCAL_TIMEOUT_SEC: float = 6.0
    # Ресурсы важнее диагностики: при такой загрузке хоста цикл пропускается
    AVAILABILITY_SKIP_IF_CPU_PERCENT: float = 85.0
    AVAILABILITY_SKIP_IF_MEM_PERCENT: float = 92.0
    # Инциденты: сколько циклов подряд проблема должна подтвердиться перед записью
    AVAILABILITY_INCIDENT_CONFIRM_CYCLES: int = 2
    # Повторное напоминание о той же проблеме — не чаще, чем раз в N часов
    AVAILABILITY_INCIDENT_RENOTIFY_HOURS: float = 12.0
    AVAILABILITY_INCIDENT_MAX_PER_CYCLE: int = 2

    # Subscription prices (магазин: месяц / 2 мес / 3 мес; yearly — для старых клиентов)
    PRICE_MONTHLY: float = 199.0
    PRICE_TWO_MONTHS: float = 359.0
    PRICE_QUARTERLY: float = 478.0  # 3 месяца
    PRICE_YEARLY: float = 1499.0
    # Тарифы на 5 устройств (тот же срок, другие цены)
    PRICE_MONTHLY_5: float = 330.0
    PRICE_TWO_MONTHS_5: float = 594.0
    PRICE_QUARTERLY_5: float = 792.0

    # Referral (growth phase): +30/+30 after invitee's first paid plan.
    # Soft anti-abuse: max rewarded bonuses per inviter per rolling 30 days.
    # Policy may tighten after ~1000 users (see MEMORY_BANK).
    REFERRAL_BONUS_DAYS: int = 30
    REFERRAL_MONTHLY_REWARD_LIMIT: int = 10

    # CORS
    ALLOWED_ORIGINS: List[str] = ["*"]

    # --- Анти-абуз регистрации ---
    # Одноразовые/временные почты (suahi.com и т.п.) блокируются всегда через пакет
    # disposable-email-domains (requirements.txt), независимо от списка ниже.
    # Если список не пуст — регистрация разрешена ТОЛЬКО с этих доменов (whitelist).
    # Пусто = отключить whitelist (проверяется только disposable-блоклист).
    ALLOWED_EMAIL_DOMAINS: List[str] = [
        "gmail.com", "googlemail.com",
        # Mail.ru основные ящики. internet.ru — анонимайзер / одноразовые «красивые»
        # адреса → в BLOCKED_EMAIL_DOMAINS (email_validation.py), не сюда.
        "mail.ru", "bk.ru", "list.ru", "inbox.ru",
        "yandex.ru", "yandex.com", "yandex.by", "yandex.kz", "ya.ru",
        "icloud.com", "me.com", "mac.com",
        "vk.ru",
    ]
    # Лимит регистраций с одного IP (антибот/скрипты, помимо email-проверок)
    REGISTER_RATE_LIMIT_MAX: int = 8
    REGISTER_RATE_LIMIT_WINDOW_MINUTES: int = 30

    # Build agent (OTA nightly + admin «Собрать релиз»)
    BUILD_AGENT_GIT_URL: str = "https://github.com/footballpredictions/Silent.git"
    BUILD_AGENT_TIMEOUT_SEC: int = 3600


settings = Settings()
