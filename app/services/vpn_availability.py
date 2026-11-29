"""Network reachability from the Russian nodes in the latest Check-Host report."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ai.availability_model import (
    CHANNEL_AGENT_TCP, CHANNEL_API_TCP, CHANNEL_API_TLS, CHANNEL_PING,
    ERR_HTTP, ERR_REFUSED, ERR_RESET, ERR_TIMEOUT, ERR_TLS, ERR_UNREACHABLE,
)
from app.models import HiveCell
from app.services import availability_store
from app.services.hive_slots import parse_manual_slot, slot_for_cell, slot_title


_SERVICE_STATES = ("active", "draining")
_CHECKABLE_STATES = (*_SERVICE_STATES, "offline", "error")
_TARGET_ERRORS = {ERR_TIMEOUT, ERR_REFUSED, ERR_RESET, ERR_UNREACHABLE, ERR_TLS, ERR_HTTP}
_CHANNEL_LABELS = {CHANNEL_AGENT_TCP: "Служебный TCP", CHANNEL_API_TCP: "API TCP",
                   CHANNEL_API_TLS: "HTTPS API", CHANNEL_PING: "ICMP"}


def _order(cell: HiveCell) -> tuple:
    slot = parse_manual_slot(slot_for_cell(cell))
    return (slot is None, slot or 0, cell.priority, cell.name.casefold(), cell.id)


def _channels(cell: HiveCell) -> tuple[str, ...]:
    if cell.is_queen:
        return CHANNEL_API_TLS, CHANNEL_API_TCP, CHANNEL_PING
    if cell.ai_exit:
        return (CHANNEL_PING,)
    return CHANNEL_AGENT_TCP, CHANNEL_PING


def _result(target: dict, channels: tuple[str, ...]) -> tuple[str, str | None, int, int]:
    fallback = ("unchecked", None, 0, 0)
    for channel in channels:
        probe = (target.get("ru") or {}).get(channel) or {}
        nodes = probe.get("nodes") or []
        successful = {n["node"] for n in nodes if n.get("node") and n.get("country") == "ru" and n.get("ok") is True}
        failed = {n["node"] for n in nodes if n.get("node") and n.get("country") == "ru"
                  and n.get("ok") is False and n.get("error_kind") in _TARGET_ERRORS} - successful
        if successful:
            return "available", _CHANNEL_LABELS[channel], len(successful), len(successful) + len(failed)
        if failed and fallback[0] == "unchecked":
            fallback = ("failed", _CHANNEL_LABELS[channel], 0, len(failed))
    return fallback


def _fresh_report(report: dict, interval: int, now: datetime) -> tuple[dict, str | None]:
    try:
        ts = datetime.fromisoformat(report.get("ts") or "")
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return {}, None
    if not timedelta(0) <= now - ts <= timedelta(seconds=interval * 2 + 120):
        return {}, None
    return {str(target.get("host")): target for target in report.get("targets") or []}, ts.isoformat()


async def list_checks(db: AsyncSession) -> list[dict]:
    candidates = await db.scalars(select(HiveCell).where(HiveCell.status.in_(_CHECKABLE_STATES)))
    cells = [cell for cell in candidates if cell.public_ip.strip() and (
        cell.is_queen or cell.status in _SERVICE_STATES or cell.wg_public_key
    )]
    if not cells:
        return []
    report = await availability_store.load_latest_report() or {}
    settings = await availability_store.load_settings(db)
    targets, stamp = _fresh_report(report, settings["interval_sec"], datetime.now(timezone.utc))
    rows = []
    for cell in sorted(cells, key=_order):
        target = targets.get(cell.public_ip.strip()) or {}
        if (target.get("wdtt_port"), target.get("wg_port")) != (cell.wdtt_port, cell.wg_port):
            target = {}
        status, channel, passed, completed = _result(target, _channels(cell))
        slot = slot_for_cell(cell)
        rows.append({"id": str(cell.id), "name": cell.name, "slot_label": slot_title(slot) if slot else None,
                     "status": status, "channel": channel, "passed": passed, "completed": completed,
                     "checked_at": stamp if channel else None})
    return rows
