"""Admin API — управление кластером «Улей / Соты»."""
import asyncio
import logging
import uuid
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import AsyncSessionLocal, get_db
from app.models import HiveCell
from app.core.deps import get_admin_credentials
from app.config import settings
from app.schemas.hive import (
    HiveAvailabilitySettings,
    HiveCellAutoConnect,
    HiveCellCreateManual,
    HiveCellCreateAgent,
    HiveCellUpdate,
    HiveCellSshRepair,
    HiveProfilesUpdate,
)
from app.services import hive_service
from app.services import hive_provision_service
from app.services.hive_incidents import (
    list_incidents_persisted,
    clear_incidents,
    clear_persisted_incidents,
    push_incident,
    get_admin_incidents_seen_at,
    mark_admin_incidents_seen,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin/hive", tags=["admin-hive"])

_FORCE_DELETE_STATUSES = frozenset({"provisioning", "error", "pending", "offline"})


async def _next_cell_name(db: AsyncSession) -> str:
    n = (await db.execute(select(func.count(HiveCell.id)).where(HiveCell.is_queen == False))).scalar_one()  # noqa: E712
    return f"Сота {int(n) + 1}"


async def _sweep_stale_provisioning(db: AsyncSession) -> None:
    """Зависшие «Настройка…» → ошибка (обрыв HTTP / таймаут nginx)."""
    cutoff = datetime.utcnow() - timedelta(minutes=settings.HIVE_PROVISION_STALE_MINUTES)
    result = await db.execute(
        select(HiveCell).where(
            HiveCell.status == "provisioning",
            HiveCell.is_queen == False,  # noqa: E712
            HiveCell.updated_at < cutoff,
        )
    )
    stale = result.scalars().all()
    for cell in stale:
        cell.status = "error"
        cell.last_error = (
            "Настройка прервана (таймаут). Удалите соту и подключите снова."
        )
        cell.updated_at = datetime.utcnow()
    if stale:
        await db.commit()


async def _provision_cell_background(
    cell_id: uuid.UUID,
    host: str,
    ssh_password: str,
    agent_secret: str,
    hive_api: str,
    wdtt_pass: str,
) -> None:
    async with AsyncSessionLocal() as db:
        cell = await hive_service.get_cell_by_id(db, cell_id)
        if not cell or cell.status != "provisioning":
            return
        provisioned = False
        try:
            result = await asyncio.to_thread(
                hive_provision_service.provision_cell_via_ssh,
                host,
                ssh_password,
                cell_agent_secret=agent_secret,
                hive_public_ip=settings.VPN_SERVER_IP,
                hive_api_base=hive_api,
                wdtt_master_password=wdtt_pass,
                cell_id=str(cell_id),
                link_capacity_mbps=float(cell.link_capacity_mbps or settings.HIVE_CELL_DEFAULT_LINK_CAPACITY_MBPS),
            )
            provisioned = True
            cell = await hive_service.get_cell_by_id(db, cell_id)
            if not cell:
                await asyncio.to_thread(hive_provision_service.remove_cell_tunnel, str(cell_id))
                return
            cell.public_ip = result["public_ip"]
            cell.wg_public_key = result["wg_public_key"]
            cell.wdtt_port = int(result.get("wdtt_port") or settings.VPN_SERVER_PORT)
            cell.wg_port = int(result.get("wg_port") or settings.WG_PORT)
            cell.api_url = result.get("api_url")
            cell.tunnel_api_url = result.get("tunnel_api_url")
            cell.status = "active"
            cell.last_error = None
            cell.last_seen_at = datetime.utcnow()
            cell.updated_at = datetime.utcnow()
            await db.commit()
            logger.info("Hive: сота %s (%s) active", cell.name, host)
        except Exception as e:
            await db.rollback()
            if provisioned:
                try:
                    await asyncio.to_thread(hive_provision_service.remove_cell_tunnel, str(cell_id))
                except Exception:
                    logger.exception("Hive: could not revoke access after provisioning failed for %s", cell_id)
            cell = await hive_service.get_cell_by_id(db, cell_id)
            if cell:
                cell.status = "error"
                cell.last_error = str(e)[:500]
                cell.updated_at = datetime.utcnow()
                await db.commit()
                push_incident(
                    source="hive.provision",
                    severity="error",
                    cell_name=cell.name,
                    cell_ip=cell.public_ip,
                    message=f"Provision failed: {e}",
                )
            else:
                push_incident(
                    source="hive.provision",
                    severity="error",
                    cell_ip=host,
                    message=f"Provision failed: {e}",
                )
            logger.exception("Hive provision failed for %s: %s", host, e)
            return

    # Только после active + commit и освобождения БД. Сбой диагностики не
    # превращает уже работающую соту в error и не повторяет SSH-настройку.
    try:
        from app.services import availability_store
        await availability_store.request_refresh()
    except Exception as e:
        logger.warning("Hive: сота подключена, пробы будут в следующем цикле: %s", e)


@router.get("/cells")
async def list_hive_cells(
    _: bool = Depends(get_admin_credentials),
):
    async with AsyncSessionLocal() as db:
        await hive_service.ensure_queen_cell(db)
        await _sweep_stale_provisioning(db)
        await db.commit()
    from app.services.hive_profiles import attach_profiles
    cells = await hive_service.list_cells_with_stats_pooled()
    async with AsyncSessionLocal() as db:
        return await attach_profiles(db, cells)


@router.post("/cells/auto")
async def auto_connect_cell(
    req: HiveCellAutoConnect,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    """Автоподключение в фоне: сразу «Настройка…», UI опрашивает список."""
    await hive_service.ensure_queen_cell(db)
    host = req.host.strip()
    name = (req.name or "").strip() or await _next_cell_name(db)
    agent_secret = hive_provision_service.generate_cell_agent_secret()
    cell_id = uuid.uuid4()

    wdtt_pass = (settings.WDTT_MASTER_PASSWORD or "").strip()
    if not wdtt_pass:
        raise HTTPException(status_code=400, detail="WDTT_MASTER_PASSWORD не задан на Улье")
    if not (settings.VPN_SERVER_IP or "").strip():
        raise HTTPException(status_code=400, detail="VPN_SERVER_IP не задан на Улье")

    hive_api = (settings.FRONTEND_URL or f"https://{settings.VPN_SERVER_IP}").strip()
    link_cap = await hive_service.link_capacity_mbps_for_new_cell(name)

    cell = HiveCell(
        id=cell_id,
        name=name,
        is_queen=False,
        public_ip=host,
        wdtt_port=settings.VPN_SERVER_PORT,
        wg_port=settings.WG_PORT,
        max_clients=0,
        link_capacity_mbps=link_cap,
        priority=100,
        status="provisioning",
        last_seen_at=datetime.utcnow(),
    )
    hive_service.store_cell_secret(cell, agent_secret)
    hive_service.store_ssh_password(cell, req.password)
    db.add(cell)
    await db.commit()
    await db.refresh(cell)

    asyncio.create_task(
        _provision_cell_background(
            cell_id,
            host,
            req.password,
            agent_secret,
            hive_api,
            wdtt_pass,
        )
    )

    online = await hive_service.count_online_on_cell(db, cell.id)
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    resp = hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)
    resp["message"] = "Настройка соты запущена в фоне"
    return resp


@router.post("/cells/manual")
async def add_cell_manual(
    req: HiveCellCreateManual,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    link_cap = await hive_service.link_capacity_mbps_for_new_cell(req.name.strip())
    cell = HiveCell(
        name=req.name.strip(),
        is_queen=False,
        public_ip=req.public_ip.strip(),
        wdtt_port=req.wdtt_port,
        wg_port=req.wg_port,
        wg_public_key=req.wg_public_key.strip(),
        max_clients=req.max_clients,
        link_capacity_mbps=link_cap,
        priority=req.priority,
        tunnel_api_url=(req.tunnel_api_url or "").strip() or None,
        status="active",
        last_seen_at=datetime.utcnow(),
    )
    db.add(cell)
    await db.commit()
    await db.refresh(cell)
    online = await hive_service.count_online_on_cell(db, cell.id)
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    return hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)


@router.post("/cells/connect")
async def connect_cell_agent(
    req: HiveCellCreateAgent,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    """Подключить уже настроенную соту через cell-agent (API + пароль)."""
    try:
        api_url = hive_service._validate_outbound_url(req.api_url)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e

    try:
        data = await hive_service.cell_agent_handshake(api_url, req.password)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"cell-agent недоступен: {e}") from e

    pub_ip = (data.get("public_ip") or "").strip()
    wg_key = (data.get("wg_public_key") or "").strip()
    if not pub_ip or not wg_key:
        raise HTTPException(
            status_code=400,
            detail="cell-agent не вернул public_ip или wg_public_key",
        )

    link_cap = await hive_service.link_capacity_mbps_for_new_cell(req.name.strip())

    cell = HiveCell(
        name=req.name.strip(),
        is_queen=False,
        public_ip=pub_ip,
        wdtt_port=int(data.get("wdtt_port") or settings.VPN_SERVER_PORT),
        wg_port=int(data.get("wg_port") or settings.WG_PORT),
        wg_public_key=wg_key,
        api_url=api_url,
        max_clients=req.max_clients,
        link_capacity_mbps=link_cap,
        priority=req.priority,
        status="pending",
    )
    hive_service.store_cell_secret(cell, req.password)
    await hive_service.apply_agent_handshake_to_cell(cell, data)
    db.add(cell)
    await db.commit()
    await db.refresh(cell)
    online = await hive_service.count_online_on_cell(db, cell.id)
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    return hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)


@router.post("/cells/{cell_id}/probe")
async def probe_cell(
    cell_id: uuid.UUID,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    cell = await hive_service.get_cell_by_id(db, cell_id)
    if not cell:
        raise HTTPException(status_code=404, detail="Сота не найдена")
    if cell.is_queen:
        cell.last_seen_at = datetime.utcnow()
        cell.last_error = None
        await db.commit()
        online = await hive_service.count_online_on_cell(db, cell.id)
        assigned = await hive_service.count_assigned_on_cell(db, cell.id)
        return hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)
    if not cell.api_url:
        raise HTTPException(status_code=400, detail="У соты нет cell-agent")
    try:
        data = await hive_service.probe_cell_agent(cell)
        await hive_service.apply_agent_handshake_to_cell(cell, data)
        await db.commit()
        await db.refresh(cell)
    except ValueError as e:
        cell.last_error = str(e)[:500]
        cell.status = "error"
        await db.commit()
        push_incident(
            source="hive.probe",
            severity="error",
            cell_name=cell.name,
            cell_ip=cell.public_ip,
            message=f"Probe failed: {e}",
        )
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        cell.last_error = str(e)[:500]
        cell.status = "error"
        await db.commit()
        push_incident(
            source="hive.probe",
            severity="error",
            cell_name=cell.name,
            cell_ip=cell.public_ip,
            message=f"Probe failed: {e}",
        )
        raise HTTPException(status_code=502, detail=str(e)) from e
    online = await hive_service.count_online_on_cell(db, cell.id)
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    return hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)


@router.post("/cells/{cell_id}/egress-check")
async def egress_check_cell(
    cell_id: uuid.UUID,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    """Чистота выхода соты: гео/флаги IP, PTR, резолвер, ответы ИИ-доменов."""
    from app.services import ai_exit_node

    cell = await hive_service.get_cell_by_id(db, cell_id)
    if not cell:
        raise HTTPException(status_code=404, detail="Сота не найдена")
    if cell.is_queen:
        raise HTTPException(status_code=400, detail="Проверка выхода — для сот, не для Улья")
    try:
        return await ai_exit_node.fetch_cell_egress(cell)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"cell-agent недоступен: {e}") from e


@router.patch("/cells/{cell_id}/profiles")
async def update_profiles(
    cell_id: uuid.UUID,
    req: HiveProfilesUpdate,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    from app.services.hive_profiles import request_change
    cell = await hive_service.get_cell_by_id(db, cell_id)
    if not cell:
        raise HTTPException(404, "Сервер не найден")
    profile = await request_change(db, cell, ai=req.ai, gaming=req.gaming,
                                   expected_revision=req.expected_revision)
    return {"profiles": profile, "message": "Настройка профилей запущена"}


@router.patch("/cells/{cell_id}")
async def update_cell(
    cell_id: uuid.UUID,
    req: HiveCellUpdate,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    cell = await hive_service.get_cell_by_id(db, cell_id)
    if not cell:
        raise HTTPException(status_code=404, detail="Сота не найдена")
    if req.ai_exit is not None:
        if any(value is not None for name, value in req.model_dump().items() if name != 'ai_exit'):
            raise HTTPException(400, 'Меняйте профили отдельным запросом')
        from app.services.hive_profiles import request_change
        profile = await request_change(db, cell, ai=req.ai_exit, gaming=None, expected_revision=None)
        return {"profiles": profile, "message": "Настройка профилей запущена"}
    from app.services.hive_profiles import get_profile
    if (await get_profile(db, cell))['state'] == 'running':
        raise HTTPException(409, 'Дождитесь завершения настройки профилей сервера')
    if cell.is_queen and req.status == "offline":
        raise HTTPException(status_code=400, detail="Соту-Улей нельзя отключить")
    if req.name is not None:
        cell.name = req.name.strip()
    if req.max_clients is not None:
        cell.max_clients = req.max_clients
    if req.priority is not None:
        cell.priority = req.priority
    if req.status is not None:
        cell.status = req.status
    if req.accepts_wdtt is not None and not cell.is_queen:
        cell.accepts_wdtt = bool(req.accepts_wdtt)
    if req.admin_only is not None and not cell.is_queen:
        cell.admin_only = bool(req.admin_only)
    if req.wg_public_key is not None and not cell.is_queen:
        cell.wg_public_key = req.wg_public_key.strip()
    if req.public_ip is not None and not cell.is_queen:
        cell.public_ip = req.public_ip.strip()
    if req.link_capacity_mbps is not None and not cell.is_queen:
        cell.link_capacity_mbps = float(req.link_capacity_mbps) if req.link_capacity_mbps > 0 else None
    cell.updated_at = datetime.utcnow()
    await db.commit()
    await db.refresh(cell)
    online = await hive_service.count_online_on_cell(db, cell.id)
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    resp = hive_service.cell_to_response(cell, online_count=online, assigned_devices=assigned)
    return resp


@router.delete("/cells/{cell_id}")
async def delete_cell(
    cell_id: uuid.UUID,
    force: bool = Query(False, description="Удалить незавершённую или недоступную соту"),
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    cell = (await db.execute(
        select(HiveCell).where(HiveCell.id == cell_id).with_for_update()
    )).scalar_one_or_none()
    if not cell:
        raise HTTPException(status_code=404, detail="Сота не найдена")
    if cell.is_queen:
        raise HTTPException(status_code=400, detail="Соту-Улей нельзя удалить")

    from app.services.hive_profiles import get_profile
    if (await get_profile(db, cell))["state"] == "running":
        raise HTTPException(409, "Дождитесь завершения настройки профилей сервера")

    if force and cell.status not in _FORCE_DELETE_STATUSES:
        raise HTTPException(409, "Принудительное удаление доступно только для соты в настройке или с ошибкой")
    assigned = await hive_service.count_assigned_on_cell(db, cell.id)
    if assigned > 0:
        raise HTTPException(
            status_code=409,
            detail=f"На соте {assigned} устройств — сначала включите draining",
        )
    online = await hive_service.count_online_on_cell(db, cell.id)
    if online > 0:
        raise HTTPException(status_code=409, detail="На соте есть активные VPN-подключения")

    try:
        removed = await asyncio.to_thread(hive_provision_service.remove_cell_tunnel, str(cell_id))
    except Exception as exc:
        logger.warning("Hive: could not revoke tunnel access for %s: %s", cell_id, exc)
        raise HTTPException(503, "Не удалось отозвать доступ соты к Улью. Повторите удаление.") from exc
    try:
        await db.delete(cell)
        await db.commit()
    except Exception:
        await db.rollback()
        if removed:
            try:
                # A lost commit acknowledgement can mean the row was deleted.
                if await db.get(HiveCell, cell_id, populate_existing=True) is not None:
                    await asyncio.to_thread(hive_provision_service.allow_cell_tunnel, str(cell_id), removed)
            except Exception:
                logger.exception("Hive: could not restore tunnel access for %s after delete failure", cell_id)
        raise
    return {"ok": True, "message": "Сота удалена"}


@router.post("/cells/{cell_id}/upgrade-agent")
async def upgrade_cell_agent(
    cell_id: uuid.UUID,
    req: HiveCellSshRepair,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    """Обновить cell-agent на соте — SSH из запроса или сохранённый при подключении."""
    cell = await hive_service.get_cell_by_id(db, cell_id)
    if not cell:
        raise HTTPException(status_code=404, detail="Сота не найдена")
    if cell.is_queen:
        raise HTTPException(status_code=400, detail="Улей обновляется с деплоем backend")
    host = (cell.public_ip or "").strip()
    if not host:
        raise HTTPException(status_code=400, detail="У соты нет public_ip")

    pwd = (req.password or "").strip()
    if pwd:
        hive_service.store_ssh_password(cell, pwd)
    else:
        pwd = hive_service.resolve_ssh_password(cell)
    if not pwd:
        raise HTTPException(
            status_code=400,
            detail="SSH-пароль не сохранён — введите пароль (будет сохранён для следующих обновлений)",
        )

    try:
        await asyncio.to_thread(
            hive_provision_service.upgrade_cell_agent_via_ssh,
            host,
            pwd,
            link_capacity_mbps=float(cell.link_capacity_mbps or settings.HIVE_CELL_DEFAULT_LINK_CAPACITY_MBPS),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(status_code=502, detail=str(e)) from e
    await db.commit()
    return {"ok": True, "message": "cell-agent обновлён — обновите страницу через несколько секунд"}


@router.get("/summary")
async def hive_summary(
    _: bool = Depends(get_admin_credentials),
):
    async with AsyncSessionLocal() as db:
        # Сводка читает общий снимок. Опрос страницы не меняет политику сот.
        # Не звать list_cells_with_stats — это HTTP к сотам; CPU сот уже в /cells.
        rebalance = {"moved": 0, "blocked": 0, "hardware": 0, "returned": 0}
        extra = await hive_service.get_hive_summary_extra(db)
        cells_total = int(
            (await db.execute(select(func.count()).select_from(HiveCell))).scalar_one() or 0
        )
        cells_active = int(
            (
                await db.execute(
                    select(func.count()).select_from(HiveCell).where(HiveCell.status == "active")
                )
            ).scalar_one()
            or 0
        )
        return {
            "cells_total": cells_total,
            "cells_active": cells_active,
            "total_online_vpn": extra.get("total_online_vpn"),
            "total_online_all": extra.get("total_online_all"),
            **{key: value for key, value in extra.items() if key.startswith("online_")},
            "worker_cells": extra["worker_cells"],
            "queen_load": extra["queen_load"],
            "queen_accepting_vpn": extra["queen_accepting_vpn"],
            "cpu_threshold": extra["cpu_threshold"],
            "mem_threshold": extra["mem_threshold"],
            "bandwidth_threshold": extra["bandwidth_threshold"],
            "total_capacity_online": extra["total_capacity_online"],
            "all_cells_full": extra["all_cells_full"],
            "full_cells": extra["full_cells"],
            "rebalanced_moved": rebalance["moved"],
            "rebalanced_blocked": rebalance["blocked"],
            "rebalanced_hardware": rebalance.get("hardware", 0),
            "rebalanced_returned": rebalance.get("returned", 0),
            "queen_capacity": extra["queen_capacity"],
        }


@router.get("/incidents")
async def hive_incidents(
    limit: int = Query(200, ge=1, le=800),
    _: bool = Depends(get_admin_credentials),
):
    items = await list_incidents_persisted(limit)
    last_seen_at = await get_admin_incidents_seen_at()
    return {"items": items, "count": len(items), "last_seen_at": last_seen_at}


@router.post("/incidents/clear")
async def clear_hive_incidents(
    _: bool = Depends(get_admin_credentials),
):
    clear_incidents()
    await clear_persisted_incidents()
    return {"ok": True}


@router.post("/incidents/seen")
async def mark_hive_incidents_seen(
    _: bool = Depends(get_admin_credentials),
):
    seen_at = await mark_admin_incidents_seen()
    return {"ok": True, "seen_at": seen_at}


@router.get("/vpn-availability")
async def hive_vpn_availability(
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    """Сводка последних сетевых замеров с российских нод Check-Host."""
    from app.services.vpn_availability import list_checks

    return {"servers": await list_checks(db)}


@router.get("/availability")
async def hive_availability(
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
    status_only: bool = False,
):
    """Последний отчёт агента доступности: блокировки и готовые решения."""
    from app.services import availability_store

    state = await availability_store.availability_run_state(db)
    if status_only:
        return state
    report = await availability_store.load_latest_report()
    cfg = await availability_store.load_settings(db)
    if report:
        cfg["last_status"] = report.get("status") or cfg["last_status"]
    return {"report": report, "settings": cfg, **state}


@router.get("/availability/history")
async def hive_availability_history(
    limit: int = Query(30, ge=1, le=300),
    _: bool = Depends(get_admin_credentials),
):
    from app.services import availability_store

    return {"items": await availability_store.load_history(limit)}


@router.get("/availability/knowledge")
async def hive_availability_knowledge(
    _: bool = Depends(get_admin_credentials),
):
    """Справочник: как блокируют в РФ и что делать по каждому типу."""
    from ai.availability_knowledge import knowledge_to_dict

    return {"items": knowledge_to_dict()}


@router.post("/availability/run")
async def hive_availability_run(
    _: bool = Depends(get_admin_credentials),
):
    """Запустить проверку в фоне (пробы ~1–2 мин — не держим HTTP до конца)."""
    from app.services import availability_store
    request_id = await availability_store.request_refresh(manual=True)
    if request_id is None:
        raise HTTPException(status_code=409, detail="Проверка уже выполняется")
    return {"ok": True, "started": True, "running": True, "request_id": request_id}


@router.put("/availability/settings")
async def hive_availability_settings(
    req: HiveAvailabilitySettings,
    _: bool = Depends(get_admin_credentials),
    db: AsyncSession = Depends(get_db),
):
    from app.services import availability_store

    patch = {k: v for k, v in req.model_dump().items() if v is not None}
    cfg, queued = await availability_store.save_settings(db, patch)
    return {"ok": True, "settings": cfg, "refresh_queued": queued}
