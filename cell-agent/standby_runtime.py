"""Standby на соте: WG peers из manifest, API :8000 при падении Улья."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, TypeVar

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

try:
    from standby_online import hive_cell_id_from_manifest, should_proxy_internal_online
except ImportError:  # автоапгрейд мог прислать только standby_runtime.py
    def should_proxy_internal_online(*, queen_healthy: bool) -> bool:
        return bool(queen_healthy)

    def hive_cell_id_from_manifest(manifest: dict | None) -> str:
        if not isinstance(manifest, dict):
            return ""
        return str(manifest.get("cell_id") or "").strip()

logger = logging.getLogger(__name__)

HIVE_MANIFEST_PATH = Path("/etc/wdtt/hive_manifest.json")
HIVE_THEME_PATH = Path("/etc/wdtt/hive_theme.json")
HIVE_META_PATH = Path("/etc/wdtt/hive.json")
STANDBY_STATE_PATH = Path("/etc/wdtt/standby_mode.json")
WG_INTERFACE = (os.environ.get("WG_INTERFACE") or "wdtt0").strip()
INTERNAL_API_SECRET = (os.environ.get("INTERNAL_API_SECRET") or "").strip()
HIVE_API_URL = (os.environ.get("HIVE_API_URL") or "").strip().rstrip("/")
HIVE_QUEEN_IP = (os.environ.get("HIVE_QUEEN_IP") or "").strip()
STANDBY_API_PORT = int(os.environ.get("STANDBY_API_PORT") or "8000")
TUNNEL_GATEWAY = "10.66.66.1"

_standby_server_thread: threading.Thread | None = None
_last_peer_sync_version: int = -1
_queen_healthy: bool = True
_queen_fail_streak: int = 0
# 3 × 15с ≈ 45с. Один таймаут / рестарт api на Улье не должен переключать DNAT.
QUEEN_FAIL_BEFORE_STANDBY = 3
STALE_EXTRA_HS_SEC = 6 * 3600.0
NEVER_HS_GC_GRACE_SEC = 90.0
GC_EVERY_SEC = 90.0
GC_LIMIT = 40
_pending_never_hs: dict[str, float] = {}
_last_gc_at = 0.0
_wg_counts: dict[str, int] = {"total": 0, "never_hs": 0, "live_3m": 0, "last_removed": 0}
_wg_live_pub_list: list[str] = []
_manifest_cache: dict | None = None
_manifest_stamp = None
_manifest_lock = threading.RLock()
_control_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="cell-control")
_ControlResult = TypeVar("_ControlResult")


async def run_cell_control(operation: Callable[..., _ControlResult], *args: Any) -> _ControlResult:
    """Keep peer, manifest and DNAT mutations serialized without blocking HTTP."""
    return await asyncio.get_running_loop().run_in_executor(_control_executor, operation, *args)


class InternalOnlineRequest(BaseModel):
    device_id: str
    online: bool = True


class InternalOnlineResponse(BaseModel):
    ok: bool
    subscription_active: bool = True
    vpn_allowed: bool = True


def _load_manifest() -> dict | None:
    global _manifest_cache, _manifest_stamp
    try:
        with _manifest_lock:
            stat = HIVE_MANIFEST_PATH.stat()
            stamp = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
            if stamp != _manifest_stamp:
                data = json.loads(HIVE_MANIFEST_PATH.read_text(encoding="utf-8"))
                if not isinstance(data,dict):
                    return None
                _manifest_cache, _manifest_stamp = data, stamp
            return _manifest_cache
    except Exception:
        return None


from standby_api import OfflineSnapshot

_offline_api = OfflineSnapshot(_load_manifest)


def _device_from_manifest(manifest: dict, device_id: str) -> dict | None:
    for d in manifest.get("devices") or []:
        if isinstance(d, dict) and str(d.get("id")) == device_id:
            return d
    return None


def _wg_iface() -> str | None:
    for name in (WG_INTERFACE, "wdtt0", "wg0"):
        if not name:
            continue
        try:
            r = subprocess.run(
                ["ip", "link", "show", name],
                capture_output=True,
                timeout=5,
            )
            if r.returncode == 0:
                return name
        except Exception:
            continue
    return None


def _addr_ip(wg_address: str | None) -> str:
    raw = (wg_address or "").strip()
    if not raw:
        return ""
    return raw.split("/", 1)[0].strip()


def peer_host_allowed(wg_address: str | None) -> str:
    """Клиентский peer — всегда host/32.

    Если в манифесте пришло 10.66.0.6/16, `wg set allowed-ips` забирает
    всю подсеть у остальных peer'ов (уникальность AllowedIPs) — туннель
    живёт пару секунд и глохнет.
    """
    ip = _addr_ip(wg_address)
    return f"{ip}/32" if ip else ""


LIVE_EXTRA_HS_SEC = 180.0
WDTT_PASSWORDS_PATH = Path("/etc/wdtt/passwords.json")


def parse_allowed_ips_map(text: str) -> dict[str, str]:
    """`wg show wdtt0 allowed-ips` → pub → CIDR-строка (`(none)` если пусто)."""
    out: dict[str, str] = {}
    for line in (text or "").splitlines():
        parts = line.split()
        if not parts or not _valid_pub(parts[0]):
            continue
        out[parts[0].strip()] = parts[1] if len(parts) > 1 else "(none)"
    return out


def holder_of_ip(allowed_map: dict[str, str], ip: str) -> str | None:
    want = _addr_ip(ip)
    if not want:
        return None
    for pub, rest in allowed_map.items():
        if not rest or rest == "(none)":
            continue
        for cidr in rest.split(","):
            if _addr_ip(cidr) == want:
                return pub
    return None


def live_handshake(age: float | None, live_sec: float = LIVE_EXTRA_HS_SEC) -> bool:
    return age is not None and age < live_sec


def should_skip_manifest_ip_steal(
    target_pub: str,
    ip: str,
    allowed_map: dict[str, str],
    hs_ages: dict[str, float | None],
    *,
    live_sec: float = LIVE_EXTRA_HS_SEC,
) -> bool:
    """Манифест не должен отбирать IP у живого GETCONF extra (другой pubkey).

    Hive `devices.wg_address` и cell `passwords.json` выделяют IP независимо.
    `wg set allowed-ips` уникален: Android API-ключ с тем же /32 обнуляет extra ПК.
    """
    holder = holder_of_ip(allowed_map, ip)
    pub = (target_pub or "").strip()
    if not holder or holder == pub:
        return False
    return live_handshake(hs_ages.get(holder), live_sec)


def extra_heal_assignments(
    pwd_pub_ip: dict[str, str],
    allowed_map: dict[str, str],
    hs_ages: dict[str, float | None],
    *,
    live_sec: float = LIVE_EXTRA_HS_SEC,
) -> list[tuple[str, str]]:
    """Живой GETCONF extra с AllowedIPs=(none) — вернуть IP, если его не держит другой live peer."""
    out: list[tuple[str, str]] = []
    for pub, ip in pwd_pub_ip.items():
        host = _addr_ip(ip)
        if not _valid_pub(pub) or not host:
            continue
        if not live_handshake(hs_ages.get(pub), live_sec):
            continue
        current = allowed_map.get(pub, "(none)")
        owned = {
            _addr_ip(c)
            for c in str(current or "").split(",")
            if c and c != "(none)"
        }
        if host in owned:
            continue
        holder = holder_of_ip(allowed_map, host)
        if holder and holder != pub and live_handshake(hs_ages.get(holder), live_sec):
            continue
        out.append((pub, host))
    return out


def kick_wg_peer(public_key: str) -> bool:
    """Снимает peer с живого wdtt0 — отзыв подписки без HTTP от клиента."""
    pub = (public_key or "").strip()
    if not pub or len(pub) < 40:
        return False
    iface = _wg_iface()
    if not iface:
        logger.warning("wg kick: interface not found")
        return False
    try:
        r = subprocess.run(
            ["wg", "set", iface, "peer", pub, "remove"],
            capture_output=True,
            timeout=10,
        )
        if r.returncode == 0:
            logger.info("wg kick: removed peer %s… on %s", pub[:12], iface)
            return True
        logger.debug("wg kick %s: rc=%s", pub[:12], r.returncode)
        return False
    except Exception as e:
        logger.debug("wg kick %s: %s", pub[:12], e)
        return False


def kick_wg_peers_by_ip(allowed_ip: str) -> bool:
    """Снять все peer’ы с точным allowed-ips IP (GETCONF extra того же адреса)."""
    ip = _addr_ip(allowed_ip)
    if not ip:
        return False
    iface = _wg_iface()
    if not iface:
        return False
    try:
        r = subprocess.run(
            ["wg", "show", iface, "allowed-ips"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return False
    pubs: list[str] = []
    for line in (r.stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 2 or not _valid_pub(parts[0]):
            continue
        for cidr in parts[1].split(","):
            if _addr_ip(cidr) == ip:
                pubs.append(parts[0].strip())
                break
    ok = False
    for pub in pubs:
        if kick_wg_peer(pub):
            ok = True
    return ok


_DENY_CHAIN = "SILENT_DENY"
_DENY_PROTECTED = frozenset({"10.66.66.1", "10.66.66.0", "10.66.66.2", "0.0.0.0"})
_last_deny_ips: frozenset[str] | None = None
_deny_bootstrapped = False


def _safe_deny_ip(ip: str) -> bool:
    raw = (ip or "").strip().split("/", 1)[0]
    if not raw or raw in _DENY_PROTECTED:
        return False
    parts = raw.split(".")
    if len(parts) != 4:
        return False
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return False
    if nums[0] != 10 or nums[1] != 66:
        return False
    return raw not in _DENY_PROTECTED


def _wdtt_local_identities(device_ids: list[str]) -> dict[str, dict[str, str]]:
    try:
        blob = json.loads(Path("/etc/wdtt/passwords.json").read_text(encoding="utf-8"))
    except Exception:
        return {}
    devices = blob.get("devices") if isinstance(blob, dict) else None
    if not isinstance(devices, dict):
        return {}
    out: dict[str, dict[str, str]] = {}
    for did in device_ids:
        key = str(did)
        if key.startswith("boot:"):
            continue
        row = devices.get(key)
        if not isinstance(row, dict):
            continue
        rec: dict[str, str] = {}
        ip = (row.get("ip") or "").strip().split("/", 1)[0]
        pub = (row.get("pub_key") or "").strip()
        if _safe_deny_ip(ip):
            rec["ip"] = ip
        if pub:
            rec["pub"] = pub
        if rec:
            out[key] = rec
    return out


def denied_ips_from_manifest(manifest: dict | None = None) -> set[str]:
    """Только local passwords.json ∩ vpn_allowed=false. Manifest wg_address не брать."""
    m = manifest or _load_manifest() or {}
    ids: list[str] = []
    for d in m.get("devices") or []:
        if not isinstance(d, dict):
            continue
        if bool(d.get("vpn_allowed", True)):
            continue
        did = str(d.get("id") or "")
        if did and not did.startswith("boot:"):
            ids.append(did)
    ips: set[str] = set()
    for rec in _wdtt_local_identities(ids).values():
        ip = rec.get("ip") or ""
        if _safe_deny_ip(ip):
            ips.add(ip)
    return ips


def _disable_silent_deny() -> None:
    subprocess.run(["iptables", "-F", _DENY_CHAIN], capture_output=True, timeout=5)
    while True:
        check = subprocess.run(
            ["iptables", "-C", "FORWARD", "-j", _DENY_CHAIN],
            capture_output=True,
            timeout=5,
        )
        if check.returncode != 0:
            break
        rm = subprocess.run(
            ["iptables", "-D", "FORWARD", "-j", _DENY_CHAIN],
            capture_output=True,
            timeout=5,
        )
        if rm.returncode != 0:
            break


def sync_silent_deny(manifest: dict | None = None) -> int:
    """DROP GETCONF inner IPs for vpn_allowed=false. Does not restart wdtt.

    Не -F цепочку каждый цикл: это подмораживало платящих на dataplane.
    """
    global _last_deny_ips, _deny_bootstrapped
    ips = frozenset(denied_ips_from_manifest(manifest))
    if not _deny_bootstrapped:
        _disable_silent_deny()
        _deny_bootstrapped = True
        _last_deny_ips = frozenset()
    if _last_deny_ips is not None and ips == _last_deny_ips:
        return len(ips)
    if not ips:
        _disable_silent_deny()
        _last_deny_ips = frozenset()
        return 0
    try:
        subprocess.run(["iptables", "-N", _DENY_CHAIN], capture_output=True, timeout=5)
    except Exception:
        pass
    subprocess.run(["iptables", "-F", _DENY_CHAIN], capture_output=True, timeout=5)
    check = subprocess.run(
        ["iptables", "-C", "FORWARD", "-j", _DENY_CHAIN],
        capture_output=True,
        timeout=5,
    )
    if check.returncode != 0:
        subprocess.run(
            ["iptables", "-I", "FORWARD", "1", "-j", _DENY_CHAIN],
            capture_output=True,
            timeout=5,
        )
    for ip in sorted(ips):
        subprocess.run(
            ["iptables", "-A", _DENY_CHAIN, "-s", f"{ip}/32", "-j", "DROP"],
            capture_output=True,
            timeout=5,
        )
        subprocess.run(
            ["iptables", "-A", _DENY_CHAIN, "-d", f"{ip}/32", "-j", "DROP"],
            capture_output=True,
            timeout=5,
        )
    _last_deny_ips = ips
    logger.warning("silent deny cell ips=%s", len(ips))
    return len(ips)


def _valid_pub(pub: str) -> bool:
    p = (pub or "").strip()
    return len(p) >= 40 and all(c.isalnum() or c in "+/=" for c in p)


def _known_device_pubs() -> set[str]:
    m = _load_manifest() or {}
    out: set[str] = set()
    for d in m.get("devices") or []:
        if not isinstance(d, dict):
            continue
        p = (d.get("wg_public_key") or "").strip()
        if _valid_pub(p):
            out.add(p)
    return out


def _local_handshakes() -> list[tuple[str, float | None]]:
    iface = _wg_iface()
    if not iface:
        return []
    try:
        r = subprocess.run(
            ["wg", "show", iface, "latest-handshakes"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return []
    now = time.time()
    out: list[tuple[str, float | None]] = []
    for line in (r.stdout or "").splitlines():
        parts = line.split()
        if len(parts) < 2 or not _valid_pub(parts[0]):
            continue
        try:
            ts = float(parts[1])
        except ValueError:
            continue
        pub = parts[0].strip()
        age = None if ts <= 0 else max(0.0, now - ts)
        out.append((pub, age))
    return out


def live_device_refs(pubs: list[str]) -> list[str]:
    """Exact GETCONF references with recent WG handshakes; no IP guessing."""
    try:
        devices = json.loads(WDTT_PASSWORDS_PATH.read_text(encoding="utf-8")).get("devices", {})
        live = set(pubs)
        return [str(ref) for ref, d in devices.items()
                if isinstance(d, dict) and d.get("pub_key") in live
                and 0 < len(str(ref)) <= 256 and not str(ref).startswith("boot:")]
    except (OSError, ValueError, AttributeError):
        return []


def wg_live_pubs(window_sec: float = 180.0, limit: int | None = 400) -> list[str]:
    """Ключи с handshake < window — для дашборда (зелёные в VK-хешах)."""
    if _wg_live_pub_list:
        return list(_wg_live_pub_list[:limit])
    out: list[str] = []
    for pub, age in _local_handshakes():
        if age is None or age >= window_sec:
            continue
        out.append(pub)
        if limit is not None and len(out) >= limit:
            break
    return out


def wg_peer_status() -> tuple[dict[str, int], list[str]]:
    """Счётчики и список живых пиров из одного чтения WireGuard."""
    global _wg_live_pub_list
    total = never_hs = live_3m = 0
    pubs: list[str] = []
    for pub, age in _local_handshakes():
        total += 1
        if age is None:
            never_hs += 1
        elif age < 180:
            live_3m += 1
            pubs.append(pub)
    counts = {"total": total, "never_hs": never_hs, "live_3m": live_3m}
    _wg_counts.update(counts)
    _wg_live_pub_list = pubs
    counts["last_removed"] = _wg_counts["last_removed"]
    return counts, pubs


def wg_peer_counts() -> dict[str, int]:
    counts, _ = wg_peer_status()
    return counts


def gc_stale_local_peers(*, grace_sec: float = NEVER_HS_GC_GRACE_SEC, limit: int = GC_LIMIT) -> dict:
    """Снять GETCONF extras: never-hs после grace и handshake >6ч. Ключи из manifest не трогаем."""
    global _last_gc_at
    now = time.time()
    if now - _last_gc_at < GC_EVERY_SEC and grace_sec > 0:
        return {"ok": True, "skipped": True, "removed": 0}
    _last_gc_at = now
    known = _known_device_pubs()
    peers = _local_handshakes()
    never: list[str] = []
    stale: list[str] = []
    for pub, age in peers:
        if pub in known:
            continue
        if age is None:
            never.append(pub)
        elif age >= STALE_EXTRA_HS_SEC:
            stale.append(pub)
    live_never = set(never)
    for pub in list(_pending_never_hs):
        if pub not in live_never:
            _pending_never_hs.pop(pub, None)
    ready_never: list[str] = []
    for pub in never:
        _pending_never_hs.setdefault(pub, now)
        if now - _pending_never_hs[pub] >= grace_sec:
            ready_never.append(pub)
    to_drop = (stale + ready_never)[: max(1, limit)]
    removed = 0
    for pub in to_drop:
        if kick_wg_peer(pub):
            removed += 1
            _pending_never_hs.pop(pub, None)
    _wg_counts["last_removed"] = removed
    if removed:
        logger.info(
            "cell wg gc removed=%s stale=%s never_ready=%s known=%s dump=%s",
            removed,
            len(stale),
            len(ready_never),
            len(known),
            len(peers),
        )
    return {
        "ok": True,
        "removed": removed,
        "stale": len(stale),
        "never_ready": len(ready_never),
        "known": len(known),
        "dump": len(peers),
    }


def enforce_denied_manifest_peers(manifest: dict | None = None) -> int:
    """Каждый цикл: нет vpn_allowed → снять ключ и peer с IP из local json, не из default wg_address."""
    m = manifest or _load_manifest()
    if not m:
        return 0
    ids: list[str] = []
    pubs: list[str] = []
    for d in m.get("devices") or []:
        if not isinstance(d, dict):
            continue
        if bool(d.get("vpn_allowed", True)):
            continue
        did = str(d.get("id") or "")
        if did and not did.startswith("boot:"):
            ids.append(did)
        pub = (d.get("wg_public_key") or "").strip()
        if pub and len(pub) >= 40:
            pubs.append(pub)
    applied = 0
    for pub in pubs:
        if kick_wg_peer(pub):
            applied += 1
    for rec in _wdtt_local_identities(ids).values():
        pub = rec.get("pub") or ""
        ip = rec.get("ip") or ""
        if pub and len(pub) >= 40 and kick_wg_peer(pub):
            applied += 1
        if ip and _safe_deny_ip(ip) and kick_wg_peers_by_ip(ip):
            applied += 1
    return applied


def _wg_allowed_map(iface: str) -> dict[str, str]:
    try:
        r = subprocess.run(
            ["wg", "show", iface, "allowed-ips"],
            capture_output=True,
            text=True,
            timeout=10,
        )
    except Exception:
        return {}
    return parse_allowed_ips_map(r.stdout or "")


def _hs_age_map() -> dict[str, float | None]:
    return {pub: age for pub, age in _local_handshakes()}


def _load_passwords_pub_ip(path: Path | None = None) -> dict[str, str]:
    p = path or WDTT_PASSWORDS_PATH
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(data, dict):
        return {}
    devices = data.get("devices") or data.get("Devices") or {}
    if not isinstance(devices, dict):
        return {}
    out: dict[str, str] = {}
    for rec in devices.values():
        if not isinstance(rec, dict):
            continue
        pub = (rec.get("pub_key") or rec.get("PubKey") or "").strip()
        ip = _addr_ip(str(rec.get("ip") or rec.get("IP") or ""))
        if _valid_pub(pub) and ip:
            out[pub] = ip
    return out


def _set_peer_allowed_ip(iface: str, pub: str, ip: str) -> bool:
    host = _addr_ip(ip)
    if not iface or not _valid_pub(pub) or not host:
        return False
    try:
        r = subprocess.run(
            ["wg", "set", iface, "peer", pub, "allowed-ips", f"{host}/32"],
            capture_output=True,
            timeout=10,
        )
        return r.returncode == 0
    except Exception as e:
        logger.debug("wg set allowed-ips %s: %s", pub[:12], e)
        return False


def heal_live_getconf_allowed_ips() -> int:
    """Вернуть AllowedIPs живым GETCONF extra, если IP не занят другим live peer."""
    iface = _wg_iface()
    if not iface:
        return 0
    pwd = _load_passwords_pub_ip()
    if not pwd:
        return 0
    allowed_map = _wg_allowed_map(iface)
    hs_ages = _hs_age_map()
    restored = 0
    for pub, host in extra_heal_assignments(pwd, allowed_map, hs_ages):
        if not _set_peer_allowed_ip(iface, pub, host):
            continue
        restored += 1
        allowed_map[pub] = f"{host}/32"
        logger.warning("standby: restore extra %s… allowed-ips %s/32", pub[:12], host)
    return restored


def apply_manifest_peers(manifest: dict | None = None) -> int:
    """Синхронизирует WireGuard peers из manifest (для VPN без API Улья)."""
    global _last_peer_sync_version
    m = manifest or _load_manifest()
    if not m:
        return 0
    version = int(m.get("version") or 0)
    if version == _last_peer_sync_version:
        return 0
    iface = _wg_iface()
    if not iface:
        logger.warning("standby: wg interface not found")
        return 0
    allowed_map = _wg_allowed_map(iface)
    hs_ages = _hs_age_map()
    applied = 0
    skipped = 0
    for d in m.get("devices") or []:
        if not isinstance(d, dict):
            continue
        pub = (d.get("wg_public_key") or "").strip()
        allowed_flag = bool(d.get("vpn_allowed", True))
        addr = (d.get("wg_address") or "").strip()
        if not allowed_flag:
            if pub and len(pub) >= 40 and kick_wg_peer(pub):
                applied += 1
            continue
        if not pub or len(pub) < 40:
            continue
        allowed = peer_host_allowed(addr) or "10.66.66.2/32"
        if should_skip_manifest_ip_steal(pub, allowed, allowed_map, hs_ages):
            skipped += 1
            logger.warning(
                "standby: skip steal %s from live extra (manifest %s…)",
                _addr_ip(allowed),
                pub[:12],
            )
            continue
        try:
            subprocess.run(
                ["wg", "set", iface, "peer", pub, "allowed-ips", allowed],
                capture_output=True,
                timeout=10,
                check=True,
            )
            applied += 1
            allowed_map[pub] = allowed
        except Exception as e:
            logger.debug("wg peer %s: %s", pub[:12], e)
    _last_peer_sync_version = version
    if applied or skipped:
        logger.info(
            "standby: synced %s wg peer(s) skip_steal=%s, manifest v%s",
            applied,
            skipped,
            version,
        )
    return applied


def queen_api_bases(queen_ip: str = "", api_url: str = "") -> list[str]:
    """Базы сота→Улей: сначала прямой IP, nip.io только запасной.

    :8000 — CELL_API (redirect на nginx :80). :80 — тот же nginx allow IP сот.
    HTTPS (api_url) последний: с соты 443 Улья обычно жив, с РФ — нет; клиенты
    этот список не видят. Прямой IP всегда первый (инвариант health с соты).
    """
    bases: list[str] = []
    ip = (queen_ip or "").strip()
    if ip:
        bases.append(f"http://{ip}:8000")
        port80 = f"http://{ip}:80"
        if port80 not in bases:
            bases.append(port80)
    api = (api_url or "").strip().rstrip("/")
    if api and api not in bases:
        bases.append(api)
    return bases


def queen_health_urls(queen_ip: str = "", api_url: str = "") -> list[str]:
    """Сначала прямой IP Улья (без nip.io), потом публичный URL."""
    urls: list[str] = []
    for base in queen_api_bases(queen_ip, api_url):
        for path in ("/health", "/api/health"):
            u = f"{base}{path}"
            if u not in urls:
                urls.append(u)
    return urls


def queen_proxy_urls(
    rest: str,
    query: str = "",
    queen_ip: str = "",
    api_url: str = "",
) -> list[str]:
    """Клиентский :9100 → Улей. Сначала :80.

    Публичный :8000 на Улье — docker-proxy только localhost. С соты это RST,
    и тогда TCP клиента на :9100 обрывается (socket hang up), до :80 дело не доходит.
    """
    path = (rest or "").lstrip("/")
    q = f"?{query}" if query else ""
    bases = queen_api_bases(queen_ip, api_url)
    direct80 = [b for b in bases if b.startswith("http://") and b.endswith(":80")]
    rest_bases = [b for b in bases if b not in direct80]
    return [f"{base}/api/{path}{q}" for base in (direct80 + rest_bases)]


def apply_queen_health_tick(
    *,
    now_healthy: bool,
    was_healthy: bool,
    fail_streak: int,
    need: int = QUEEN_FAIL_BEFORE_STANDBY,
) -> tuple[bool, int, str | None]:
    """Решение по DNAT: None / 'standby' / 'queen'. Один фейл health не роняет туннель."""
    if now_healthy:
        if not was_healthy:
            return True, 0, "queen"
        return True, 0, None
    streak = fail_streak + 1
    if was_healthy and streak >= max(1, need):
        return False, streak, "standby"
    return was_healthy, streak, None


async def check_queen_health() -> bool:
    urls = queen_health_urls(HIVE_QUEEN_IP, HIVE_API_URL)
    if not urls:
        return False
    for url in urls:
        try:
            async with httpx.AsyncClient(timeout=4.0, follow_redirects=True) as client:
                r = await client.get(url)
            if r.status_code < 500:
                return True
        except Exception:
            continue
    return False


def queen_tunnel_dnat_dest(queen_ip: str) -> str:
    """Клиентский 10.66.66.1:8000 на соте → публичный nginx Улья :80 (allow IP сот)."""
    ip = (queen_ip or "").strip()
    return f"{ip}:80" if ip else ""


def queen_tunnel_dnat_legacy_dest(queen_ip: str) -> str:
    """Старый agent слал на Улей:8000 (docker-proxy только localhost → RST/403)."""
    ip = (queen_ip or "").strip()
    return f"{ip}:8000" if ip else ""


def _iptables_dnat_to_local(enable: bool) -> None:
    """Переключает DNAT 10.66.66.1:8000 → localhost:8000 (standby) или обратно на Улей:80."""
    queen_dst = queen_tunnel_dnat_dest(HIVE_QUEEN_IP)
    if not queen_dst:
        return
    legacy_dst = queen_tunnel_dnat_legacy_dest(HIVE_QUEEN_IP)
    local_dst = f"127.0.0.1:{STANDBY_API_PORT}"
    target = local_dst if enable else queen_dst
    drop = [queen_dst, local_dst]
    if legacy_dst and legacy_dst not in drop:
        drop.append(legacy_dst)
    for dst in drop:
        subprocess.run(
            ["iptables", "-t", "nat", "-D", "PREROUTING", "-d", TUNNEL_GATEWAY, "-p", "tcp", "--dport", "8000",
             "-j", "DNAT", "--to-destination", dst],
            capture_output=True,
            timeout=10,
        )
    subprocess.run(
        ["iptables", "-t", "nat", "-A", "PREROUTING", "-d", TUNNEL_GATEWAY, "-p", "tcp", "--dport", "8000",
         "-j", "DNAT", "--to-destination", target],
        capture_output=True,
        timeout=10,
    )


def _write_standby_state(active: bool) -> None:
    STANDBY_STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STANDBY_STATE_PATH.write_text(
        json.dumps({"standby_active": active, "ts": time.time()}),
        encoding="utf-8",
    )


def create_standby_app() -> FastAPI:
    standby = FastAPI(title="Silent VPN Cell Standby", docs_url=None, redoc_url=None)

    @standby.get("/health")
    async def health():
        return {"status": "ok", "role": "hive-cell-standby", "queen_up": _queen_healthy}

    @standby.get("/api/health")
    async def api_health():
        return {"status": "ok", "role": "hive-cell-standby"}

    @standby.post("/api/vpn/internal/online", response_model=InternalOnlineResponse)
    async def internal_online(
        request: Request,
        req: InternalOnlineRequest,
        x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    ):
        secret = INTERNAL_API_SECRET
        if not secret or not secrets.compare_digest(x_internal_secret, secret):
            raise HTTPException(status_code=403, detail="forbidden")
        manifest = _load_manifest()
        if should_proxy_internal_online(queen_healthy=_queen_healthy):
            extra = {}
            cid = hive_cell_id_from_manifest(manifest)
            if cid:
                extra["X-Hive-Cell-Id"] = cid
            try:
                return await _proxy_queen(request, "vpn/internal/online", extra_headers=extra)
            except Exception as e:
                logger.warning("standby: online proxy to queen failed: %s", e)
        if not manifest:
            return InternalOnlineResponse(ok=False, subscription_active=False, vpn_allowed=False)
        dev = _device_from_manifest(manifest, req.device_id.strip())
        if not dev:
            return InternalOnlineResponse(ok=False, subscription_active=False, vpn_allowed=False)
        allowed = bool(dev.get("vpn_allowed", True))
        return InternalOnlineResponse(ok=True, subscription_active=allowed, vpn_allowed=allowed)

    @standby.post("/api/vpn/internal/access", response_model=InternalOnlineResponse)
    async def internal_access(
        req: InternalOnlineRequest,
        x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    ):
        secret = INTERNAL_API_SECRET
        if not secret or not secrets.compare_digest(x_internal_secret, secret):
            raise HTTPException(status_code=403, detail="forbidden")
        device_id = (req.device_id or "").strip()
        if not device_id or device_id == "unknown" or device_id.startswith("boot:"):
            return InternalOnlineResponse(ok=True, subscription_active=True, vpn_allowed=True)
        manifest = _load_manifest()
        if not manifest:
            return InternalOnlineResponse(ok=True, subscription_active=True, vpn_allowed=True)
        dev = _device_from_manifest(manifest, device_id)
        if not dev:
            return InternalOnlineResponse(ok=True, subscription_active=True, vpn_allowed=True)
        allowed = bool(dev.get("vpn_allowed", True))
        return InternalOnlineResponse(ok=True, subscription_active=allowed, vpn_allowed=allowed)

    # Туннель 10.66.66.1 при standby DNAT: живые login/оплата с Улья, не 404.
    mount_failover_routes(standby)
    return standby


def _run_standby_uvicorn() -> None:
    import uvicorn

    uvicorn.run(
        create_standby_app(),
        host="127.0.0.1",
        port=STANDBY_API_PORT,
        log_level="warning",
        access_log=False,
    )


def ensure_standby_server() -> None:
    global _standby_server_thread
    if _standby_server_thread and _standby_server_thread.is_alive():
        return
    _standby_server_thread = threading.Thread(target=_run_standby_uvicorn, daemon=True, name="standby-api")
    _standby_server_thread.start()


def _maintain_local_peers() -> None:
    apply_manifest_peers()
    heal_live_getconf_allowed_ips()
    enforce_denied_manifest_peers()
    sync_silent_deny()
    gc_stale_local_peers()
    wg_peer_counts()


def _set_standby_mode(enable: bool) -> None:
    _iptables_dnat_to_local(enable)
    _write_standby_state(enable)


async def standby_monitor_loop() -> None:
    """Фон: peers из manifest, мониторинг Улья, DNAT на локальный API."""
    global _queen_healthy, _queen_fail_streak
    await asyncio.sleep(8)
    ensure_standby_server()
    # Рестарт агента не должен оставлять DNAT на localhost с прошлого ложного standby.
    await run_cell_control(_set_standby_mode, False)
    _queen_healthy = True
    _queen_fail_streak = 0
    logger.warning("standby: start — DNAT на Улей, standby только после %s фейлов health", QUEEN_FAIL_BEFORE_STANDBY)
    while True:
        try:
            await run_cell_control(_maintain_local_peers)
            healthy = await check_queen_health()
            _queen_healthy, _queen_fail_streak, action = apply_queen_health_tick(
                now_healthy=healthy,
                was_healthy=_queen_healthy,
                fail_streak=_queen_fail_streak,
            )
            if action == "standby":
                logger.warning(
                    "standby: Улей недоступен после %s проверок — локальный API на :%s",
                    _queen_fail_streak,
                    STANDBY_API_PORT,
                )
                await run_cell_control(_set_standby_mode, True)
            elif action == "queen":
                logger.warning("standby: Улей снова доступен — DNAT на Улей")
                await run_cell_control(_set_standby_mode, False)
        except Exception as e:
            logger.warning("standby monitor: %s", e)
        await asyncio.sleep(15)


def on_manifest_updated(manifest: dict) -> None:
    """Вызывается после POST /v1/sync-manifest."""
    apply_manifest_peers(manifest)
    try:
        theme = manifest.get("theme")
        if isinstance(theme, dict):
            HIVE_THEME_PATH.parent.mkdir(parents=True, exist_ok=True)
            HIVE_THEME_PATH.write_text(json.dumps(theme, ensure_ascii=False), encoding="utf-8")
    except Exception as e:
        logger.debug("standby theme cache: %s", e)


def is_public_failover_path(rest: str) -> bool:
    path = (rest or "").lstrip("/")
    if not path or path.startswith("admin") or path.startswith("vpn/internal"):
        return False
    head = path.split("/", 1)[0]
    return head in ("vpn", "auth", "payments", "health", "users", "updates")


def _snapshot_theme() -> dict:
    try:
        if HIVE_THEME_PATH.is_file():
            data = json.loads(HIVE_THEME_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    m = _load_manifest() or {}
    t = m.get("theme")
    return t if isinstance(t, dict) else {}


def _snapshot_hive_meta() -> dict:
    m = _load_manifest() or {}
    meta = m.get("hive_meta")
    if isinstance(meta, dict):
        return meta
    return {"queen_up": _queen_healthy, "role": "hive-cell-standby"}


async def _proxy_queen(request: Request, rest: str, extra_headers: dict | None = None) -> Response:
    urls = queen_proxy_urls(
        rest,
        query=request.url.query or "",
        queen_ip=HIVE_QUEEN_IP,
        api_url=HIVE_API_URL,
    )
    if not urls:
        raise HTTPException(status_code=503, detail="HIVE_API_URL not set")
    headers = {}
    for k, v in request.headers.items():
        lk = k.lower()
        if lk in ("host", "content-length", "connection", "transfer-encoding"):
            continue
        headers[k] = v
    if extra_headers:
        headers.update(extra_headers)
    body = await request.body()
    timeout = httpx.Timeout(6.0, connect=3.0)
    last_exc: Exception | None = None
    hop = {
        "transfer-encoding",
        "connection",
        "content-encoding",
        "content-length",
        "keep-alive",
    }
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        for url in urls:
            try:
                r = await client.request(request.method, url, headers=headers, content=body)
            except Exception as e:
                last_exc = e
                logger.debug("queen proxy %s: %s", url, e)
                continue
            if r.status_code >= 500 and not r.content:
                last_exc = RuntimeError(f"empty {r.status_code}")
                logger.warning("queen proxy empty %s %s", r.status_code, url)
                continue
            out_headers = {k: v for k, v in r.headers.items() if k.lower() not in hop}
            out_headers["Connection"] = "close"
            return Response(content=r.content, status_code=r.status_code, headers=out_headers)
    if last_exc:
        raise last_exc
    raise HTTPException(status_code=503, detail="HIVE_API_URL not set")


def _snapshot_response(rest: str) -> JSONResponse:
    path = (rest or "").lstrip("/")
    if path in ("health",) or path.endswith("health"):
        return JSONResponse({"status": "ok", "role": "hive-cell-standby", "queen_up": False})
    if path in ("vpn/theme",):
        theme = _snapshot_theme()
        if theme:
            return JSONResponse(theme)
        raise HTTPException(status_code=503, detail="Нет снимка оформления")
    if path in ("vpn/hive-meta",):
        return JSONResponse(_snapshot_hive_meta())
    raise HTTPException(
        status_code=503,
        detail="Улей недоступен. Вход и оплата только когда API Улья снова откроется; VPN по снимку уже на этой соте.",
    )


def mount_failover_routes(app: FastAPI) -> None:
    """Публичный failover: клиент ходит на cell-agent :9100 /api/* если Улей не открывается."""

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def hive_public_failover(rest: str, request: Request):
        if not is_public_failover_path(rest):
            raise HTTPException(status_code=404, detail="not found")
        recoverable = rest.strip('/') in {'auth/login','auth/refresh','users/me','vpn/config',
                                         'vpn/device/register','vpn/servers','vpn/servers/select',
                                         'vpn/hashes','vpn/connect','vpn/disconnect'}
        if recoverable and not _queen_healthy:
            # Only after the existing three-failure health gate. Avoid paying
            # the upstream timeout again for every step of the same reconnect.
            try:
                return JSONResponse(await _offline_api.respond(request,rest),headers={'Cache-Control':'no-store'})
            except HTTPException as exc:
                if exc.status_code!=503:
                    raise
        # Живой proxy сота→Улей :80. :8000 — docker только localhost, RST рвёт клиент.
        try:
            # Bound the entire recovery attempt, not each of several upstream URLs.
            if recoverable:
                response = await asyncio.wait_for(_proxy_queen(request, rest), timeout=8.0)
            else:
                response = await _proxy_queen(request, rest)
            if response.status_code < 500:
                return response
            try:
                return JSONResponse(await _offline_api.respond(request,rest),headers={'Cache-Control':'no-store'})
            except HTTPException as exc:
                if exc.status_code==503:
                    return response
                raise
        except HTTPException as exc:
            if exc.status_code < 500:
                raise
        except Exception as e:
            logger.warning("failover proxy: %s", e)
        if rest.strip('/') in ('health','vpn/theme','vpn/hive-meta'):
            return _snapshot_response(rest)
        return JSONResponse(await _offline_api.respond(request,rest),headers={'Cache-Control':'no-store'})
