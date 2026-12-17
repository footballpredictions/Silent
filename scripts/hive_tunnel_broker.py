"""Serve one bounded Hive host request on a systemd-accepted Unix socket."""
from __future__ import annotations

import ipaddress
import json
import re
import subprocess
import sys
import time
from pathlib import Path


HELPER = "/usr/local/lib/silent-vpn/hive-tunnel-apply.py"
WDTT_DEVICES = Path("/etc/wdtt/passwords.json")


def session_presence() -> dict:
    now = time.time()
    rows = subprocess.run(
        ["/usr/bin/wg", "show", "wdtt0", "latest-handshakes"],
        capture_output=True, text=True, timeout=3, check=True,
    ).stdout.splitlines()
    pubs = {parts[0] for line in rows if len(parts := line.split()) == 2
            and parts[1].isdigit() and 0 < int(parts[1]) and 0 <= now - int(parts[1]) < 180}
    try:
        data = json.loads(WDTT_DEVICES.read_text())
        devices = data.get("devices", {}) if isinstance(data, dict) else {}
    except (OSError, ValueError):
        devices = {}
    if not isinstance(devices, dict):
        devices = {}
    refs = [str(ref) for ref, row in devices.items() if isinstance(row, dict)
            and row.get("pub_key") in pubs and not str(ref).startswith("boot:")]
    return {"pubs": sorted(pubs), "refs": refs}


def handle(request: bytes) -> bytes:
    if request == b"presence\n":
        try:
            data = session_presence()
        except (OSError, subprocess.SubprocessError):
            return b"ERROR\n"
        return b"OK " + json.dumps(data, separators=(",", ":")).encode("ascii") + b"\n"
    match = re.fullmatch(rb"(add|remove) ([0-9a-f]{32}) ([0-9.]{7,15}|-)\n", request)
    if match is None:
        return b"ERROR\n"
    action, cell_id, address = (value.decode("ascii") for value in match.groups())
    if action == "add":
        try:
            ip = ipaddress.IPv4Address(address)
        except ValueError:
            return b"ERROR\n"
        if not ip.is_global or ip.is_multicast:
            return b"ERROR\n"
    elif address != "-":
        return b"ERROR\n"

    result = subprocess.run(
        [sys.executable, "-I", HELPER, action, cell_id, address],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, check=False,
    )
    if result.returncode:
        return b"ERROR\n"
    value = result.stdout.strip()
    return b"OK " + value + b"\n" if value else b"OK\n"


if __name__ == "__main__":
    sys.stdout.buffer.write(handle(sys.stdin.buffer.readline(64)))
