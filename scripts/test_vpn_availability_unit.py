"""Exercise the VPN probe and admin read APIs against a disposable SQL database."""

import hashlib
import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.hive import router
from app.api.vpn import router as vpn_router
from app.core.security import create_access_token
from app.database import Base, get_db
from app.models import AdminSession, AppSetting, HiveCell
from app.services.vpn_availability import AGENT_TOKEN_KEY


URL = "/api/admin/hive/vpn-availability"
AGENT = "/api/vpn/availability-agent"
AGENT_HEADERS = {"X-VPN-Availability-Token": "fixture-agent-token-only-for-tests"}


class VpnAvailabilityTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        tables = [Base.metadata.tables[name] for name in (
            "hive_cells", "app_settings", "admin_trusted_devices", "admin_sessions",
        )]
        async with self.engine.begin() as conn:
            await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=tables))
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.include_router(vpn_router, prefix="/api")

        async def database():
            async with self.session() as db:
                yield db

        app.dependency_overrides[get_db] = database
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://fixture")
        self.addAsyncCleanup(self.client.aclose)
        self.addAsyncCleanup(self.engine.dispose)
        jti = str(uuid.uuid4())
        self.headers = {"Authorization": f"Bearer {create_access_token('admin', jti=jti)}"}
        async with self.session() as db:
            self.queen = HiveCell(name="Улей", public_ip="192.0.2.1", status="active", is_queen=True)
            self.offline = HiveCell(name="Сота 3", public_ip="192.0.2.4", status="offline", wg_public_key="fixture-key")
            db.add_all([
                HiveCell(name="Сота 10", public_ip="192.0.2.3", status="active"),
                HiveCell(name="Сота 2", public_ip="192.0.2.2", status="draining"),
                HiveCell(name="Сота 4", public_ip="192.0.2.5", status="error"),
                self.offline,
                self.queen,
                AppSetting(key=AGENT_TOKEN_KEY, value=hashlib.sha256(
                    AGENT_HEADERS["X-VPN-Availability-Token"].encode()).hexdigest()),
                AdminSession(token_jti=jti, expires_at=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1)),
            ])
            await db.commit()

    async def checks(self):
        response = await self.client.get(URL, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["servers"]

    async def record(self, server, result):
        return await self.client.post(AGENT, headers=AGENT_HEADERS, json={
            "server_id": server["id"], "endpoint": server["endpoint"], "result": result,
        })

    async def targets(self):
        response = await self.client.get(AGENT, headers=AGENT_HEADERS)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["servers"]

    async def test_agent_and_admin_have_separate_credentials(self):
        body = {"server_id": str(self.queen.id), "endpoint": "fixture", "result": "available"}
        user = {"Authorization": f"Bearer {create_access_token(uuid.uuid4())}"}
        self.assertEqual((await self.client.get(URL)).status_code, 401)
        self.assertEqual((await self.client.get(URL, headers=user)).status_code, 403)
        self.assertEqual((await self.client.get(URL, headers=AGENT_HEADERS)).status_code, 401)
        self.assertEqual((await self.client.post(URL, headers=self.headers, json=body)).status_code, 405)
        for headers in ({}, self.headers, {"X-VPN-Availability-Token": "wrong"}):
            self.assertEqual((await self.client.get(AGENT, headers=headers)).status_code, 403)
            self.assertEqual((await self.client.post(AGENT, headers=headers, json=body)).status_code, 403)
        async with self.session() as db:
            await db.delete(await db.get(AppSetting, AGENT_TOKEN_KEY))
            await db.commit()
        self.assertEqual((await self.client.get(AGENT, headers=AGENT_HEADERS)).status_code, 403)

    async def test_current_inventory_and_both_check_results(self):
        servers = await self.checks()
        self.assertEqual([server["name"] for server in servers], ["Улей", "Сота 2", "Сота 3", "Сота 10"])
        self.assertEqual([server["slot_label"] for server in servers], ["Сервер 1", "Сервер 3", "Сервер 4", "Сервер 11"])
        self.assertTrue(all(server["status"] == "unchecked" and server["checked_at"] is None for server in servers))
        targets = await self.targets()
        self.assertEqual([item["slot"] for item in targets], ["server1", "server3", "server4", "server11"])
        for result in ("available", "failed"):
            response = await self.record(targets[0], result)
            self.assertEqual(response.status_code, 200, response.text)
            saved = response.json()["server"]
            self.assertEqual(saved["status"], result)
            self.assertIsNotNone(datetime.fromisoformat(saved["checked_at"]).utcoffset())
            self.assertEqual((await self.checks())[0], saved)
        self.assertEqual((await self.record(targets[0], "blocked")).status_code, 422)
        self.assertEqual((await self.record(targets[0], "unchecked")).status_code, 200)
        self.assertEqual((await self.checks())[0]["status"], "unchecked")
        offline = targets[2]
        saved = (await self.record(offline, "failed")).json()["server"]
        self.assertEqual((saved["status"], saved["slot_label"]), ("failed", "Сервер 4"))

    async def test_stale_and_future_results_expire(self):
        server = (await self.checks())[0]
        target = (await self.targets())[0]
        self.assertEqual((await self.record(target, "available")).status_code, 200)
        for minutes in (-31, 5):
            async with self.session() as db:
                setting = await db.get(AppSetting, f"vpn_availability_agent:{self.queen.id}")
                setting.updated_at = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=minutes)
                await db.commit()
            self.assertEqual((await self.checks())[0], server)

    async def test_changed_endpoint_rejects_old_result(self):
        server = (await self.targets())[0]
        self.assertEqual((await self.record(server, "available")).status_code, 200)
        async with self.session() as db:
            cell = await db.get(HiveCell, self.queen.id)
            cell.wdtt_port += 1
            await db.commit()
        current = (await self.checks())[0]
        latest = (await self.targets())[0]
        self.assertNotEqual(latest["endpoint"], server["endpoint"])
        self.assertEqual(current["status"], "unchecked")
        self.assertIsNone(current["checked_at"])
        self.assertEqual((await self.record(server, "failed")).status_code, 409)
        self.assertEqual((await self.record(latest, "failed")).status_code, 200)

    async def test_previous_manual_check_is_not_agent_evidence(self):
        target = (await self.targets())[0]
        async with self.session() as db:
            db.add(AppSetting(key=f"vpn_availability:{self.queen.id}",
                              value=f'{{"endpoint":"{target["endpoint"]}","result":"available"}}'))
            await db.commit()
        self.assertEqual((await self.checks())[0]["status"], "unchecked")


if __name__ == "__main__":
    unittest.main()
