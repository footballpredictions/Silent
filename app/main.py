"""Silent VPN Backend — FastAPI application entry point."""
import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse
import os

from app.config import settings
from app.database import engine
from app.schema_migrations import require_current

logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await require_current(engine)
    from app.services.hive_incidents import load_persisted_incidents

    await load_persisted_incidents()

    # Фоновые агенты — только в одном воркере (uvicorn --workers N поднимает
    # lifespan в каждом, без лидера агенты дублируются).
    # Импорты изолированы: сбой одного модуля НЕ должен валить весь API (502).
    agents_task = None
    try:
        from ai.release_build_scheduler import scheduler_loop as release_build_loop
        from app.services.agent_leader import start_when_leader
        from app.services.hive_capacity import capacity_sampler_loop
        from app.services.hive_rebalance_loop import hive_rebalance_loop
        from app.services.hive_cell_maintenance_loop import hive_cell_maintenance_loop
        from app.services.proxy_health_loop import proxy_health_loop
        from app.services.hive_profiles import recovery_loop as node_profile_recovery_loop

        # Хеши создаёт приложение. Основной и проверяющий агенты не запускаем:
        # они только ходят в VK и не держат сессии WireGuard.
        agent_specs: list = [
            ("release_build_scheduler", release_build_loop),
            ("hive_capacity_sampler", capacity_sampler_loop),
            ("hive_rebalance", hive_rebalance_loop),
            ("hive_cell_maintenance", hive_cell_maintenance_loop),
            ("proxy_health", proxy_health_loop),
            ("node_profile_recovery", node_profile_recovery_loop),
        ]
        # Диагностический агент подключаем отдельно: его импорт не должен лишать
        # прод остальных агентов (VK, балансировка, обслуживание сот).
        try:
            from ai.availability_agent import availability_loop

            agent_specs.append(("availability_watchdog", availability_loop))
        except Exception as e:
            logger.error("availability agent skipped (остальные агенты работают): %s", e)
        # VK-only mode: all olcrtc background agents are disabled.

        agents_task = start_when_leader("silent_background_agents", agent_specs)
    except Exception as e:
        logger.error("background agents failed to start (API still up): %s", e)

    # На каждом uvicorn-воркере: IP доверенных админ-устройств не пишем в security-инциденты
    trusted_ips_task = None
    try:
        from app.services.hive_incidents import (
            refresh_trusted_admin_ips_from_db,
            trusted_admin_ips_refresh_loop,
        )

        await refresh_trusted_admin_ips_from_db()
        trusted_ips_task = asyncio.create_task(trusted_admin_ips_refresh_loop())
    except Exception as e:
        logger.warning("trusted admin IPs refresh skipped: %s", e)

    try:
        yield
    finally:
        tasks = [t for t in (trusted_ips_task, agents_task) if t is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await engine.dispose()
        logger.info("Shutdown complete")


app = FastAPI(
    title="Silent VPN API",
    version=settings.APP_VERSION,
    docs_url="/api/docs" if settings.DEBUG else None,
    redoc_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Admin UI/API: ADMIN_PUBLIC_HOST (nip.io) or tunnel gateway 10.66.66.1
from app.middleware.admin_host_guard import AdminHostGuardMiddleware

app.add_middleware(AdminHostGuardMiddleware)

# API routers
from app.api.auth import router as auth_router
from app.api.vk_auth import router as vk_auth_router
from app.api.users import router as users_router
from app.api.vpn import router as vpn_router
from app.api.payments import router as payments_router
from app.api.admin import router as admin_router
from app.api.hive import router as hive_router
from app.api.proxy import router as proxy_router
from app.api.updates import router as updates_router
from app.services import update_service

app.include_router(auth_router, prefix="/api")
app.include_router(vk_auth_router, prefix="/api")
app.include_router(users_router, prefix="/api")
app.include_router(vpn_router, prefix="/api")
app.include_router(payments_router, prefix="/api")
app.include_router(admin_router, prefix="/api")
app.include_router(hive_router, prefix="/api")
app.include_router(proxy_router, prefix="/api")
app.include_router(updates_router, prefix="/api")


@app.get("/health")
@app.get("/api/health")
async def health():
    return {"status": "ok", "version": settings.APP_VERSION}


@app.get("/r/{code}", include_in_schema=False)
async def referral_open(code: str):
    """Ссылка приглашения на Улье. Открывает приложение, код уже в адресе."""
    import re

    from app.services.referral_service import referral_open_page

    if not re.fullmatch(r"[A-Za-z0-9]{4,32}", code):
        raise HTTPException(status_code=404, detail="Not Found")
    return HTMLResponse(referral_open_page(code.upper()))


@app.api_route(
    "/api/{_api_path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    include_in_schema=False,
)
async def api_unmatched(_api_path: str):
    """Неизвестный API — 404, а не 405 от SPA catch-all."""
    raise HTTPException(status_code=404, detail="API endpoint not found")


# Legacy OAuth landing (GET/POST) — иначе POST даёт 405
_vk_oauth_html = os.path.join(os.path.dirname(__file__), "..", "static", "vk-agent-oauth.html")


@app.api_route("/static/vk-agent-oauth.html", methods=["GET", "POST"], include_in_schema=False)
async def vk_agent_oauth_landing():
    if os.path.isfile(_vk_oauth_html):
        return FileResponse(_vk_oauth_html, media_type="text/html")
    raise HTTPException(status_code=404, detail="Not Found")


# Static files (logo, etc.)
static_dir = os.path.join(os.path.dirname(__file__), "..", "static")
os.makedirs(static_dir, exist_ok=True)
app.mount("/static", StaticFiles(directory=static_dir), name="static")

# Client app updates (PC installer, Android APK)
update_service.ensure_dirs()
update_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "update"))
app.mount("/update", StaticFiles(directory=update_dir), name="updates")

# Admin UI SPA — index.html fallback for client-side routes (/dashboard, /users, …)
admin_ui_dist = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "admin-ui", "dist"))
admin_ui_index = os.path.join(admin_ui_dist, "index.html")

if os.path.isfile(admin_ui_index):
    from html.parser import HTMLParser

    admin_entry_headers = {"Cache-Control": "no-store", "Pragma": "no-cache", "Expires": "0"}

    def admin_entry_response():
        # A cached HTML entry keeps pointing at an old, still-valid hashed bundle.
        return FileResponse(admin_ui_index, media_type="text/html", headers=admin_entry_headers)

    class AdminEntryAssets(HTMLParser):
        def __init__(self):
            super().__init__()
            self.assets: set[str] = set()

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            url = None
            if tag == "script" and attrs.get("type") == "module":
                url = attrs.get("src")
            elif tag == "link" and attrs.get("rel") in ("stylesheet", "modulepreload"):
                url = attrs.get("href")
            if url and url.startswith("/assets/"):
                self.assets.add(url)

    assets_dir = os.path.join(admin_ui_dist, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", StaticFiles(directory=assets_dir), name="admin-assets")

    @app.get("/")
    async def serve_admin_root():
        return admin_entry_response()

    @app.get("/admin-ui-version.json", include_in_schema=False)
    def serve_admin_version():
        import hashlib
        from fastapi.responses import JSONResponse

        parser = AdminEntryAssets()
        with open(admin_ui_index, encoding="utf-8") as entry:
            parser.feed(entry.read())
        assets = sorted(parser.assets)
        version = hashlib.sha256("\n".join(assets).encode()).hexdigest()
        return JSONResponse({"version": version, "assets": assets}, headers=admin_entry_headers)

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_admin_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        candidate = os.path.normpath(os.path.join(admin_ui_dist, full_path))
        if not candidate.startswith(admin_ui_dist):
            raise HTTPException(status_code=404, detail="Not Found")
        if os.path.isfile(candidate):
            if candidate == admin_ui_index:
                return admin_entry_response()
            return FileResponse(candidate)
        return admin_entry_response()
else:
    logger.warning(
        "Admin UI not found at %s — build: cd admin-ui && npm install && npm run build",
        admin_ui_dist,
    )
