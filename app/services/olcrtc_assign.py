"""Выбор соты для записей старой админки. Клиентам комнаты не выдаются."""
from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncSession


async def pick_cell_for_new_room(db: AsyncSession):
    """Placement комнаты на соту: queen по умолчанию, worker при overload queen olcrtc."""
    from app.services.hive_service import ensure_queen_cell, _list_assignable_cells
    from app.services.olcrtc_rooms_db import list_rooms

    queen = await ensure_queen_cell(db)
    rooms = await list_rooms(db, status="active")
    queen_rooms = [r for r in rooms if r.cell_id is None or r.cell_id == queen.id]
    if len(queen_rooms) < 40:
        return queen
    workers = [c for c in await _list_assignable_cells(db) if not c.is_queen]
    if not workers:
        return queen
    counts: dict[uuid.UUID, int] = {w.id: 0 for w in workers}
    for r in rooms:
        if r.cell_id in counts:
            counts[r.cell_id] += 1
    best = min(workers, key=lambda w: counts.get(w.id, 0))
    return best
