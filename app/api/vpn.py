"""VPN configuration and connection API."""
import json
import secrets
from fastapi import APIRouter, Depends, HTTPException, Header, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from datetime import datetime

from app.database import get_db
from app.models import User, Device, AppSetting
from app.schemas.vpn import (
    DeviceRegisterRequest,
    BootstrapConfigRequest,
    VpnConfigResponse,
    ConnectRequest,
    DisconnectRequest,
    AppExclusionRequest,
    ThemeResponse,
    SyncStateResponse,
    HashRefreshRequest,
    HashFailureReportRequest,
    ReachabilityReportRequest,
    InternalOnlineRequest,
    InternalAccessRequest,
    InternalOnlineResponse,
    ThreatFilterMetaRequest,
    VpsCleanupMetaRequest,
    VpsCleanupRunRequest,
    PreferredServerRequest,
    VpnServersResponse,
    VpnServerInfo,
)
from app.core.deps import get_verified_user
from app.services.device_owned_hashes import client_uses_device_hashes
from app.services.vpn_service import (
    register_device,
    register_bootstrap_device,
    build_vpn_config_for_user,
    get_active_vk_hashes,
    get_bootstrap_hashes_for_user,
    count_connected_sessions,
    clear_stale_online_status,
    set_device_online,
    mark_client_disconnect_latch,
    touch_user_last_seen,
    set_device_preferred_server,
    list_manual_vpn_servers,
)
from app.services.subscription_service import (
    user_has_active_subscription,
    ensure_trial_subscription,
    require_active_subscription,
    is_user_admin,
    max_devices_for_user,
)
from app.services.theme_settings import load_theme
from app.config import settings

router = APIRouter(prefix="/vpn", tags=["vpn"])


@router.get("/routing-policy")
async def get_routing_policy(profile: str | None = None, db: AsyncSession = Depends(get_db)):
    """Non-secret shared policy; also available through cell public failover."""
    from app.services.routing_policy import client_policy, load_policy
    policy = await load_policy(db)
    if profile is None:
        return client_policy(policy)
    if profile == "unified":
        return client_policy(policy, profile)
    if profile != 'catalog-test':
        raise HTTPException(status_code=400, detail='Unknown routing profile')
    if policy.get("catalog_imported"):
        return client_policy(policy, profile)
    from app.services.whitelist_catalog import load_catalog
    from app.services.whitelist_test_policy import build_catalog_test_policy
    try:
        return build_catalog_test_policy(load_catalog(), policy)
    except (ValueError, KeyError, TypeError, OSError):
        raise HTTPException(status_code=503, detail='Test catalog temporarily unavailable')


def _olcrtc_disabled_payload() -> dict:
    return {
        "enabled": False,
        "crypto_key": "",
        "socks_host": "127.0.0.1",
        "socks_port": 8808,
        "assigned_slot": "",
        "device_type": "",
        "pool_denied": True,
        "pool_denied_detail": "olcrtc disabled",
        "providers": {},
        "session_mode": False,
    }


def _request_app_version(request: Request, query: str | None = None) -> str:
    q = (query or "").strip()
    if q:
        return q
    return (request.headers.get("x-app-version") or "").strip()


@router.post("/bootstrap-config", response_model=VpnConfigResponse)
async def bootstrap_config(req: BootstrapConfigRequest, db: AsyncSession = Depends(get_db)):
    """Pre-login VPN — reach backend through VK TURN with bootstrap hash only."""
    await clear_stale_online_status(db)
    try:
        return await register_bootstrap_device(
            db,
            bootstrap_hash=req.bootstrap_hash,
            device_fingerprint=req.device_fingerprint,
            device_type=req.device_type,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/device/register", response_model=VpnConfigResponse)
async def device_register(
    req: DeviceRegisterRequest,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    await clear_stale_online_status(db)
    await ensure_trial_subscription(db, user)
    await require_active_subscription(user, db)
    has_sub = await user_has_active_subscription(user, db)
    try:
        if req.bootstrap_hash:
            from app.services.user_hash_service import (
                set_user_bootstrap_hash,
                cleanup_bootstrap_devices,
            )

            await set_user_bootstrap_hash(db, user, req.bootstrap_hash)
            await cleanup_bootstrap_devices(db, req.device_fingerprint)

        await register_device(
            db,
            user,
            device_name=req.device_name,
            device_type=req.device_type,
            device_fingerprint=req.device_fingerprint,
            wg_public_key=req.wg_public_key,
            preferred_server=req.preferred_server,
        )
        result = await db.execute(
            select(Device).where(
                Device.user_id == user.id,
                Device.device_fingerprint == req.device_fingerprint,
                Device.is_active == True,
            )
        )
        device = result.scalar_one_or_none()
        if not device:
            raise HTTPException(status_code=500, detail="Не удалось создать устройство")
        await _ensure_config_hashes(
            db,
            user.id,
            legacy_prepare=bool(req.bootstrap_hash),
            skip_wait=client_uses_device_hashes(request.headers),
        )
        return await build_vpn_config_for_user(
            db, device, user, has_sub, app_version=_request_app_version(request)
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


async def _ensure_config_hashes(
    db, user_id, *, legacy_prepare: bool = True, skip_wait: bool = False,
) -> None:
    from app.services import vk_hash_reserve
    from app.services.user_hash_service import count_active_server_hashes, ensure_user_server_hashes
    from app.services.vk_agent_runtime import role_enabled

    if skip_wait:
        return
    if not await role_enabled(db, "issuer"):
        return
    reserve_enabled = await vk_hash_reserve.enabled(db)
    if legacy_prepare or reserve_enabled:
        await ensure_user_server_hashes(db, user_id, ready_only=True)
    if (reserve_enabled and not await count_active_server_hashes(db, user_id)
            and await role_enabled(db, "issuer")):
        raise HTTPException(status_code=503, detail="VPN-хеши ещё готовятся. Попробуйте подключиться через 30 секунд.",
                            headers={"Retry-After": "30"})


@router.get("/config", response_model=VpnConfigResponse)
async def get_config(
    fingerprint: str,
    request: Request,
    preferred_server: str | None = None,
    app_version: str = "",
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Device).where(
            Device.user_id == user.id,
            Device.device_fingerprint == fingerprint,
            Device.is_active == True,
        )
    )
    device = result.scalar_one_or_none()
    if not device:
        raise HTTPException(status_code=404, detail="Сессия устройства не найдена. Войдите снова.")
    await ensure_trial_subscription(db, user)
    await require_active_subscription(user, db)
    has_sub = await user_has_active_subscription(user, db)
    await _ensure_config_hashes(db, user.id, skip_wait=client_uses_device_hashes(request.headers))
    ver = _request_app_version(request, app_version)
    return await build_vpn_config_for_user(
        db, device, user, has_sub, preferred_server, app_version=ver
    )


@router.get("/config-preview", response_model=VpnConfigResponse)
async def preview_vpn_config(
    fingerprint: str,
    preferred_server: str,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Read an existing connection profile without changing the device or creating a trial."""
    from app.services.subscription_service import get_display_subscription, user_in_test_mode

    result = await db.execute(select(Device).where(
        Device.user_id == user.id, Device.device_fingerprint == fingerprint, Device.is_active.is_(True),
    ))
    device = result.scalar_one_or_none()
    if not device:
        raise HTTPException(status_code=404, detail="Сессия устройства не найдена.")
    if not (is_user_admin(user) or await user_in_test_mode(user, db)
            or await get_display_subscription(db, user, in_test_mode=False)):
        raise HTTPException(status_code=402, detail="Нет действующей подписки.")
    return await build_vpn_config_for_user(
        db, device, user, True, preferred_server, app_version=_request_app_version(request), prefetch=True,
    )


@router.get("/hashes")
async def get_vk_hashes(
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """VK TURN hashes for user: bootstrap + up to 4 server slots."""
    from app.services.user_hash_service import get_vpn_hashes_for_user, get_hash_items_for_user

    hashes = await get_vpn_hashes_for_user(db, user)
    if not hashes:
        raise HTTPException(
            status_code=503,
            detail="Хеш не задан. Введите хеш звонка VK на экране входа.",
        )
    boot = (user.bootstrap_hash or hashes[0]).strip()
    items = await get_hash_items_for_user(db, user)
    return {
        "hashes": hashes,
        "bootstrap_hash": boot,
        "mode": "full" if any(i["source"] == "server" and i["is_active"] for i in items) else "bootstrap",
        "items": items,
    }


@router.post("/hashes/request-refresh")
async def request_hash_refresh(
    req: HashRefreshRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Client requests new server hashes when only bootstrap remains."""
    from app.services.user_hash_service import request_hash_refresh as do_refresh

    ok, message = await do_refresh(db, user)
    if not ok:
        raise HTTPException(status_code=400, detail=message)
    from app.services.user_hash_service import get_vpn_hashes_for_user

    hashes = await get_vpn_hashes_for_user(db, user)
    return {"ok": True, "message": message, "hashes": hashes}


@router.post("/hashes/report-failure")
async def report_hash_failure(
    req: HashFailureReportRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Client reports hash/tunnel failure from libclient (until AI agent monitor runs)."""
    from app.services.user_hash_service import report_hash_failure as do_report

    ok, detail = await do_report(
        db,
        user,
        hash_hint=req.hash,
        error_type=(req.error_type or "unknown").strip()[:64],
        message=(req.message or "")[:500],
    )
    if not ok:
        raise HTTPException(status_code=404, detail=detail)
    return {"ok": True, "detail": detail}


@router.get("/servers", response_model=VpnServersResponse)
async def get_vpn_servers(
    fingerprint: str,
    request: Request,
    app_version: str = "",
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    from app.services.vpn_service import ensure_device_server_allowed

    ver = _request_app_version(request, app_version)
    result = await db.execute(
        select(Device).where(
            Device.user_id == user.id,
            Device.device_fingerprint == fingerprint,
            Device.is_active == True,
        )
    )
    device = result.scalar_one_or_none()
    selected = "server1"
    if device:
        selected, _cell = await ensure_device_server_allowed(
            db, device, user, app_version=ver
        )
    admin = is_user_admin(user)
    servers = await list_manual_vpn_servers(db, include_admin_only=admin, app_version=ver)
    return VpnServersResponse(
        selected_server=selected,
        servers=[VpnServerInfo(**item) for item in servers],
    )


@router.post("/servers/select", response_model=VpnServersResponse)
async def select_vpn_server(
    req: PreferredServerRequest,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    ver = (_request_app_version(request) or (req.app_version or "").strip())
    admin = is_user_admin(user)
    device = await set_device_preferred_server(
        db,
        user.id,
        req.device_fingerprint,
        req.preferred_server,
        is_admin=admin,
        app_version=ver,
    )
    if not device:
        raise HTTPException(status_code=404, detail="Сессия устройства не найдена. Войдите снова.")
    servers = await list_manual_vpn_servers(db, include_admin_only=admin, app_version=ver)
    return VpnServersResponse(
        selected_server=getattr(device, "preferred_server", None) or "server1",
        servers=[VpnServerInfo(**item) for item in servers],
    )


@router.get("/olcrtc-config")
async def get_olcrtc_config(
    device_type: str = "",
    fingerprint: str = "",
    provider: str = "",
    db: AsyncSession = Depends(get_db),
):
    return _olcrtc_disabled_payload()


@router.get("/olcrtc2-config")
async def get_olcrtc2_config(
    device_type: str = "",
    fingerprint: str = "",
    provider: str = "",
    db: AsyncSession = Depends(get_db),
):
    return _olcrtc_disabled_payload()


class Olcrtc2HeartbeatBody(BaseModel):
    room_db_id: str = ""
    fingerprint: str = ""
    provider: str = ""
    device_type: str = ""
    online: bool = True


@router.post("/olcrtc2-heartbeat")
async def post_olcrtc2_heartbeat(
    body: Olcrtc2HeartbeatBody,
    db: AsyncSession = Depends(get_db),
):
    return {"ok": True, "disabled": True}


class Olcrtc2RoomFailureBody(BaseModel):
    room_db_id: str = ""
    fingerprint: str = ""
    provider: str = ""
    device_type: str = ""
    detail: str = ""


@router.post("/olcrtc2-room-failure")
async def post_olcrtc2_room_failure(
    body: Olcrtc2RoomFailureBody,
    db: AsyncSession = Depends(get_db),
):
    return {"ok": True, "disabled": True}


class OlcrtcHeartbeatBody(BaseModel):
    room_db_id: str = ""
    fingerprint: str = ""
    provider: str = ""
    device_type: str = ""
    online: bool = True


@router.post("/olcrtc-heartbeat")
async def post_olcrtc_heartbeat(
    body: OlcrtcHeartbeatBody,
    db: AsyncSession = Depends(get_db),
):
    return {"ok": True, "disabled": True}


class OlcrtcRoomFailureBody(BaseModel):
    room_db_id: str = ""
    fingerprint: str = ""
    provider: str = ""
    device_type: str = ""
    detail: str = ""


@router.post("/olcrtc-room-failure")
async def post_olcrtc_room_failure(
    body: OlcrtcRoomFailureBody,
    db: AsyncSession = Depends(get_db),
):
    return {"ok": True, "disabled": True}


@router.post("/connect")
async def connect(
    req: ConnectRequest,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Device).where(
            Device.user_id == user.id,
            Device.device_fingerprint == req.device_fingerprint,
            Device.is_active == True,
        )
    )
    device = result.scalar_one_or_none()
    if not device:
        raise HTTPException(status_code=404, detail="Сессия устройства не найдена. Войдите снова.")

    await ensure_trial_subscription(db, user)
    await require_active_subscription(user, db)

    from app.services.user_hash_service import ensure_user_server_hashes

    await ensure_user_server_hashes(db, user.id, ready_only=True)

    if not device.is_connected:
        connected = await count_connected_sessions(db, user.id)
        limit = await max_devices_for_user(db, user)
        if limit > 0 and connected >= limit:
            raise HTTPException(
                status_code=403,
                detail=f"Достигнут лимит {limit} одновременных подключений VPN.",
            )

    ver = _request_app_version(request)
    from app.services import hive_service as _hive
    if req.preferred_server:
        try:
            await set_device_preferred_server(
                db,
                user.id,
                req.device_fingerprint,
                req.preferred_server,
                is_admin=is_user_admin(user),
                app_version=ver,
            )
            await db.refresh(device)
        except HTTPException as e:
            if e.status_code != 403:
                raise
            await _hive.apply_manual_server_cell(
                db,
                device,
                commit=False,
                is_admin=is_user_admin(user),
                app_version=ver,
            )
    else:
        await _hive.apply_manual_server_cell(
            db,
            device,
            commit=False,
            is_admin=is_user_admin(user),
            app_version=ver,
        )

    device.is_connected = True
    device.last_connected = datetime.utcnow()
    device.last_ip = req.last_ip
    await touch_user_last_seen(db, user, commit=False)
    await db.commit()
    from app.services.peak_online import record_online_peak

    await record_online_peak(db)
    return {"status": "connected", "mode": "full" if await user_has_active_subscription(user, db) else "bootstrap",
            "selected_server": device.preferred_server}


@router.post("/disconnect")
async def disconnect(
    req: DisconnectRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """VPN off — session stays active until logout."""
    result = await db.execute(
        select(Device).where(
            Device.user_id == user.id,
            Device.device_fingerprint == req.device_fingerprint,
            Device.is_active == True,
        )
    )
    device = result.scalar_one_or_none()
    if device:
        try:
            from app.services.vpn_kick import remember_device_live_peer

            await remember_device_live_peer(db, device)
        except Exception:
            pass
        device.is_connected = False
        await db.commit()
        mark_client_disconnect_latch(str(device.id), device.device_fingerprint or "")
    return {"status": "disconnected"}


@router.post("/internal/online", response_model=InternalOnlineResponse)
async def internal_online(
    req: InternalOnlineRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    x_hive_cell_id: str = Header(default="", alias="X-Hive-Cell-Id"),
    db: AsyncSession = Depends(get_db),
):
    """Server-to-server online report from wdtt-server (no client JWT).

    wdtt-server pushes online=true on connect / keepalive and online=false on drop.
    Response includes subscription_active / vpn_allowed — wdtt-server may drop the
    session when vpn_allowed=false (same channel as online status, no client HTTP).
    """
    secret = (settings.INTERNAL_API_SECRET or "").strip()
    if not secret or not secrets.compare_digest(x_internal_secret, secret):
        raise HTTPException(status_code=403, detail="forbidden")
    await clear_stale_online_status(db)
    cell_uuid = None
    if x_hive_cell_id.strip():
        import uuid as _uuid

        try:
            cell_uuid = _uuid.UUID(x_hive_cell_id.strip())
        except (ValueError, TypeError):
            cell_uuid = None
    result = await set_device_online(db, req.device_id.strip(), bool(req.online), cell_id=cell_uuid)
    if cell_uuid is not None:
        from app.services import hive_service

        cell = await hive_service.get_cell_by_id(db, cell_uuid)
        if cell:
            await hive_service.refresh_cell_load(db, cell)
            await db.commit()
    return InternalOnlineResponse(**result)


@router.post("/internal/access", response_model=InternalOnlineResponse)
async def internal_access(
    req: InternalAccessRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """GETCONF gate: vpn_allowed without marking the device online."""
    _require_internal_secret(x_internal_secret)
    from app.services.vpn_service import lookup_device_vpn_access

    result = await lookup_device_vpn_access(db, req.device_id.strip())
    return InternalOnlineResponse(**result)


@router.post("/internal/payment-vpn-lease", include_in_schema=False)
async def authorize_payment_vpn_lease(
    req: InternalAccessRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    _require_internal_secret(x_internal_secret)
    from app.services import payment_vpn_lease

    lease = await payment_vpn_lease.authorize(db, req.device_id) if settings.PAYMENT_VPN_LEASE_ENABLED else None
    if lease is None:
        raise HTTPException(403, "Payment VPN lease unavailable")
    return lease


def _require_internal_secret(x_internal_secret: str) -> None:
    secret = (settings.INTERNAL_API_SECRET or "").strip()
    if not secret or not secrets.compare_digest(x_internal_secret, secret):
        raise HTTPException(status_code=403, detail="forbidden")


@router.get("/internal/threat-filter")
async def internal_threat_filter_status(
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Host sync: is threat DNS filter enabled (for iptables DNAT)."""
    _require_internal_secret(x_internal_secret)
    from app.services.threat_filter_settings import is_threat_filter_enabled

    return {"enabled": await is_threat_filter_enabled(db)}


@router.post("/internal/threat-filter/meta")
async def internal_threat_filter_meta(
    req: ThreatFilterMetaRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Host updater reports HaGeZi list size / timestamp after download."""
    _require_internal_secret(x_internal_secret)
    from app.services.threat_filter_settings import update_threat_filter_meta

    return await update_threat_filter_meta(
        db,
        domains_count=req.domains_count,
        list_updated_at=req.list_updated_at or "",
    )


@router.get("/internal/vps-cleanup")
async def internal_vps_cleanup_config(
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Host cleaner polls schedule/enabled/run_now."""
    _require_internal_secret(x_internal_secret)
    from app.services.vps_cleanup_settings import get_vps_cleanup_host_payload

    return await get_vps_cleanup_host_payload(db)


@router.post("/internal/vps-cleanup/meta")
async def internal_vps_cleanup_meta(
    req: VpsCleanupMetaRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    """Host cleaner reports last run; clears run_now."""
    _require_internal_secret(x_internal_secret)
    from app.services.vps_cleanup_settings import update_vps_cleanup_meta

    return await update_vps_cleanup_meta(db, summary=req.summary or "", clear_run_now=True,
        run_id=req.run_id, status=req.status, result=req.result, error=req.error)


@router.post("/internal/vps-cleanup/claim")
async def internal_vps_cleanup_claim(
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    _require_internal_secret(x_internal_secret)
    from app.services.vps_cleanup_settings import claim_vps_cleanup
    return await claim_vps_cleanup(db)


@router.post("/internal/vps-cleanup/inactive-users")
async def internal_vps_cleanup_users(
    req: VpsCleanupRunRequest,
    x_internal_secret: str = Header(default="", alias="X-Internal-Secret"),
    db: AsyncSession = Depends(get_db),
):
    _require_internal_secret(x_internal_secret)
    from app.services.vps_cleanup_settings import cleanup_inactive_users_for_job
    return await cleanup_inactive_users_for_job(db, req.run_id)


@router.post("/exclusions")
async def set_exclusions(
    req: AppExclusionRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Device).where(Device.id == req.device_id, Device.user_id == user.id)
    )
    device = result.scalar_one_or_none()
    if not device:
        raise HTTPException(status_code=404, detail="Устройство не найдено")

    key = f"exclusions_{device.id}"
    result = await db.execute(select(AppSetting).where(AppSetting.key == key))
    setting = result.scalar_one_or_none()
    data = json.dumps({"mode": req.mode, "packages": req.packages})
    if setting:
        setting.value = data
    else:
        db.add(AppSetting(key=key, value=data))
    await db.commit()
    return {"message": "Исключения сохранены"}


@router.get("/exclusions/{device_id}")
async def get_exclusions(
    device_id: str,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(AppSetting).where(AppSetting.key == f"exclusions_{device_id}")
    )
    setting = result.scalar_one_or_none()
    if not setting:
        return {"mode": "blacklist", "packages": []}
    return json.loads(setting.value)


@router.get("/sync-state", response_model=SyncStateResponse)
async def get_sync_state(
    hashes_since: int = 0,
    theme_since: int = 0,
    profile_since: int = 0,
    since: int = 0,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Revision check for hashes, theme, profile — per-section since."""
    from app.services.config_sync_service import build_sync_state

    hs = max(0, hashes_since)
    ts = max(0, theme_since)
    ps = max(0, profile_since)
    if since > 0 and hs == 0 and ts == 0 and ps == 0:
        hs = ts = ps = since
    return await build_sync_state(
        db,
        user,
        hashes_since=hs,
        theme_since=ts,
        profile_since=ps,
    )


@router.get("/theme", response_model=ThemeResponse)
async def get_theme(db: AsyncSession = Depends(get_db)):
    """Public endpoint — clients fetch UI theme from backend."""
    return await load_theme(db, persist_migration=True)


@router.get("/hive-meta")
async def get_hive_meta(db: AsyncSession = Depends(get_db)):
    """Публично: Улей + standby-соты для failover клиентов."""
    from app.services.hive_standby import hive_meta

    return await hive_meta(db)


@router.post("/reachability-report")
async def report_reachability(
    req: ReachabilityReportRequest,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Клиент сообщает, на какой стадии не удалось подключиться.

    Единственный источник данных о доступности с точки зрения абонента в РФ:
    внешние пробы видят только датацентры. Эндпоинт добавочный — клиенты
    1.0.160/1.0.161 его не вызывают и продолжают работать без изменений.
    """
    from app.services.availability_store import record_client_report
    from app.services.rate_limiter import check_ip_rate_limit

    if await check_ip_rate_limit(request, "reachability", 30, 300):
        return {"ok": True, "accepted": False, "detail": "too many reports"}

    accepted = await record_client_report(
        db,
        stage=req.stage,
        transport=req.transport or "",
        network_type=req.network_type or "",
        carrier=req.carrier or "",
        server_slot=req.server_slot or "",
        tunnel_uptime_sec=req.tunnel_uptime_sec,
        platform=req.platform or "",
        app_version=req.app_version or "",
        detail=req.detail or "",
        age_sec=req.age_sec,
    )
    if not accepted:
        return {"ok": True, "accepted": False, "detail": "stale report"}
    return {"ok": True, "accepted": True}


