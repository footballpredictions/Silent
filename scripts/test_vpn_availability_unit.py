"""Exercise the compact report against stored measurements and real admin auth."""

import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.hive import router
from app.core.security import create_access_token
from app.database import Base, get_db
from app.models import AdminSession, HiveCell
from app.services import availability_store


URL = "/api/admin/hive/vpn-availability"


def node(name, *, country="ru", ok=False, error="timeout"):
    return {"node": name, "country": country, "ok": ok, "error_kind": error}


class VpnAvailabilityTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        tables = [Base.metadata.tables[name] for name in ("hive_cells", "admin_trusted_devices", "admin_sessions")]
        async with self.engine.begin() as conn:
            await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=tables))
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router, prefix="/api")

        async def database():
            async with self.session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture")
        self.addAsyncCleanup(self.engine.dispose)
        self.addAsyncCleanup(self.client.aclose)
        jti = str(uuid.uuid4())
        self.headers = {"Authorization": f"Bearer {create_access_token('admin', jti=jti)}"}
        async with self.session() as db:
            db.add_all([
                HiveCell(name="Улей", public_ip="192.0.2.1", status="active", is_queen=True),
                HiveCell(name="Сота 3", public_ip="192.0.2.2", status="offline", wg_public_key="fixture", ai_exit=True),
                HiveCell(name="Сота 4", public_ip="192.0.2.3", status="active"),
                AdminSession(token_jti=jti, expires_at=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)),
            ])
            await db.commit()
        self.report = {"ts": datetime.now(timezone.utc).isoformat(), "targets": []}
        self.enterContext(patch.object(availability_store, "load_settings", return_value={"interval_sec": 300}))
        self.enterContext(patch.object(availability_store, "load_latest_report", return_value=self.report))

    def target(self, number, **channels):
        self.report["targets"].append({"host": f"192.0.2.{number}", "wdtt_port": 56000, "wg_port": 56001,
                                      "ru": {ch: {"nodes": nodes} for ch, nodes in channels.items()}})

    async def checks(self):
        response = await self.client.get(URL, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["servers"]

    async def test_read_is_admin_only(self):
        self.assertEqual((await self.client.get(URL)).status_code, 401)
        self.assertEqual((await self.client.post(URL, headers=self.headers, json={})).status_code, 405)

    async def test_real_success_and_repeated_failure_are_scoped(self):
        self.target(1, api_tls=[node("ru1", ok=True), node("ru2"), node("de1", country="de", ok=True)])
        self.target(2, agent_tcp=[node("ru1", ok=True)], ping=[node("ru1"), node("ru2")])
        self.target(3, agent_tcp=[node("ru1"), node("ru2", error="pending")], ping=[node("ru1", error="pending")])
        queen, ai, cell = await self.checks()
        self.assertEqual((queen["status"], queen["channel"], queen["passed"], queen["completed"]), ("available", "HTTPS API", 1, 2))
        self.assertEqual((ai["status"], ai["channel"], ai["completed"], ai["slot_label"]), ("failed", "ICMP", 2, "Сервер 4"))
        self.assertEqual((cell["status"], cell["channel"], cell["completed"]), ("failed", "Служебный TCP", 1))

    async def test_provider_errors_duplicates_and_foreign_success_are_inconclusive(self):
        self.target(1, api_tcp=[node("ru1", error="pending"), node("ru1", error="pending"), node("ru2", error="probe_error"),
                                node("ru3", error="not_accepted"), node("de1", country="de", ok=True)])
        self.assertEqual((await self.checks())[0]["status"], "unchecked")

    async def test_expired_or_superseded_measurement_is_unused(self):
        self.target(1, api_tls=[node("ru1", ok=True)])
        self.assertEqual((await self.checks())[0]["status"], "available")
        self.report["targets"][0]["wdtt_port"] = 12345
        self.assertEqual((await self.checks())[0]["status"], "unchecked")
        self.report["targets"][0]["wdtt_port"] = 56000
        self.report["ts"] = (datetime.now(timezone.utc) - timedelta(minutes=13)).isoformat()
        stale = (await self.checks())[0]
        self.assertEqual((stale["status"], stale["checked_at"]), ("unchecked", None))


if __name__ == "__main__":
    unittest.main()
