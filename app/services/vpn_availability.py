"""Operator-confirmed VPN checks from a Russian network."""

import json
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting, HiveCell
from app.services.hive_slots import parse_manual_slot, slot_for_cell, slot_title


_SERVE_STATUSES = ("active", "draining")
_CHECKABLE_STATUSES = (*_SERVE_STATUSES, "offline", "error")
_FRESHNESS = timedelta(minutes=30)


def _key(server_id: uuid.UUID) -> str:
    return f"vpn_availability:{server_id}"


def _endpoint(cell: HiveCell) -> str:
    return f"{cell.public_ip.strip()}|{cell.wdtt_port}|{cell.wg_port}"


def _checkable(cell: HiveCell) -> bool:
    if (cell.status not in _CHECKABLE_STATUSES or not cell.public_ip.strip()
            or not 0 < cell.wdtt_port <= 65535 or not 0 < cell.wg_port <= 65535):
        return False
    # Сота со сбоем первой установки ещё не имеет клиентского ключа.
    return cell.is_queen or cell.status in _SERVE_STATUSES or bool((cell.wg_public_key or "").strip())


def _order(cell: HiveCell) -> tuple:
    slot = parse_manual_slot(slot_for_cell(cell))
    return (slot is None, slot or 0, cell.priority, cell.name.casefold(), cell.id)


def _server(cell: HiveCell, check: AppSetting | None, now: datetime) -> dict:
    endpoint = _endpoint(cell)
    slot = slot_for_cell(cell)
    status, checked_at = "unchecked", None
    if check is not None and check.updated_at is not None:
        stamp = check.updated_at.replace(tzinfo=timezone.utc)
        if timedelta(0) <= now - stamp < _FRESHNESS:
            try:
                proof = json.loads(check.value)
            except (TypeError, ValueError):
                proof = None
            if (isinstance(proof, dict) and proof.get("endpoint") == endpoint
                    and proof.get("result") in ("available", "failed")):
                status, checked_at = proof["result"], stamp.isoformat()
    return {
        "id": str(cell.id), "name": cell.name, "slot_label": slot_title(slot) if slot else None,
        "endpoint": endpoint, "status": status, "checked_at": checked_at,
    }


async def list_checks(db: AsyncSession) -> list[dict]:
    candidates = (await db.scalars(select(HiveCell).where(HiveCell.status.in_(_CHECKABLE_STATUSES)))).all()
    cells = [cell for cell in candidates if _checkable(cell)]
    if not cells:
        return []
    checks = (await db.scalars(select(AppSetting).where(
        AppSetting.key.in_([_key(cell.id) for cell in cells])
    ))).all()
    by_key = {check.key: check for check in checks}
    now = datetime.now(timezone.utc)
    return [_server(cell, by_key.get(_key(cell.id)), now) for cell in sorted(cells, key=_order)]


async def record_check(db: AsyncSession, server_id: uuid.UUID, endpoint: str, result: str) -> dict:
    # Перезапись результата и замена адреса сериализуются по записи соты.
    cell = await db.scalar(select(HiveCell).where(HiveCell.id == server_id).with_for_update())
    if cell is None:
        raise HTTPException(404, "Сервер не найден")
    if not _checkable(cell) or endpoint != _endpoint(cell):
        raise HTTPException(409, "Сервер изменился. Обновите список и повторите проверку.")

    key = _key(server_id)
    check = await db.get(AppSetting, key)
    if check is None:
        check = AppSetting(key=key)
        db.add(check)
    now = datetime.now(timezone.utc)
    check.value = json.dumps({"endpoint": endpoint, "result": result})
    check.updated_at = now.replace(tzinfo=None)
    payload = _server(cell, check, now)
    await db.commit()
    return payload
