"""Publish individual cell IPs in the existing Nginx tunnel access list."""
from __future__ import annotations

import ipaddress
import socket
import uuid
from pathlib import Path


INCLUDE = "/etc/ssl/silent/hive-cell-*.allow"
BROKER = Path(__file__).resolve().parents[1] / ".hive-host" / "tunnel-acl.sock"

_HOST_APPLY = r"""
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

action, cell_id, host = sys.argv[1:]

def docker(*args):
    return subprocess.check_output(["docker", *args], stderr=subprocess.STDOUT, text=True, timeout=8)

nginx = "backend-nginx-1"
inside = "/etc/ssl/silent"
mounts = json.loads(docker("inspect", "-f", "{{json .Mounts}}", nginx))
root = Path(next(entry["Source"] for entry in mounts
                 if entry["Destination"] == inside and entry["RW"] is False))
if root.is_symlink() or not root.is_dir():
    raise SystemExit("Invalid Nginx include directory")
include = "include /etc/ssl/silent/hive-cell-*.allow;"

def atomic_write(data):
    with tempfile.NamedTemporaryFile(dir=root, prefix=".hive-cell-", delete=False) as handle:
        temp = Path(handle.name)
        try:
            handle.write(data)
            handle.flush()
            os.fchmod(handle.fileno(), 0o644)
            os.fsync(handle.fileno())
            os.replace(temp, file)
        finally:
            temp.unlink(missing_ok=True)

def workers():
    rows = docker("top", nginx, "-eo", "pid,args").splitlines()[1:]
    return {row.split()[0] for row in rows if re.search(r"nginx: worker process\s*$", row)}

def reload():
    docker("exec", nginx, "nginx", "-t")
    previous = workers()
    if not previous:
        raise RuntimeError("Nginx workers could not be verified")
    docker("exec", nginx, "nginx", "-s", "reload")
    for _ in range(24):
        if workers() - previous:
            with urllib.request.urlopen("http://127.0.0.1/api/health", timeout=1.5) as response:
                if response.status == 200:
                    return
        time.sleep(0.25)
    raise RuntimeError("Nginx reload was not verified")

def enable_include(server):
    if include in server[1]:
        if server[1].index(include) > server[1].index("deny all;"):
            raise RuntimeError("Cell access include must precede deny all")
        return
    config = Path(next(entry["Source"] for entry in mounts
                       if entry["Destination"] == "/etc/nginx/nginx.conf" and entry["RW"] is False))
    with config.open("r+b") as actual:
        original = actual.read()
        pinned = os.fstat(actual.fileno())
        mounted = docker("exec", nginx, "stat", "-c", "%d:%i", "/etc/nginx/nginx.conf").strip()
        checksum = docker("exec", nginx, "sha256sum", "/etc/nginx/nginx.conf").split()[0]
        if mounted != f"{pinned.st_dev}:{pinned.st_ino}" or checksum != hashlib.sha256(original).hexdigest():
            raise RuntimeError("Nginx is using a different config file")
        main = original.decode()
        match = re.search(r"server\s*\{\s*listen\s+80\s+default_server;(.*?)\blocation\b", main, re.S)
        if not match or match[1].count("deny all;") != 1:
            raise RuntimeError("Unable to locate the tunnel deny rule")
        i = match.start(1) + match[1].index("deny all;")
        newline = "\r\n" if "\r\n" in main else "\n"
        changed = (main[:i] + include + newline + "        " + main[i:]).encode()
        with tempfile.NamedTemporaryFile(dir=root, prefix=".hive-candidate-", delete=False) as handle:
            candidate = Path(handle.name)
            try:
                handle.write(changed)
                handle.flush()
                docker("exec", nginx, "nginx", "-t", "-c", inside + "/" + candidate.name)
            finally:
                candidate.unlink(missing_ok=True)
        save = config.with_name(config.name + ".before-hive-tunnel-acl")
        with save.open("xb") as backup:
            backup.write(original)
        def write(data):
            # The container has a read-only bind mount of this file's inode.
            actual.seek(0)
            actual.write(data)
            actual.truncate()
            actual.flush()
            os.fsync(actual.fileno())
        try:
            write(changed)
            reload()
        except Exception:
            write(original)
            reload()
            save.unlink(missing_ok=True)
            raise

with open("/run/lock/silent-hive-tunnel-acl.lock", "a") as lock:
    for _ in range(20):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            time.sleep(.25)
    else:
        raise SystemExit("Another Nginx access update is running")
    conf = docker("exec", nginx, "nginx", "-T")
    server = re.search(r"server\s*\{\s*listen\s+80\s+default_server;(.*?)\blocation\b", conf, re.S)
    if not server or "deny all;" not in server[1]:
        raise SystemExit("Nginx tunnel access list not found")
    if action == "enable":
        enable_include(server)
        print("enabled")
        raise SystemExit(0)
    if action not in ("add", "remove"):
        raise SystemExit("Unknown cell access operation")
    file = root / ("hive-cell-" + uuid.UUID(cell_id).hex + ".allow")
    if file.is_symlink():
        raise SystemExit("Unexpected cell access file")
    original = file.read_bytes() if file.exists() else None
    if action == "remove" and original is None:
        raise SystemExit(0)
    if include not in server[1] or server[1].index(include) > server[1].index("deny all;"):
        raise SystemExit("The cell access include is not active in the tunnel server")
    if action == "remove":
        match = re.fullmatch(rb"allow ([0-9.]+);\n", original)
        if not match:
            raise SystemExit("Unexpected cell access file contents")
        host = match[1].decode("ascii")
    address = ipaddress.IPv4Address(host)
    if not address.is_global or address.is_multicast:
        raise SystemExit("Expected a public unicast IPv4 address")
    content = ("allow " + str(address) + ";\n").encode()
    if original not in (None, content):
        raise SystemExit("Unexpected cell access file contents")
    static = f"allow {address};" in server[1]
    if action == "add" and not static and original is None:
        atomic_write(content)
        try:
            reload()
        except Exception:
            file.unlink(missing_ok=True)
            reload()
            raise
        print("added")
    elif action == "remove" and original is not None:
        file.unlink()
        try:
            reload()
        except Exception:
            atomic_write(original)
            reload()
            raise
        print(str(address))
    else:
        print("unchanged")
"""


def resolve_cell_ipv4(host: str) -> str:
    address = ipaddress.IPv4Address(socket.gethostbyname(host))
    if not address.is_global or address.is_multicast:
        raise ValueError("Для туннеля нужен публичный IPv4-адрес соты")
    return str(address)


def _update(action: str, cell_id: str, address: str = "-") -> str:
    request = f"{action} {uuid.UUID(cell_id).hex} {address}\n".encode("ascii")
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(85)
            connection.connect(str(BROKER))
            connection.sendall(request)
            with connection.makefile("rb") as reply:
                response = reply.readline(64)
    except OSError as exc:
        raise RuntimeError("Туннельный API соты: недоступен сервис списка адресов Nginx") from exc
    if response == b"OK\n":
        return ""
    if response.startswith(b"OK ") and response.endswith(b"\n"):
        return response[3:-1].decode("ascii")
    raise RuntimeError("Туннельный API соты: не удалось обновить список адресов Nginx")


def allow_cell_tunnel(cell_id: str, host: str) -> bool:
    return _update("add", cell_id, str(ipaddress.IPv4Address(host))) == "added"


def remove_cell_tunnel(cell_id: str) -> str | None:
    removed = _update("remove", cell_id)
    return str(ipaddress.IPv4Address(removed)) if removed else None
