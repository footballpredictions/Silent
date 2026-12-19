"""Read-only statistics for the legacy admin endpoints."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.olcrtc2_room import Olcrtc2Room, Olcrtc2Sticky

HEARTBEAT_STALE_SEC = 300


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def pool_stats(db: AsyncSession) -> dict[str, Any]:
    from datetime import timedelta

    cutoff = _now() - timedelta(seconds=HEARTBEAT_STALE_SEC)
    rows = (await db.execute(select(Olcrtc2Room))).scalars().all()
    active = [r for r in rows if r.status == "active"]
    free_pc = 0
    free_android = 0
    for r in active:
        stickies = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Olcrtc2Sticky)
                    .where(
                        Olcrtc2Sticky.room_id == r.id,
                        Olcrtc2Sticky.updated_at >= cutoff,
                    )
                )
            ).scalar()
            or 0
        )
        if stickies == 0:
            if (r.device_type or "") == "android":
                free_android += 1
            else:
                free_pc += 1
    sticky_total = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Olcrtc2Sticky)
                .where(Olcrtc2Sticky.updated_at >= cutoff)
            )
        ).scalar()
        or 0
    )
    return {
        "rooms": len(rows),
        "active": len(active),
        # Sticky = живые сессии (не дрейфующий online_count).
        "online": sticky_total,
        "sessions": sticky_total,
        "provisioning": sum(1 for r in rows if r.status == "provisioning"),
        "error": sum(1 for r in rows if r.status == "error"),
        "warm_free_pc": free_pc,
        "warm_free_android": free_android,
    }
