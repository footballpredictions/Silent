"""Автоматическая настройка VPN-соты по SSH (IP + root-пароль)."""
from __future__ import annotations

import io
import ipaddress
import json
import logging
import os
import re
import secrets
import shlex
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any

from app.config import settings
from app.services.cell_hardening import SSH_GUARD_STATE, baseline_setup_block, ssh_guard_script
from app.services.hive_tunnel_acl import allow_cell_tunnel, remove_cell_tunnel, resolve_cell_ipv4

logger = logging.getLogger(__name__)

BACKEND_ROOT = Path(__file__).resolve().parent.parent.parent
CELL_AGENT_MAIN = BACKEND_ROOT / "cell-agent" / "main.py"
MIN_WDTT_BYTES = 500_000
MIN_CELL_AGENT_BYTES = 500


def _read_file_from_docker_host(host_path: str, inner_path: str = "/f") -> bytes | None:
    """Читает файл с хоста Улья через docker.sock (из API-контейнера)."""
    try:
        r = subprocess.run(
            [
                "docker", "run", "--rm",
                "-v", f"{host_path}:{inner_path}:ro",
                "alpine:3.19",
                "cat", inner_path,
            ],
            capture_output=True,
            timeout=60,
        )
        if r.returncode == 0 and len(r.stdout) >= MIN_CELL_AGENT_BYTES:
            return r.stdout
    except Exception as e:
        logger.debug("docker read %s: %s", host_path, e)
    return None


def _load_cell_agent_file(name: str) -> str:
    for p in (BACKEND_ROOT / "cell-agent" / name, Path(f"/app/cell-agent/{name}")):
        if p.is_file():
            return p.read_text(encoding="utf-8")
    raise RuntimeError(f"cell-agent/{name} не найден на Улье")


def _load_cell_agent_py() -> str:
    return _load_cell_agent_file("main.py")


def _cell_agent_build_module():
    import importlib.util

    path = BACKEND_ROOT / "cell-agent" / "build_id.py"
    if not path.is_file():
        path = Path("/app/cell-agent/build_id.py")
    spec = importlib.util.spec_from_file_location("cell_agent_build_id_mod", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("cell-agent/build_id.py не найден")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def cell_agent_build_id() -> str:
    """Тот же хеш, что agent_build_id() на соте (только залитые файлы)."""
    return str(_cell_agent_build_module().agent_build_id())


def _load_cell_agent_bundle() -> dict[str, str]:
    """Версия и копирование используют один список; всё читаем до SSH/рестарта."""
    return {name: _load_cell_agent_file(name) for name in _cell_agent_build_module().SHIPPED}


def _upload_cell_agent_bundle(sftp, bundle: dict[str, str]) -> None:
    for name, text in bundle.items():
        sftp.putfo(io.BytesIO(text.encode("utf-8")), f"/opt/silent-vpn/cell-agent/{name}")


def _validate_wdtt_blob(data: bytes, source: str) -> bytes:
    if len(data) < MIN_WDTT_BYTES:
        raise RuntimeError(f"wdtt-server из {source} слишком мал ({len(data)} байт)")
    return data


def _read_wdtt_from_docker_host(host_path: str, inner_path: str) -> bytes | None:
    """Читает бинарник с хоста Улья через docker.sock (API-контейнер)."""
    try:
        r = subprocess.run(
            [
                "docker", "run", "--rm",
                "-v", f"{host_path}:{inner_path}:ro",
                "alpine:3.19",
                "cat", inner_path,
            ],
            capture_output=True,
            timeout=90,
        )
        if r.returncode == 0 and len(r.stdout) >= MIN_WDTT_BYTES:
            return r.stdout
    except Exception as e:
        logger.debug("docker read %s: %s", host_path, e)
    return None


def _load_wdtt_binary() -> bytes:
    """Бинарник wdtt-server с Улья — GitHub release больше не используем (404)."""
    custom = (settings.HIVE_WDTT_BINARY_PATH or "").strip()
    if custom:
        p = Path(custom)
        if p.is_file():
            return _validate_wdtt_blob(p.read_bytes(), str(p))

    local_candidates = [
        Path("/app/wdtt/wdtt-server"),
        BACKEND_ROOT / "wdtt" / "wdtt-server",
        Path("/usr/local/bin/wdtt-server"),
    ]
    for p in local_candidates:
        if p.is_file():
            data = p.read_bytes()
            if len(data) >= MIN_WDTT_BYTES:
                logger.info("Hive wdtt: local %s (%s bytes)", p, len(data))
                return data

    docker_candidates = [
        ("/usr/local/bin/wdtt-server", "/wdtt-server"),
        ("/opt/silent-vpn/backend/wdtt/wdtt-server", "/wdtt-server"),
        ("/opt/silent-vpn/backend/wdtt", "/wdtt"),
    ]
    for host_path, inner in docker_candidates:
        data = _read_wdtt_from_docker_host(host_path, inner)
        if data:
            logger.info("Hive wdtt: docker host %s (%s bytes)", host_path, len(data))
            return _validate_wdtt_blob(data, host_path)

    # shell glob via docker for wdtt dir
    try:
        r = subprocess.run(
            [
                "docker", "run", "--rm",
                "-v", "/opt/silent-vpn/backend/wdtt:/wdtt:ro",
                "alpine:3.19",
                "sh", "-c", "cat /wdtt/wdtt-server 2>/dev/null || ls -la /wdtt/",
            ],
            capture_output=True,
            timeout=60,
        )
        if r.returncode == 0 and len(r.stdout) >= MIN_WDTT_BYTES:
            return _validate_wdtt_blob(r.stdout, "/opt/silent-vpn/backend/wdtt")
    except Exception as e:
        logger.debug("docker wdtt dir: %s", e)

    raise RuntimeError(
        "wdtt-server не найден на Улье. Проверьте /usr/local/bin/wdtt-server "
        "(systemctl status wdtt) или /opt/silent-vpn/backend/wdtt/wdtt-server"
    )


def _validate_host(host: str) -> str:
    host = host.strip()
    if not host:
        raise ValueError("Укажите IP или хост соты")
    try:
        addr = ipaddress.ip_address(host)
        if addr.is_private or addr.is_loopback or addr.is_link_local:
            raise ValueError("Приватный IP соты не поддерживается — нужен публичный адрес VPS")
    except ValueError as e:
        if "does not appear to be an IPv4 or IPv6 address" not in str(e):
            raise
    return host


def _ssh_connect(host: str, password: str, *, username: str | None = None, timeout: int | None = None):
    import paramiko

    user = (username or settings.HIVE_PROVISION_SSH_USER or "root").strip()
    t = timeout or settings.HIVE_PROVISION_SSH_TIMEOUT_SEC
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(
            host,
            port=22,
            username=user,
            password=password,
            timeout=t,
            banner_timeout=t,
            auth_timeout=t,
            allow_agent=False,
            look_for_keys=False,
        )
    except paramiko.AuthenticationException as e:
        raise ValueError("SSH: неверный логин или пароль root") from e
    except paramiko.SSHException as e:
        raise ValueError(f"SSH: {e}") from e
    except OSError as e:
        raise ValueError(
            f"SSH: не удалось подключиться к {host}:22 — проверьте IP, firewall и что sshd запущен"
        ) from e
    return client


def _run(client, cmd: str, timeout: int = 600) -> tuple[int, str, str]:
    _, stdout, stderr = client.exec_command(cmd, timeout=timeout, get_pty=True)
    out = stdout.read().decode("utf-8", errors="replace")
    err = stderr.read().decode("utf-8", errors="replace")
    code = stdout.channel.recv_exit_status()
    return code, out, err


def _ensure_remote_dir(client, remote_dir: str) -> None:
    _run(client, f"mkdir -p {shlex.quote(remote_dir)}", timeout=30)


def _read_wg_public_key(client, *, wait_sec: int = 40) -> str:
    deadline = time.monotonic() + wait_sec
    while time.monotonic() < deadline:
        for cmd in (
            "wg show all public-key 2>/dev/null | head -1",
            "wg show wdtt0 public-key 2>/dev/null",
            "cat /etc/wdtt/wg_public.key 2>/dev/null",
            "cat /etc/wdtt/server_public.key 2>/dev/null",
            "grep -rEl '[A-Za-z0-9+/]{40,}=' /etc/wdtt 2>/dev/null | head -1 | xargs cat 2>/dev/null",
        ):
            _, out, _ = _run(client, cmd, timeout=15)
            key = (out or "").strip().splitlines()[0].strip() if out.strip() else ""
            if len(key) >= 40 and " " not in key:
                return key
        time.sleep(2)
    _, wdtt_log, _ = _run(client, "journalctl -u wdtt -n 30 --no-pager 2>/dev/null", timeout=20)
    raise RuntimeError(
        "wdtt запущен, но WG public key не появился за "
        f"{wait_sec}с. Лог wdtt:\n{(wdtt_log or '')[-600:]}"
    )


def _confirm_cell_ssh_policy(host: str, password: str, output: str) -> None:
    lines = output.splitlines()
    if "SSH_FAIL2BAN=ready" not in lines:
        raise RuntimeError("Сота не подтвердила запуск защиты Fail2ban для SSH")
    for line in lines:
        if not line.startswith("SSH_POLICY_PENDING="):
            continue
        state = line.partition("=")[2]
        if not re.fullmatch(SSH_GUARD_STATE, state):
            raise RuntimeError("Настройка SSH вернула неверный путь таймера отката")
        # A fresh authentication from Hive must work before disarming rollback.
        check = _ssh_connect(host, password, timeout=12)
        try:
            action = f"test ! -e {state}/rolled_back && touch {state}/accepted"
            command = f"flock {state}/lock sh -c {shlex.quote(action)}"
            code, _, _ = _run(check, command, timeout=15)
            if code:
                raise RuntimeError("Сота не подтвердила новый вход SSH, таймер выполнит откат")
        finally:
            check.close()
        return
    if "SSH_POLICY=ready" not in lines:
        raise RuntimeError("Сота не подтвердила применение политики SSH")


def _cell_access_script(hive_ip: str) -> str:
    config = BACKEND_ROOT / "app" / ".hive-cell-access.json"
    try:
        policy = json.loads(config.read_text(encoding="utf-8"))
    except FileNotFoundError:
        policy = {}
    return ssh_guard_script(
        (hive_ip, *policy.get("management_ips", [])),
        restrict_password=True,
        operator_public_key=policy.get("operator_public_key", ""),
        operator_ips=tuple(policy.get("operator_ips", [])),
    )


def _lock_cell_provision(cell_ip: str):
    lock = (Path(tempfile.gettempdir()) / f"silent-cell-provision-{cell_ip}.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        lock.close()
        raise RuntimeError("На этом IP уже выполняется автоподключение соты") from exc
    return lock


def provision_cell_via_ssh(
    host: str,
    ssh_password: str,
    *,
    cell_agent_secret: str,
    hive_public_ip: str,
    hive_api_base: str,
    wdtt_master_password: str,
    cell_id: str,
    link_capacity_mbps: float | None = None,
) -> dict[str, Any]:
    host = _validate_host(host)
    cell_ip = resolve_cell_ipv4(host)
    if not ssh_password or len(ssh_password) < 4:
        raise ValueError("Укажите SSH-пароль root на соте")
    if not wdtt_master_password:
        raise ValueError("WDTT_MASTER_PASSWORD не задан на Улье — задайте в .env")
    if not hive_public_ip:
        raise ValueError("VPN_SERVER_IP не задан на Улье")

    agent_port = settings.HIVE_CELL_AGENT_PORT
    hive_ip = hive_public_ip.strip()
    hive_api = hive_api_base.rstrip("/")
    link_mbps = int(link_capacity_mbps or settings.HIVE_CELL_DEFAULT_LINK_CAPACITY_MBPS)

    wdtt_binary = _load_wdtt_binary()
    logger.info("Hive provision: wdtt binary %s bytes → cell %s", len(wdtt_binary), host)
    agent_bundle = _load_cell_agent_bundle()
    internal_secret = (settings.INTERNAL_API_SECRET or "").strip()
    passwords_json = json.dumps({"master": wdtt_master_password, "users": []})
    hive_meta = json.dumps({"hive_api_url": hive_api, "hive_cell_id": cell_id})
    # Гигиена идёт до правил nat: ufw при включении перезаливает свои цепочки.
    hardening = baseline_setup_block(agent_port=agent_port)
    work = f"/tmp/silent-cell-provision-{secrets.token_hex(12)}"
    guard = (
        "#!/bin/bash\n"
        "if systemctl is-active --quiet wdtt || systemctl is-active --quiet silent-cell-agent; then\n"
        '  echo "На VPS уже работает VPN или cell-agent. Используйте обновление агента." >&2\n'
        "  exit 1\nfi\n"
        + _cell_access_script(hive_ip)
    )

    remote_script = f"""#!/bin/bash
exec 8>/run/lock/silent-cell-provision.lock
flock -n 8 || exit 1
if systemctl is-active --quiet wdtt || systemctl is-active --quiet silent-cell-agent; then
  echo "На VPS уже работает VPN или cell-agent. Используйте обновление агента." >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
echo "[hive] apt..."
apt-get update -qq || true
apt-get install -y -qq -o Dpkg::Options::="--force-confdef" -o Dpkg::Options::="--force-confold" \\
    curl ca-certificates wireguard wireguard-tools python3 python3-venv ufw iptables 2>&1 || \\
    apt-get install -y -qq curl ca-certificates wireguard-tools python3 python3-venv ufw iptables 2>&1 || true

echo "[hive] wdtt binary (from Улей)..."
if [ ! -f {work}/hive_wdtt_server_bin ] || [ $(stat -c%s {work}/hive_wdtt_server_bin 2>/dev/null || echo 0) -lt {MIN_WDTT_BYTES} ]; then
  echo "FAIL: бинарник wdtt не передан с Улья"
  exit 1
fi
install -m 755 {work}/hive_wdtt_server_bin /usr/local/bin/wdtt-server
mkdir -p /etc/wdtt /opt/silent-vpn/cell-agent
install -m 600 {work}/hive_wdtt_passwords.json /etc/wdtt/passwords.json
install -m 600 {work}/hive_meta.json /etc/wdtt/hive.json
WDTT_PASS=$(python3 -c "import json; print(json.load(open('/etc/wdtt/passwords.json'))['master'])")

cat > /etc/systemd/system/wdtt.service << SVCEOF
[Unit]
Description=WDTT VPN Server (Hive Cell)
After=network.target

[Service]
Type=simple
ExecStartPre=-/bin/sh -c "ip link show wdtt0 >/dev/null 2>&1 && ip link del wdtt0 2>/dev/null || true"
ExecStart=/usr/local/bin/wdtt-server -listen 0.0.0.0:56000 -wg-port 56001 -config-dir /etc/wdtt -password $WDTT_PASS
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
SVCEOF

{hardening}
echo "[hive] net..."
sysctl -w net.ipv4.ip_forward=1 || true
ETH=$(ip route get 8.8.8.8 2>/dev/null | awk '{{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1); exit}}')
if [ -n "$ETH" ]; then
  iptables -t nat -C POSTROUTING -s 10.66.0.0/16 -o "$ETH" -j MASQUERADE 2>/dev/null || \\
      iptables -t nat -A POSTROUTING -s 10.66.0.0/16 -o "$ETH" -j MASQUERADE
  iptables -t nat -C PREROUTING -d 10.66.66.1 -p tcp --dport 8000 -j DNAT --to-destination {hive_ip}:80 2>/dev/null || \\
      iptables -t nat -A PREROUTING -d 10.66.66.1 -p tcp --dport 8000 -j DNAT --to-destination {hive_ip}:80
  iptables -t nat -C POSTROUTING -d {hive_ip} -p tcp --dport 80 -j MASQUERADE 2>/dev/null || \\
      iptables -t nat -A POSTROUTING -d {hive_ip} -p tcp --dport 80 -j MASQUERADE
fi
ip addr add 10.66.66.1/32 dev lo 2>/dev/null || true
if command -v socat >/dev/null || apt-get install -y -qq socat; then
  cat > /etc/systemd/system/silent-tunnel-api-proxy.service << 'TPEOF'
[Unit]
Description=Forward tunnel API 10.66.66.1:8000 to Hive
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
# После ребута адрес с lo пропадает → socat не биндится и крутит RestartSec=2.
ExecStartPre=/bin/bash -c 'ip -4 addr show dev lo | grep -q "10.66.66.1/32" || ip addr add 10.66.66.1/32 dev lo'
ExecStart=/usr/bin/socat TCP-LISTEN:8000,bind=10.66.66.1,reuseaddr,fork TCP:HIVE_IP_PLACEHOLDER:80
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
TPEOF
  sed -i "s/HIVE_IP_PLACEHOLDER/{hive_ip}/g" /etc/systemd/system/silent-tunnel-api-proxy.service
  systemctl daemon-reload
  systemctl enable --now silent-tunnel-api-proxy || true
fi

systemctl daemon-reload
systemctl enable --now wdtt || exit 1

echo "[hive] wait wg key..."
WG_PUB=""
for i in $(seq 1 25); do
  WG_PUB=$(wg show all public-key 2>/dev/null | head -1)
  if [ -n "$WG_PUB" ]; then break; fi
  sleep 2
done
if [ -z "$WG_PUB" ]; then
  echo "FAIL: wg public key timeout"
  journalctl -u wdtt -n 20 --no-pager 2>/dev/null || true
  exit 1
fi
echo "$WG_PUB" > /etc/wdtt/wg_public.key
chmod 600 /etc/wdtt/wg_public.key

echo "[hive] cell-agent..."
python3 -m venv /opt/silent-vpn/cell-agent/venv
/opt/silent-vpn/cell-agent/venv/bin/pip install -q fastapi 'uvicorn[standard]' psutil httpx 'cryptography>=41' 'bcrypt>=4'

AGENT_SECRET=$(cat {work}/hive_agent_secret.txt)
cat > /etc/systemd/system/silent-cell-agent.service << AGEOF
[Unit]
Description=Silent VPN Cell Agent
After=network.target wdtt.service

[Service]
Type=simple
WorkingDirectory=/opt/silent-vpn/cell-agent
Environment=CELL_AGENT_SECRET=$AGENT_SECRET
Environment=CELL_PUBLIC_IP={host}
Environment=WG_SERVER_PUBLIC_KEY=$WG_PUB
Environment=HIVE_API_URL={hive_api}
Environment=HIVE_QUEEN_IP={hive_ip}
Environment=INTERNAL_API_SECRET={internal_secret}
Environment=WG_INTERFACE=wdtt0
Environment=STANDBY_API_PORT=8000
Environment=CELL_LINK_CAPACITY_MBPS={link_mbps}
Environment=TUNNEL_API_URL=http://10.66.66.1:8000
ExecStart=/opt/silent-vpn/cell-agent/venv/bin/python -m agent_http --host 0.0.0.0 --port {agent_port}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
AGEOF

systemctl daemon-reload
systemctl enable --now silent-cell-agent || exit 1
for attempt in $(seq 1 10); do
  if curl -sf --max-time 2 http://127.0.0.1:{agent_port}/health; then break; fi
  sleep 1
done
curl -sf --max-time 2 -o /dev/null http://127.0.0.1:{agent_port}/health || exit 1
systemctl is-active --quiet wdtt || exit 1
echo "WG_PUB=$WG_PUB"
"""

    lock = _lock_cell_provision(cell_ip)
    client = None
    created_workdir = False
    added_tunnel_ip = False
    try:
        client = _ssh_connect(cell_ip, ssh_password)
        sftp = client.open_sftp()
        try:
            sftp.mkdir(work, mode=0o700)
            created_workdir = True
            sftp.putfo(io.BytesIO(guard.encode()), f"{work}/hive_ssh_guard.sh")
            code, out, err = _run(client, f"bash {work}/hive_ssh_guard.sh 2>&1", timeout=240)
            if code:
                raise RuntimeError(f"Защита SSH на соте не настроена:\n{(out + err)[-900:]}")
            _confirm_cell_ssh_policy(cell_ip, ssh_password, out)
            added_tunnel_ip = allow_cell_tunnel(cell_id, cell_ip)
            probe = shlex.quote(f"http://{hive_ip}:80/api/health")
            code, _, _ = _run(
                client, f"curl -fsS --max-time 4 --retry 2 -o /dev/null {probe}", timeout=15,
            )
            if code:
                raise RuntimeError("Новая сота не получила доступ к туннельному API Улья")
            _ensure_remote_dir(client, "/opt/silent-vpn/cell-agent")
            _upload_cell_agent_bundle(sftp, agent_bundle)
            sftp.putfo(io.BytesIO(wdtt_binary), f"{work}/hive_wdtt_server_bin")
            sftp.putfo(io.BytesIO(passwords_json.encode()), f"{work}/hive_wdtt_passwords.json")
            sftp.putfo(io.BytesIO(hive_meta.encode()), f"{work}/hive_meta.json")
            sftp.putfo(io.BytesIO(cell_agent_secret.encode()), f"{work}/hive_agent_secret.txt")
            sftp.putfo(io.BytesIO(remote_script.encode()), f"{work}/hive_provision.sh")
        finally:
            sftp.close()

        code, out, err = _run(client, f"bash {work}/hive_provision.sh 2>&1", timeout=600)
        log_tail = (out + err)[-4000:]
        logger.info("Hive provision %s: exit=%s\n%s", host, code, log_tail)
        if code != 0:
            raise RuntimeError(f"Настройка соты не завершилась:\n{log_tail[-1200:]}")

        wg_key = ""
        for line in out.splitlines():
            if line.startswith("WG_PUB="):
                wg_key = line.split("=", 1)[1].strip()
                break
        if len(wg_key) < 40:
            wg_key = _read_wg_public_key(client, wait_sec=10)

        return {
            "public_ip": host,
            "wg_public_key": wg_key,
            "wdtt_port": settings.VPN_SERVER_PORT,
            "wg_port": settings.WG_PORT,
            "tunnel_api_url": "http://10.66.66.1:8000",
            "api_url": f"http://{host}:{agent_port}",
            "provision_log_tail": log_tail[-1200:],
        }
    except Exception:
        if added_tunnel_ip:
            try:
                remove_cell_tunnel(cell_id)
            except Exception:
                logger.exception("Не удалось убрать разрешение туннельного API для %s", cell_ip)
        raise
    finally:
        if created_workdir:
            try:
                files = " ".join(
                    f"{work}/{name}" for name in (
                        "hive_ssh_guard.sh", "hive_provision.sh", "hive_wdtt_server_bin",
                        "hive_wdtt_passwords.json", "hive_meta.json", "hive_agent_secret.txt",
                    )
                )
                _run(client, f"rm -f -- {files}; rmdir -- {work}", timeout=15)
            except Exception:
                logger.warning("Не удалось удалить временный каталог провижининга соты %s", host)
        try:
            if client is not None:
                client.close()
        finally:
            lock.close()


def upgrade_cell_agent_via_ssh(
    host: str,
    ssh_password: str,
    *,
    link_capacity_mbps: float | None = None,
) -> None:
    """Обновить cell-agent на соте (мониторинг CPU/RAM/канал) без полной переустановки."""
    host = _validate_host(host)
    link_mbps = int(link_capacity_mbps or settings.HIVE_CELL_DEFAULT_LINK_CAPACITY_MBPS)
    agent_bundle = _load_cell_agent_bundle()
    agent_port = settings.HIVE_CELL_AGENT_PORT

    client = _ssh_connect(host, ssh_password)
    try:
        _ensure_remote_dir(client, "/opt/silent-vpn/cell-agent")
        sftp = client.open_sftp()
        _upload_cell_agent_bundle(sftp, agent_bundle)
        sftp.close()
        code, out, err = _run(
            client,
            f"LINK={link_mbps}; "
            f"if grep -q CELL_LINK_CAPACITY_MBPS /etc/systemd/system/silent-cell-agent.service 2>/dev/null; then "
            f"sed -i \"s/Environment=CELL_LINK_CAPACITY_MBPS=.*/Environment=CELL_LINK_CAPACITY_MBPS=$LINK/\" "
            f"/etc/systemd/system/silent-cell-agent.service; "
            f"else sed -i \"/Environment=HIVE_API_URL/a Environment=CELL_LINK_CAPACITY_MBPS=$LINK\" "
            f"/etc/systemd/system/silent-cell-agent.service; fi; "
            f"sed -i 's@^ExecStart=.*@ExecStart=/opt/silent-vpn/cell-agent/venv/bin/python -m agent_http --host 0.0.0.0 --port {agent_port}@' "
            f"/etc/systemd/system/silent-cell-agent.service; "
            f"systemctl daemon-reload; "
            f"/opt/silent-vpn/cell-agent/venv/bin/pip install -q psutil httpx 'cryptography>=41' 'bcrypt>=4' 2>/dev/null; "
            f"systemctl restart silent-cell-agent; sleep 2; "
            f"curl -sf http://127.0.0.1:{agent_port}/health",
            timeout=90,
        )
        if code != 0:
            raise RuntimeError(f"Не удалось перезапустить cell-agent:\n{(err or out)[-800:]}")
    finally:
        client.close()


def generate_cell_agent_secret() -> str:
    return secrets.token_urlsafe(32)
