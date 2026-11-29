# Пробник VPN из РФ

Пробник запускается на выделенном Linux-хосте с российским выходом в интернет. Нужны Python 3.11+, `ip`, `wg`, `curl`, поддержка WireGuard в ядре и штатный `wdtt-client` для Linux из `pc/wdtt-go`. Используется отдельный аккаунт Silent VPN с доступом к проверяемым серверам и постоянным идентификатором устройства.

## Конфигурация

Сохраните конфигурацию как `/etc/silent-vpn-probe.json`, владелец `root`, права `0600`. `api_url` — действующий HTTPS-адрес API, доступный непосредственно с машины пробника. Укажите актуальную версию своего `wdtt-client`.

```json
{
  "api_url": "https://vpn.example.test",
  "wdtt_binary": "/usr/local/bin/wdtt-client",
  "app_version": "1.0.175",
  "device_fingerprint": "vpn-probe-ru-01",
  "email": "monitor@example.test",
  "password": "",
  "agent_token": ""
}
```

Сгенерируйте `agent_token` через `secrets.token_urlsafe(32)` и передайте значение по защищённому каналу. На Улье нужна только его SHA-256-сумма в `app_settings` под ключом `vpn_availability_agent_token_sha256`. Запись этого ключа включает приём результатов. Удаление ключа отключает приём, замена отзывает предыдущий токен. Токен не даёт доступа к админке. У хоста пробника отдельный аккаунт и ограниченный доступ, поскольку штатный WDTT принимает пароль и ссылки через аргументы процесса.

## Запуск

Установите `scripts/vpn_availability_agent.py` в `/opt/silent-vpn-probe/`. Первый проход запускается командой `sudo python3 /opt/silent-vpn-probe/vpn_availability_agent.py /etc/silent-vpn-probe.json`. В админке нужно дождаться статусов в «Улей → Доступность серверов». Если проход не стартует, сначала проверьте прямую доступность API и что IP этого хоста определяется как российский.

Для постоянной работы используйте две единицы systemd.

`/etc/systemd/system/silent-vpn-probe.service`

```ini
[Unit]
Description=Silent VPN connection probe from Russia
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/silent-vpn-probe/vpn_availability_agent.py /etc/silent-vpn-probe.json
TimeoutStartSec=20min
UMask=0077
```

`/etc/systemd/system/silent-vpn-probe.timer`

```ini
[Unit]
Description=Periodic Silent VPN connection probe

[Timer]
OnBootSec=2min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
```

После установки запустите `systemctl daemon-reload` и `systemctl enable --now silent-vpn-probe.timer`. Журнал `journalctl -u silent-vpn-probe.service` выводит итог по слотам без учётных данных.

Пробник запускает стандартный WDTT и получает WireGuard-конфигурацию. Запрос к контрольному HTTPS-адресу выполняется внутри отдельного сетевого пространства с единственным маршрутом через WireGuard. Отказ виден после двух попыток при работающем контрольном соединении. После изменения IP или порта и через 30 минут без свежего результата статус становится «Нет свежей проверки».
