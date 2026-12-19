"""Checkout through HTTP, with a local in-memory SQL database and no live payments."""
import hashlib
import hmac
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import quote

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker
from sqlalchemy import func, select, update

from app.api.payments import router
from app.api.admin import router as admin_router
from app.core.deps import get_admin_credentials, get_verified_user
from app.database import Base, get_db
from app.models import AppSetting, Payment, User, Subscription
from app.services.payment_service import settings
from app.services.payment_wallets import WALLET_SETTINGS_KEY


class CheckoutTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with self.engine.begin() as connection:
            await connection.run_sync(lambda sync: Base.metadata.create_all(sync, tables=[
                Base.metadata.tables[name] for name in
                ("users", "subscriptions", "payments", "promo_codes", "referral_rewards", "devices", "app_settings")
            ]))
        self.db = async_sessionmaker(self.engine, expire_on_commit=False)()
        self.user = User(email="renewal@example.org", password_hash="local-test", is_verified=True)
        self.db.add(self.user)
        await self.db.flush()
        self.db.add(Subscription(user_id=self.user.id, plan_type="monthly", status="active",
                    amount_paid=199, started_at=datetime(2026, 9, 1), expires_at=datetime(2026, 10, 1)))
        await self.db.commit()
        self.app = FastAPI()
        self.app.include_router(router, prefix="/api")
        async def database():
            yield self.db
        self.app.dependency_overrides[get_db] = database
        self.app.dependency_overrides[get_verified_user] = lambda: self.user
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://local-test")
        self.patches = [
            patch.object(settings, "YUMONEY_WALLET_1", "test-wallet"),
            patch.object(settings, "YUMONEY_SECRET_1", "local-only-secret"),
            patch("app.services.payment_service.datetime"),
            patch("app.services.payment_service.send_subscription_activated_email"),
            # The OS process adapter is the only VPN mock: never run host docker/iptables.
            patch("subprocess.run", return_value=SimpleNamespace(stdout="true", stderr="", returncode=0)),
        ]
        for index, item in enumerate(self.patches):
            value = item.start()
            if index == 2:
                self.clock = value
                value.utcnow.return_value = datetime(2026, 9, 16)

    async def asyncTearDown(self):
        for item in reversed(self.patches):
            item.stop()
        await self.client.aclose()
        await self.db.close()
        await self.engine.dispose()

    def notification(self, label, amount="330.00", *, secret="local-only-secret", **fields):
        data = dict(notification_type="p2p-incoming", operation_id="renewal-operation",
                    amount=amount, withdraw_amount=amount, currency="643",
                    datetime="2026-09-16T00:00:00Z", sender="local-test", codepro="false",
                    unaccepted="false", label=label)
        data.update(fields)
        canonical = "&".join(f"{key}={quote(value, safe='')}" for key, value in sorted(data.items()))
        data["sign"] = hmac.new(secret.encode(), canonical.encode(), hashlib.sha256).hexdigest()
        return data

    async def test_mixed_checkout_dispatches_each_choice_and_rejects_a_stale_choice(self):
        setting = AppSetting(key="payment_provider", value="mixed")
        self.db.add(setting)
        await self.db.commit()
        headers = {"X-App-Version": "1.0.180"}
        options = await self.client.get("/api/payments/provider", headers=headers)
        self.assertEqual(options.json()["providers"], ["yumoney", "rollypay"])
        self.assertEqual(await self.db.scalar(select(func.count()).select_from(Payment)), 0)

        with patch("app.services.rollypay_gateway.create_checkout", return_value={
            "pay_url": "https://pay.rollypay.io/pay/fixture", "payment_id": "pay_fixture",
        }) as rollypay:
            for provider, expected_host in (("yumoney", "yoomoney.ru"), ("rollypay", "pay.rollypay.io")):
                response = await self.client.post("/api/payments/init", headers=headers,
                                                  json={"plan_type": "monthly", "provider": provider})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertTrue(response.json()["url"].startswith(f"https://{expected_host}/"))
            rollypay.assert_awaited_once()

            setting.value = "rollypay"
            await self.db.commit()
            options = await self.client.get("/api/payments/provider", headers=headers)
            self.assertEqual(options.json(), {"provider": "rollypay"})
            stale = await self.client.post("/api/payments/init", headers=headers,
                                           json={"plan_type": "monthly", "provider": "yumoney"})
            self.assertEqual(stale.status_code, 400)
            rollypay.assert_awaited_once()
            self.assertEqual(await self.db.scalar(select(func.count()).select_from(Payment)), 2)

    async def test_preview_pending_settlement_and_replay(self):
        preview = await self.client.post("/api/payments/preview", json={"plan_type": "monthly_5"})
        self.assertEqual(preview.status_code, 200)
        expected = preview.json()
        self.assertEqual(expected["amount"], 330)
        self.assertEqual(expected["expires_at"], "2026-10-25T01:05:27Z")
        intent = (await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})).json()
        pending = (await self.client.get("/api/payments/status/" + intent["label"])).json()
        self.assertEqual(pending["status"], "pending")
        self.assertFalse(pending["subscription_applied"])
        data = self.notification(intent["label"])
        settled = await self.client.post("/api/payments/yumoney/notify", data=data)
        self.assertEqual(settled.json()["reason"], "completed")
        paid = (await self.client.get("/api/payments/status/" + intent["label"])).json()
        self.assertTrue(paid["subscription_applied"])
        self.assertEqual(paid["expires_at"], expected["expires_at"])
        self.assertEqual(paid["max_devices"], 5)
        replay = await self.client.post("/api/payments/yumoney/notify", data=data)
        self.assertEqual(replay.json()["reason"], "already_processed")
        self.assertEqual((await self.client.get("/api/payments/status/" + intent["label"])).json(), paid)

    async def test_profile_quotes_match_checkout_without_creating_a_payment(self):
        from app.services.payment_service import profile_payment_previews
        previews = await profile_payment_previews(self.db, self.user)
        self.assertEqual(len(previews), 6)
        expected = (await self.client.post("/api/payments/preview", json={"plan_type": "monthly_5"})).json()
        self.assertEqual(previews["monthly_5"]["message"], expected["message"])
        self.assertEqual(previews["monthly_5"]["expires_at"], expected["expires_at"])
        self.assertEqual(previews["monthly_5"]["calculated_at"], "2026-09-16T00:00:00Z")

    async def test_new_attempts_rotate_wallets_per_user_and_keep_previous_links(self):
        self.db.add(Payment(
            user_id=self.user.id, plan_type="monthly", amount=199,
            wallet="wallet-three", yumoney_label="silent_pre_rotation", status="expired",
        ))
        other_user = User(email="second@example.org", password_hash="local-test", is_verified=True)
        self.db.add(other_user)
        await self.db.commit()

        async def start():
            response = await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})
            self.assertEqual(response.status_code, 200)
            return response.json()

        with patch.multiple(settings, YUMONEY_WALLET_2="wallet-two", YUMONEY_SECRET_2="secret-two",
                            YUMONEY_WALLET_3="wallet-three", YUMONEY_SECRET_3="secret-three",
                            YUMONEY_WALLET_4="wallet-not-ready", YUMONEY_SECRET_4="", YUMONEY_SECRET=""):
            attempts = [await start() for _ in range(4)]
            self.assertEqual(
                [item["wallet"] for item in attempts],
                ["test-wallet", "wallet-two", "wallet-three", "test-wallet"],
            )
            self.assertEqual(len({item["label"] for item in attempts}), 4)
            for item in attempts:
                self.assertIn("receiver=" + item["wallet"], item["url"])
            self.app.dependency_overrides[get_verified_user] = lambda: other_user
            self.assertEqual((await start())["wallet"], "test-wallet")
            self.app.dependency_overrides[get_verified_user] = lambda: self.user
            self.assertEqual((await start())["wallet"], "wallet-two")

            # A callback on an older link still uses the wallet assigned to that link.
            paid = await self.client.post("/api/payments/yumoney/notify", data=self.notification(attempts[0]["label"]))
            self.assertEqual(paid.json()["reason"], "completed")

    async def test_admin_wallet_only_enters_rotation_after_signed_test(self):
        self.app.include_router(admin_router, prefix="/api")
        admin_path = "/api/admin/settings/yumoney-wallets"
        keys_path = "/api/payments/yumoney/relay-keys"
        notify_path = "/api/payments/yumoney/notify"
        secret = "managed-wallet-fixture-secret"
        wallet = "4100000000000003"
        request = {"slot": 3, "wallet": wallet, "secret": secret}
        self.assertEqual((await self.client.put(admin_path, json=request)).status_code, 401)
        self.app.dependency_overrides[get_admin_credentials] = lambda: True

        with patch.object(settings, "YUMONEY_RELAY_SYNC_TOKEN", "relay-service-fixture"):
            staged = await self.client.put(admin_path, json=request)
            self.assertEqual(staged.status_code, 200)
            self.assertNotIn(secret, staged.text)
            self.assertEqual(staged.headers["cache-control"], "no-store")
            self.assertTrue(staged.json()["wallets"][2]["awaiting_test"])
            row = await self.db.get(AppSetting, WALLET_SETTINGS_KEY)
            self.assertNotIn(secret, row.value)

            self.assertEqual((await self.client.get(keys_path)).status_code, 404)
            keys = await self.client.get(keys_path, headers={"Authorization": "Bearer relay-service-fixture"})
            self.assertEqual(keys.json(), {"secrets": [secret]})
            self.assertEqual(keys.headers["cache-control"], "no-store")

            first = (await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})).json()
            self.assertEqual(first["wallet"], "test-wallet")
            rejected = await self.client.post(notify_path, data=self.notification("", secret="wrong", test_notification="true"))
            self.assertEqual(rejected.status_code, 400)
            self.assertTrue((await self.client.get(admin_path)).json()["wallets"][2]["awaiting_test"])
            test = self.notification(first["label"], secret=secret, test_notification="true")
            self.assertEqual((await self.client.post(notify_path, data=test)).json()["reason"], "wallet_confirmed")
            self.assertTrue((await self.client.get(admin_path)).json()["wallets"][2]["active"])
            first_status = (await self.client.get("/api/payments/status/" + first["label"])).json()
            self.assertEqual(first_status["status"], "pending")

            second = (await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})).json()
            self.assertEqual(second["wallet"], wallet)
            paused = await self.client.patch(admin_path + "/3", json={"enabled": False})
            self.assertEqual(paused.status_code, 200)
            self.assertFalse(paused.json()["wallets"][2]["enabled"])
            third = (await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})).json()
            self.assertEqual(third["wallet"], "test-wallet")

            paid = await self.client.post(notify_path, data=self.notification(second["label"], secret=secret))
            self.assertEqual(paid.json()["reason"], "completed")
            resumed = await self.client.patch(admin_path + "/3", json={"enabled": True})
            self.assertTrue(resumed.json()["wallets"][2]["enabled"])
            fourth = (await self.client.post("/api/payments/init", json={"plan_type": "monthly_5"})).json()
            self.assertEqual(fourth["wallet"], wallet)

    async def test_three_month_upgrade_preview_and_activation_add_both_terms(self):
        self.clock.utcnow.return_value = datetime(2026, 9, 28)
        await self.db.execute(update(Subscription).values(status="cancelled"))
        self.db.add(Subscription(user_id=self.user.id, plan_type="quarterly", status="active",
                    amount_paid=478, started_at=datetime(2026, 9, 28), expires_at=datetime(2026, 12, 28)))
        await self.db.commit()
        preview = (await self.client.post("/api/payments/preview", json={"plan_type": "quarterly_5"})).json()
        self.assertEqual(preview["purchased_days"], 91)
        self.assertEqual(preview["carried_days"], 55)
        self.assertEqual(preview["expires_at"], "2027-02-20T22:07:16Z")
        intent = (await self.client.post("/api/payments/init", json={"plan_type": "quarterly_5"})).json()
        self.assertEqual(intent["amount"], 792)
        data = self.notification(intent["label"], "792.00")
        settled = await self.client.post("/api/payments/yumoney/notify", data=data)
        self.assertEqual(settled.json()["reason"], "completed")
        paid = (await self.client.get("/api/payments/status/" + intent["label"])).json()
        self.assertEqual(paid["expires_at"], preview["expires_at"])
        self.assertEqual(paid["max_devices"], 5)


if __name__ == "__main__":
    unittest.main()
