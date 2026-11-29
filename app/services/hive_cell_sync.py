"""Синхронизация VPN-manifest на worker-соты (устройства слота, не полный дамп БД)."""
from __future__ import annotations

import logging
from datetime import datetime

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.security import decrypt_value
from app.models import Device, HiveCell, User
from app.services.hive_incidents import push_incident, record_cell_request_success
from app.services.hive_service import _validate_outbound_url, get_cell_by_id

logger = logging.getLogger(__name__)

_last_manifest_version: int = 0
_last_sync_at: datetime | None = None


def invalidate_manifest_cache() -> None:
    """Force next sync_all_cell_manifests to push (subscription revoke)."""
    global _last_manifest_version
    _last_manifest_version = 0
    from app.services.standby_snapshot import invalidate_snapshot_cache
    invalidate_snapshot_cache()


async def manifest_version(db: AsyncSession) -> int:
    """Версия manifest: устройства + last_connected + user.updated_at (отзыв подписки)."""
    result = await db.execute(
        select(
            func.count(Device.id),
            func.max(func.coalesce(Device.last_connected, Device.created_at)),
        ).where(Device.is_active == True)  # noqa: E712
    )
    row = result.one()
    count = int(row[0] or 0)
    updated = row[1]
    ts = int(updated.timestamp()) if updated else 0
    user_row = await db.execute(select(func.max(User.updated_at)))
    user_updated = user_row.scalar_one_or_none()
    user_ts = int(user_updated.timestamp()) if user_updated else 0
    from app.models import AppSetting
    from app.services.vpn_deny_net import DELETED_DEVICE_PREFIX
    deleted_row = await db.execute(select(func.count(AppSetting.key)).where(
        AppSetting.key.startswith(DELETED_DEVICE_PREFIX)
    ))
    deleted_count = int(deleted_row.scalar_one() or 0)
    return count * 1_000_000 + deleted_count * 1_000_003 + ((ts + user_ts) % 1_000_000)


async def build_cell_manifest(db: AsyncSession, cell: HiveCell, *, offline_common: dict | None = None) -> dict:
    from app.services.hive_standby import build_cell_manifest_enriched

    return await build_cell_manifest_enriched(db, cell, offline_common=offline_common)


async def push_manifest_to_cell(cell: HiveCell, manifest: dict) -> bool:
    if not cell.api_url or not cell.api_secret_enc:
        return False
    try:
        pwd = decrypt_value(cell.api_secret_enc)
    except Exception as e:
        push_incident(
            source="hive.manifest",
            severity="error",
            cell_name=cell.name,
            cell_ip=cell.public_ip,
            message=f"Не удалось расшифровать secret для sync-manifest: {e}",
        )
        return False
    try:
        base = _validate_outbound_url(cell.api_url)
    except ValueError as e:
        push_incident(
            source="hive.manifest",
            severity="error",
            cell_name=cell.name,
            cell_ip=cell.public_ip,
            message=f"Некорректный api_url для sync-manifest: {e}",
        )
        return False
    url = f"{base}/v1/sync-manifest"
    timeout = settings.HIVE_CELL_HTTP_TIMEOUT_SEC
    try:
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            resp = await client.post(
                url,
                headers={"X-Cell-Agent-Secret": pwd},
                json=manifest,
            )
        if resp.status_code >= 400:
            logger.debug("Hive manifest %s: HTTP %s", cell.name, resp.status_code)
            push_incident(
                source="hive.manifest",
                severity="warning",
                cell_name=cell.name,
                cell_ip=cell.public_ip,
                message=f"/v1/sync-manifest HTTP {resp.status_code}",
                details=resp.text[:220],
            )
            return False
        if resp.is_success:
            record_cell_request_success("hive.manifest", cell.name, cell.public_ip)
        return True
    except Exception as e:
        logger.debug("Hive manifest %s failed: %s", cell.name, e)
        err = f"{type(e).__name__}: {e}" if str(e).strip() else type(e).__name__
        push_incident(
            source="hive.manifest",
            severity="warning",
            cell_name=cell.name,
            cell_ip=cell.public_ip,
            message=f"/v1/sync-manifest failed: {err}",
        )
        return False


async def sync_all_cell_manifests(db: AsyncSession) -> dict:
    """Пушит manifest на все активные соты (для автономии при падении Улья)."""
    global _last_manifest_version, _last_sync_at

    if not settings.HIVE_CELL_MANIFEST_SYNC_ENABLED:
        return {"synced": 0, "skipped": True}

    version = await manifest_version(db)
    from app.services.standby_snapshot import enabled_cells, cached_common
    offline_enabled = await enabled_cells(db)
    if version == _last_manifest_version and _last_sync_at is not None:
        if not offline_enabled or (datetime.utcnow() - _last_sync_at).total_seconds() < 60:
            return {"synced": 0, "skipped": True, "version": version}

    result = await db.execute(
        select(HiveCell).where(
            HiveCell.is_queen == False,  # noqa: E712
            HiveCell.status.in_(("active", "draining")),
            HiveCell.api_url.isnot(None),
        )
    )
    workers = list(result.scalars().all())
    synced = 0
    offline_common = None
    if offline_enabled:
        try:
            offline_common = await cached_common(db)
        except Exception:
            # A recovery feature must never interrupt ordinary peer manifests.
            logger.exception('Offline API snapshot unavailable')
            offline_common = {}
    for cell in workers:
        manifest = await build_cell_manifest(db, cell, offline_common=offline_common)
        if await push_manifest_to_cell(cell, manifest):
            synced += 1

    # A failed delivery must retry on the next maintenance cycle even when
    # the database has not changed (especially after an account deletion).
    if synced == len(workers):
        _last_manifest_version = version
        _last_sync_at = datetime.utcnow()
    if synced:
        logger.info("Hive manifest sync: %s/%s cells, version=%s", synced, len(workers), version)
    return {"synced": synced, "total": len(workers), "version": version}


async def sync_cell_manifest_by_id(db: AsyncSession, cell_id) -> bool:
    cell = await get_cell_by_id(db, cell_id)
    if not cell or cell.is_queen:
        return False
    manifest = await build_cell_manifest(db, cell)
    return await push_manifest_to_cell(cell, manifest)
