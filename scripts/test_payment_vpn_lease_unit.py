"""Exercise the complete local API contract without a payment provider or VPN host."""

import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.payments import router as payments_router
from app.api.vpn import router as vpn_router
from app.config import settings
from app.core.deps import get_verified_user
from app.database import Base, get_db
from app.models import User
from app.services import payment_vpn_lease


class LeaseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with self.engine.begin() as conn:
            await conn.run_sync(lambda sync: Base.metadata.create_all(sync, tables=[
                Base.metadata.tables[name] for name in ("users", "app_settings")
            ]))
        self.session = async_sessionmaker(self.engine, expire_on_commit=False)
        async with self.session() as db:
            self.user = User(email="lease@example.org", password_hash="local-test", is_verified=True)
            db.add(self.user)
            await db.commit()
        app = FastAPI()
        app.include_router(payments_router, prefix="/api")
        app.include_router(vpn_router, prefix="/api")

        async def db_override():
            async with self.session() as db:
                yield db

        app.dependency_overrides[get_db] = db_override
        app.dependency_overrides[get_verified_user] = lambda: self.user
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local")
        self.addAsyncCleanup(self.engine.dispose)
        self.addAsyncCleanup(self.client.aclose)
        self.addCleanup(patch.stopall)
        patch.object(settings, "PAYMENT_VPN_LEASE_ENABLED", True).start()
        patch.object(settings, "INTERNAL_API_SECRET", "local-only-secret").start()
        self.now = 10_000
        patch.object(payment_vpn_lease, "time", unittest.mock.Mock(time=lambda: self.now)).start()

    async def issue(self, fingerprint="phone-a", resume=False):
        return await self.client.post("/api/payments/vpn-lease", json={
            "device_fingerprint": fingerprint, "resume_only": resume,
        })

    async def authorize(self, ref, authenticated=True, path="payment-vpn-lease"):
        headers = {"X-Internal-Secret": "local-only-secret"} if authenticated else {}
        return await self.client.post(f"/api/vpn/internal/{path}", json={"device_id": ref}, headers=headers)

    async def test_nodes_share_the_original_expiration_and_cannot_reopen_after_it(self):
        first = await self.issue()
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers["cache-control"], "no-store")
        ref = first.json()["device_ref"]
        self.assertEqual(first.json()["remaining_seconds"], 120)
        first_node = await self.authorize(ref)
        self.assertEqual(first_node.json()["expires_at"], 10_120)
        self.now += 75
        retry = await self.issue(resume=True)
        self.assertEqual(retry.json(), {"device_ref": ref, "remaining_seconds": 45})
        second_node = await self.authorize(ref)
        self.assertEqual(second_node.json(), first_node.json())
        self.now = 10_120
        self.assertEqual((await self.authorize(ref)).status_code, 403)
        self.assertEqual((await self.issue(resume=True)).status_code, 410)
        self.assertNotEqual((await self.issue()).json()["device_ref"], ref)

    async def test_device_aliases_and_legacy_gate_cannot_extend_access(self):
        ref = (await self.issue()).json()["device_ref"]
        self.assertEqual((await self.issue("phone-b")).status_code, 409)
        self.assertEqual((await self.authorize(ref, authenticated=False)).status_code, 403)
        tampered = ref[:-1] + ("A" if ref[-1] != "A" else "Q")
        self.assertEqual((await self.authorize(tampered)).status_code, 403)
        self.assertFalse((await self.authorize(ref, path="access")).json()["vpn_allowed"])
        self.assertTrue((await self.authorize("boot:legacy", path="access")).json()["vpn_allowed"])

    async def test_repeated_fresh_attempts_hit_the_account_quota(self):
        for fingerprint in ("a", "b", "c"):
            self.assertEqual((await self.issue(fingerprint)).status_code, 200)
            self.now += 120
        response = await self.issue("d")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(int(response.headers["retry-after"]), 540)
        self.now = 10_900
        self.assertEqual((await self.issue("d")).status_code, 200)

    async def test_disabled_server_keeps_old_clients_compatible_without_issuing_leases(self):
        ref = (await self.issue()).json()["device_ref"]
        with patch.object(settings, "PAYMENT_VPN_LEASE_ENABLED", False):
            self.assertEqual((await self.issue()).status_code, 404)
            self.assertEqual((await self.authorize(ref)).status_code, 403)


if __name__ == "__main__":
    unittest.main()
