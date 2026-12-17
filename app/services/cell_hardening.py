"""Базовая гигиена соты: включённый фаервол, TTL наружу 64, egress без IPv6.

До 2026-09-06 сота после подключения жила с выключенным ufw и пустым `iptables
INPUT`: наружу торчало всё, что слушало на 0.0.0.0. Этот модуль строит bash-блок,
который закрывает такую соту сразу при провижининге
(`hive_provision_service.provision_cell_via_ssh`) и может быть применён к уже
работающей соте: `python scripts/deploy_ai_cell.py harden --host <ip>`.

Инварианты (.cursor/rules/vpn-safety.mdc):
  * 22/tcp, 56000/udp, 56001/udp остаются открытыми — на них держатся клиенты
    1.0.160/1.0.161, wdtt при этом не трогаем и не рестартим;
  * ufw включается только после `DEFAULT_FORWARD_POLICY=ACCEPT`, иначе на соте
    умирает транзит клиентского трафика;
  * порт cell-agent на обычной соте остаётся публичным намеренно: клиенты ходят
    на него как на запасной API, когда Улей недоступен (`standby_api_urls`).
    Сужает его только AI-профиль (`ai_exit_node.hygiene_script`) — сота с
    `ai_exit` из списка standby исключена.
"""
from __future__ import annotations

import base64
import ipaddress
import re
import shlex

HARDEN_ROOT = "/opt/silent-vpn/hardening"
HARDEN_UNIT = "silent-cell-hardening"
CLIENT_NET = "10.66.0.0/16"

#: Порты, которые обязаны остаться доступными снаружи (иначе падают старые клиенты).
KEEP_OPEN_UDP = (56000, 56001)
KEEP_OPEN_TCP = (22,)

SSH_GUARD_STATE = r"/run/silent-cell-ssh\.[a-zA-Z0-9]+"

_FAIL2BAN_SH = r"""
exec 9>/run/lock/silent-cell-ssh-guard.lock
flock -w 15 9
install -d -m 0755 /etc/fail2ban/jail.d
jail=/etc/fail2ban/jail.d/99-silent-sshd.local
work="$(mktemp -d /run/silent-cell-ban.XXXXXX)"
active_before=no
if systemctl is-active --quiet fail2ban; then active_before=yes; fi
if [ -f "$jail" ]; then cp -p "$jail" "$work/original"; fi
inherited=
if command -v fail2ban-client >/dev/null; then
  # Ubuntu's stock jail may have no ignoreip option to interpolate.
  # Preserve configured exceptions when updating an existing installation.
  inherited="$(fail2ban-client -d 2>/dev/null | /usr/bin/python3 -c '
import ast, sys
for line in sys.stdin:
    if not line.startswith("["):
        continue
    try:
        command = ast.literal_eval(line)
    except (ValueError, SyntaxError):
        continue
    if command[:3] == ["set", "sshd", "addignoreip"]:
        print(*command[3:], end=" ")
')"
fi
jail_ignore="$(printf '%s\n' $trusted $inherited | awk 'NF && !seen[$0]++' | paste -sd ' ' -)"
restore_jail() {
  result=$?
  if [ "$result" -ne 0 ]; then
    if [ -f "$work/original" ]; then
      install -m 0644 "$work/original" "$jail"
    else
      rm -f -- "$jail"
    fi
    if [ "$active_before" = yes ]; then fail2ban-client reload >/dev/null 2>&1 || true
    else systemctl stop fail2ban >/dev/null 2>&1 || true; fi
  fi
  rm -f -- "$work/original" "$work/jail"
  rmdir "$work"
}
trap restore_jail EXIT
cat > "$work/jail" << SILENT_JAIL
[sshd]
enabled = true
backend = systemd
port = 22
maxretry = 6
findtime = 10m
bantime = 1h
ignoreip = $jail_ignore
action = iptables-multiport[name=sshd, port=22, protocol=tcp, chain=INPUT]
SILENT_JAIL
install -m 0644 "$work/jail" "$jail"
if ! command -v fail2ban-client >/dev/null || ! /usr/bin/python3 -c 'from systemd import journal' 2>/dev/null; then
  apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 update -qq
  apt-get -o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 \
    -y -qq --no-upgrade --no-install-recommends install fail2ban python3-systemd
fi
fail2ban-client -t
if systemctl is-active --quiet fail2ban; then
  fail2ban-client reload
  # Changing action families can leave the old live jail without an action.
  if ! fail2ban-client get sshd actions | grep -Fxq iptables-multiport; then
    fail2ban-client reload --restart sshd
  fi
else
  systemctl start fail2ban
fi
for attempt in $(seq 1 10); do
  if fail2ban-client status sshd; then break; fi
  sleep 1
done
fail2ban-client status sshd >/dev/null
fail2ban-client get sshd actions | grep -Fxq iptables-multiport
ignored="$(fail2ban-client get sshd ignoreip)"
for address in $trusted; do
  if ! printf '%s\n' "$ignored" | grep -Fxq "$address" &&
     ! printf '%s\n' "$ignored" | awk -v ip="$address" '$NF == ip {found=1} END {exit !found}'; then
    echo "Fail2ban sshd: missing management IP $address" >&2
    exit 1
  fi
  fail2ban-client set sshd unbanip "$address" >/dev/null
done
systemctl enable fail2ban
restore_jail
trap - EXIT
echo "SSH_FAIL2BAN=ready"
"""

_SSH_PASSWORD_SH = r"""
config=/etc/ssh/sshd_config
test ! -L "$config"
state="$(mktemp -d /run/silent-cell-ssh.XXXXXX)"
cp -p "$config" "$state/original"
candidate="$(mktemp /etc/ssh/.silent-access.XXXXXX)"
trap 'rm -f -- "$candidate"' EXIT
awk '
  /^# BEGIN SILENT CELL SSH ACCESS$/ { skip=1; next }
  /^# END SILENT CELL SSH ACCESS$/ { skip=0; next }
  !skip {print}
  END { if (skip) exit 1 }
' "$config" > "$candidate"
pattern=\*
for address in $trusted; do pattern="$pattern,!$address"; done
cat >> "$candidate" << SILENT_SSH
# BEGIN SILENT CELL SSH ACCESS
Match Address $pattern
    PasswordAuthentication no
    KbdInteractiveAuthentication no
# END SILENT CELL SSH ACCESS
SILENT_SSH
/usr/sbin/sshd -t -f "$candidate"
effective() {
  /usr/sbin/sshd -T -f "$candidate" -C "user=$ssh_user,host=cell,addr=$1" |
    grep -Fx "passwordauthentication $2" >/dev/null
}
effective "$peer" yes
effective 203.0.113.1 no
effective 2001:db8::1 no
if cmp -s "$config" "$candidate"; then
  echo "SSH_POLICY=ready"
  exit 0
fi
sha256sum "$candidate" | awk '{print $1}' > "$state/expected"
cat > "$state/rollback" << 'SILENT_ROLLBACK'
#!/bin/bash
set -euo pipefail
state="${0%/*}"
exec 8>"$state/lock"
flock 8
test ! -e "$state/accepted" || exit 0
config=/etc/ssh/sshd_config
test "$(sha256sum "$config" | awk '{print $1}')" = "$(cat "$state/expected")" || exit 0
previous="$(mktemp /etc/ssh/.silent-rollback.XXXXXX)"
trap 'rm -f -- "$previous"' EXIT
cp -p "$state/original" "$previous"
/usr/sbin/sshd -t -f "$previous"
mv -fT "$previous" "$config"
systemctl reload ssh.service
touch "$state/rolled_back"
SILENT_ROLLBACK
chmod 0700 "$state/rollback"
unit="${state##*/}"
systemd-run --quiet --unit="$unit" --on-active=120s /bin/bash "$state/rollback"
systemctl is-active --quiet "$unit.timer"
cmp -s "$state/original" "$config"
chmod --reference="$config" "$candidate"
chown --reference="$config" "$candidate"
mv -fT "$candidate" "$config"
if ! systemctl reload ssh.service; then
  /bin/bash "$state/rollback"
  exit 1
fi
echo "SSH_POLICY_PENDING=$state"
"""


def _operator_key_script(public_key: str, source_ips: tuple[str, ...]) -> str:
    if not public_key:
        return ""
    fields = public_key.split()
    if len(fields) < 2 or fields[0] != "ssh-ed25519":
        raise ValueError("Для доступа оператора нужен публичный ключ SSH Ed25519")
    key = base64.b64decode(fields[1], validate=True)
    if len(key) != 51 or not key.startswith(b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20"):
        raise ValueError("Неверный формат публичного ключа оператора")
    if not source_ips:
        raise ValueError("Укажите хотя бы один доверенный IP для ключа оператора")
    sources = ",".join(source_ips)
    entry = f'from="{sources}",restrict,pty ssh-ed25519 {fields[1]} silent-cell-operator'
    return f"""
account=ubuntu
home="$(getent passwd "$account" | cut -d: -f6)"
test "$home" = /home/ubuntu
sudo -n -l -U "$account" | grep -Eq 'NOPASSWD: ALL[[:space:]]*$'
test ! -L "$home/.ssh" && test ! -L "$home/.ssh/authorized_keys"
group="$(id -gn "$account")"
install -d -m 0700 -o "$account" -g "$group" "$home/.ssh"
auth="$home/.ssh/authorized_keys"
entry={shlex.quote(entry)}
if ! grep -Fxq -- "$entry" "$auth" 2>/dev/null; then
  if grep -Fq -- {shlex.quote(fields[1])} "$auth" 2>/dev/null; then
    echo "Ключ оператора уже установлен с другой политикой доступа" >&2
    exit 1
  fi
  pending="$(mktemp "$home/.ssh/.silent-auth.XXXXXX")"
  trap 'rm -f -- "$pending"' EXIT
  if [ -f "$auth" ]; then cat "$auth" > "$pending"; fi
  printf '\n%s\n' "$entry" >> "$pending"
  chown "$account:$group" "$pending"
  chmod 0600 "$pending"
  mv -fT "$pending" "$auth"
  trap - EXIT
fi
"""


def ssh_guard_script(
    management_ips: tuple[str, ...],
    *,
    restrict_password: bool = False,
    operator_public_key: str = "",
    operator_ips: tuple[str, ...] = (),
) -> str:
    """Protect SSH only. Password restriction requires a second SSH login to commit."""
    ips = dict.fromkeys(str(ipaddress.ip_address(ip)) for ip in (*management_ips, "127.0.0.1", "::1"))
    operator_ips = tuple(dict.fromkeys(str(ipaddress.ip_address(ip)) for ip in operator_ips))
    trusted = shlex.quote(" ".join(ips))
    operator_sources = shlex.quote(" ".join(operator_ips))
    operator_setup = _operator_key_script(operator_public_key, operator_ips)
    return (
        '#!/bin/bash\nset -euo pipefail\n'
        'export LC_ALL=C DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l\n'
        'PATH="$PATH:/usr/sbin:/sbin"\n'
        'read -r peer remote_port local_addr local_port <<< "${SSH_CONNECTION:-}"\n'
        'case "$peer" in ""|*[!A-Fa-f0-9:.]*) echo "Missing SSH source IP" >&2; exit 1;; esac\n'
        'test "$local_port" = 22\n'
        'ssh_user="${SUDO_USER:-$(id -un)}"\n'
        f'password_trust={trusted}\noperator_sources={operator_sources}\npassword_trust="$password_trust $peer"\n'
        'trusted="$password_trust $operator_sources"\n'
        + _FAIL2BAN_SH
        + 'trusted="$password_trust"\n'
        + operator_setup
        + (_SSH_PASSWORD_SH if restrict_password else "")
    )

_BASELINE_SH = r"""#!/bin/bash
# Сгенерировано backend/app/services/cell_hardening.py. Идемпотентно, безопасно повторять.
set -u
PATH="$PATH:/usr/sbin:/sbin"
IPV6_MODE="__IPV6_MODE__"
WAN="$(ip -4 route show default 2>/dev/null | awk '{print $5; exit}')"

# TTL наружу = 64: иначе по TTL видно ОС клиента (Windows 128, Android 64)
# и сколько хопов он прошёл до соты.
if [ -n "$WAN" ]; then
  modprobe xt_HL 2>/dev/null || true
  iptables -t mangle -C POSTROUTING -o "$WAN" -j TTL --ttl-set 64 2>/dev/null \
    || iptables -t mangle -A POSTROUTING -o "$WAN" -j TTL --ttl-set 64 2>/dev/null \
    || echo "[harden] TTL-таргет недоступен, пропускаем"
fi

# IPv6 наружу: клиентам отдаём только IPv4, чтобы A и AAAA не давали разное гео.
if [ "$IPV6_MODE" = "off" ] && command -v ip6tables >/dev/null 2>&1; then
  ip6tables -C FORWARD -j DROP 2>/dev/null || ip6tables -A FORWARD -j DROP
  ip6tables -C OUTPUT -d 2000::/3 -j REJECT 2>/dev/null || ip6tables -A OUTPUT -d 2000::/3 -j REJECT
fi

# Если на соте стоит AI-профиль — его правила строже, переигрываем их следом.
[ -x /opt/silent-vpn/ai-exit/10-hygiene.sh ] && /opt/silent-vpn/ai-exit/10-hygiene.sh >/dev/null 2>&1
exit 0
"""


def _validate_port(value: int, what: str) -> int:
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError(f"{what}: ожидается порт 1..65535, получено {value!r}")
    return port


def _validate_net(value: str) -> str:
    net = (value or "").strip()
    if not re.fullmatch(r"[0-9]{1,3}(\.[0-9]{1,3}){3}/[0-9]{1,2}", net):
        raise ValueError(f"vpn_net: ожидается IPv4/CIDR, получено {value!r}")
    return net


def baseline_setup_block(
    *,
    agent_port: int = 9100,
    vpn_net: str = CLIENT_NET,
    ipv6_mode: str = "off",
) -> str:
    """Bash-блок гигиены: кладёт скрипт, включает ufw, вешает юнит и применяет всё.

    Вставляется в скрипт провижининга и запускается фазой `harden`. Ничего не
    рестартит из VPN-сервисов: ufw только добавляет свои цепочки.
    """
    if ipv6_mode not in ("off", "keep"):
        raise ValueError("ipv6_mode: off | keep")
    port = _validate_port(agent_port, "agent_port")
    net = _validate_net(vpn_net)
    body = _BASELINE_SH.replace("__IPV6_MODE__", ipv6_mode)
    allow_tcp = "\n".join(f"  ufw allow {p}/tcp >/dev/null 2>&1 || true" for p in KEEP_OPEN_TCP)
    allow_udp = "\n".join(f"  ufw allow {p}/udp >/dev/null 2>&1 || true" for p in KEEP_OPEN_UDP)

    return f"""
echo "[harden] базовая гигиена соты..."
mkdir -p {HARDEN_ROOT}
cat > {HARDEN_ROOT}/10-baseline.sh << 'BASELINEEOS'
{body}BASELINEEOS
chmod 755 {HARDEN_ROOT}/10-baseline.sh

# glibc: предпочитать IPv4 — иначе часть соединений уходит по IPv6 с другим гео.
if [ "{ipv6_mode}" = "off" ]; then
  grep -q '^precedence ::ffff:0:0/96  100' /etc/gai.conf 2>/dev/null \
    || echo 'precedence ::ffff:0:0/96  100' >> /etc/gai.conf
fi

# ufw: до включения обязателен ACCEPT в FORWARD, иначе умрёт транзит клиентов.
if command -v ufw >/dev/null 2>&1; then
  sed -i 's/^DEFAULT_FORWARD_POLICY=.*/DEFAULT_FORWARD_POLICY="ACCEPT"/' /etc/default/ufw 2>/dev/null || true
{allow_tcp}
{allow_udp}
  ufw allow {port}/tcp >/dev/null 2>&1 || true
  ufw allow from {net} >/dev/null 2>&1 || true
  if ufw status 2>/dev/null | head -1 | grep -qi inactive; then
    ufw --force enable >/dev/null 2>&1 || true
  fi
  ufw status 2>/dev/null | head -12
fi

cat > /etc/systemd/system/{HARDEN_UNIT}.service << 'HARDENEOS'
[Unit]
Description=Silent VPN cell baseline hardening (idempotent)
After=network-online.target ufw.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash -c 'for f in {HARDEN_ROOT}/[0-9]*.sh; do [ -x "$f" ] && "$f"; done; exit 0'

[Install]
WantedBy=multi-user.target
HARDENEOS
systemctl daemon-reload
systemctl enable {HARDEN_UNIT} >/dev/null 2>&1 || true
systemctl start {HARDEN_UNIT} >/dev/null 2>&1 || true
{HARDEN_ROOT}/10-baseline.sh
echo "[harden] ufw: $(ufw status 2>/dev/null | head -1)"
"""


def harden_script(
    *,
    agent_port: int = 9100,
    vpn_net: str = CLIENT_NET,
    ipv6_mode: str = "off",
) -> str:
    """Готовый скрипт для запуска по SSH на уже подключённой соте."""
    head = 'set -u\nexport DEBIAN_FRONTEND=noninteractive\nPATH="$PATH:/usr/sbin:/sbin"\n'
    tail = (
        '\necho "=== TTL ==="; iptables -t mangle -S POSTROUTING | grep -- "--ttl-set" || echo "(нет)"\n'
        'echo "=== ipv6 ==="; ip6tables -S FORWARD 2>/dev/null | tail -2 || echo "(нет ip6tables)"\n'
        'echo "=== done ==="\n'
    )
    return head + baseline_setup_block(
        agent_port=agent_port, vpn_net=vpn_net, ipv6_mode=ipv6_mode
    ) + tail
