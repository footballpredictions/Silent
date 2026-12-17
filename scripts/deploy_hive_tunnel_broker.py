"""Install the Hive ACL broker before publishing the API code that requires it."""
from __future__ import annotations

import hashlib
import io
import re
import runpy
import shlex
import uuid
from pathlib import Path

from _deploy_common import BACKEND_ROOT, CONTAINER, REMOTE
from hive_tunnel_broker import HELPER


ACL_SOURCE = "app/services/hive_tunnel_acl.py"
PRESENCE_SOURCE = "app/services/session_presence.py"
LIB = "/usr/local/lib/silent-vpn"
BROKER = LIB + "/hive-tunnel-broker.py"
SOCKET = "silent-hive-tunnel-acl.socket"
SERVICE = "silent-hive-tunnel-acl@.service"


def _checked(client, command: str, *, timeout: int = 20) -> None:
    _, stdout, stderr = client.exec_command(command, timeout=timeout)
    output = stdout.read().decode(errors="replace")
    error = stderr.read().decode(errors="replace")
    if stdout.channel.recv_exit_status():
        raise RuntimeError("Hive tunnel broker: " + (error or output)[-800:])


def install(client) -> dict:
    if not re.fullmatch(r"(?:/[a-zA-Z0-9_-]+)+", REMOTE):
        raise ValueError("Invalid backend path for the Hive tunnel broker")
    directory = REMOTE + "/app/.hive-host"
    _checked(client, f"test $(id -u) -eq 0 && install -d -o root -g root -m 755 {LIB} {directory}")
    files = {
        HELPER: runpy.run_path(str(BACKEND_ROOT / ACL_SOURCE))["_HOST_APPLY"],
        BROKER: Path(__file__).with_name("hive_tunnel_broker.py").read_text(encoding="utf-8"),
        "/etc/systemd/system/" + SOCKET: (
            "[Unit]\nDescription=Hive Nginx cell access socket\n\n[Socket]\n"
            f"ListenStream={directory}/tunnel-acl.sock\n"
            "Accept=yes\nMaxConnections=4\nSocketUser=root\nSocketGroup=root\nSocketMode=0600\n"
            "RemoveOnStop=yes\n\n[Install]\nWantedBy=sockets.target\n"
        ),
        "/etc/systemd/system/" + SERVICE: (
            "[Unit]\nDescription=Hive Nginx cell access request\nAfter=docker.service\n\n[Service]\n"
            f"ExecStart=/usr/bin/python3 -I {BROKER}\n"
            "Environment=DOCKER_HOST=unix:///var/run/docker.sock\n"
            "StandardInput=socket\nStandardOutput=socket\nStandardError=journal\n"
            "RuntimeMaxSec=110\nNoNewPrivileges=yes\nPrivateTmp=yes\nProtectHome=yes\n"
            f"ProtectSystem=strict\nReadWritePaths={REMOTE}/ssl /run/lock\n"
            "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK\n"
            "IPAddressDeny=any\nIPAddressAllow=localhost\n"
        ),
    }
    expected = {}
    with client.open_sftp() as sftp:
        for path, content in files.items():
            data = content.encode("utf-8")
            temporary = path + ".install-" + uuid.uuid4().hex
            sftp.putfo(io.BytesIO(data), temporary)
            sftp.chmod(temporary, 0o644)
            sftp.posix_rename(temporary, path)
            expected[path] = hashlib.sha256(data).hexdigest()
    check = (
        "import hashlib, pathlib; "
        f"files = {expected!r}; "
        "assert all(pathlib.Path(p).stat().st_uid == 0 and "
        "pathlib.Path(p).stat().st_mode & 0o777 == 0o644 and "
        "hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest() == h for p, h in files.items())"
    )
    _checked(client, "python3 -I -c " + shlex.quote(check))
    _checked(client, f"systemd-analyze verify {SOCKET} {SERVICE} && "
                     f"systemctl daemon-reload && systemctl enable --now {SOCKET}")
    probe = f"""
import socket
import json
for request, expected in (
    (b'enable - -\\n', b'ERROR\\n'),
    (b'remove {uuid.uuid4().hex} -\\n', b'OK\\n'),
    (b'presence\\n', None),
):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(20)
        connection.connect('/app/app/.hive-host/tunnel-acl.sock')
        connection.sendall(request)
        with connection.makefile('rb') as reply:
            response = reply.readline(4 * 1024 * 1024)
        if expected is not None:
            assert response == expected, 'Unexpected ACL broker response'
            continue
        assert response.startswith(b'OK '), 'Presence is unavailable'
        snapshot = json.loads(response[3:])
        assert set(snapshot) == {{'pubs', 'refs'}} and all(isinstance(x, list) for x in snapshot.values())
"""
    _checked(client, f"docker exec {shlex.quote(CONTAINER)} python -I -c {shlex.quote(probe)}", timeout=45)
    print("PASS Hive host broker: restricted request, ACL no-op and presence verified from the API container")
    return {"hive_tunnel_broker_files": expected}
