"""Stop the retired service on a legacy cell when requested by an admin."""
from __future__ import annotations

from typing import Any

import paramiko
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.olcrtc2_settings import DEFAULT_CELL_IP, load_olcrtc2_settings


QUEEN_IP = "89.125.188.100"


async def apply_olcrtc2_to_cell(db: AsyncSession) -> dict[str, Any]:
    settings = await load_olcrtc2_settings(db)
    cell_ip = (settings.get("cell_ip") or DEFAULT_CELL_IP).strip()
    if cell_ip == QUEEN_IP:
        return {"ok": False, "message": "refuse: cannot deploy olcrtc2 on WDTT queen"}

    from sqlalchemy import select
    from app.models.hive_cell import HiveCell
    from app.services.hive_service import resolve_ssh_password

    row = (
        await db.execute(select(HiveCell).where(HiveCell.public_ip == cell_ip))
    ).scalar_one_or_none()
    if not row:
        return {"ok": False, "message": f"cell {cell_ip} not in hive_cells"}
    pwd = resolve_ssh_password(row)
    if not pwd:
        return {"ok": False, "message": f"no SSH password for cell {cell_ip}"}

    try:
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        client.connect(cell_ip, username="root", password=pwd, timeout=20)
        client.exec_command("systemctl stop olcrtc2-srv.service", timeout=60)
        client.close()
        return {"ok": True, "message": "stopped olcrtc2-srv (disabled)", "cell_ip": cell_ip}
    except Exception as e:
        return {"ok": False, "message": str(e)[:200]}
