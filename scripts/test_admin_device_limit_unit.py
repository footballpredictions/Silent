"""Regression: a manual 3/5 device limit changes effective client and VPN limit only."""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.services import subscription_service as service  # noqa: E402
from app.api import admin as admin_api  # noqa: E402
from app.services import test_mode_settings  # noqa: E402


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def scalars(self):
        return self

    def all(self):
        return self.rows

    def scalar_one_or_none(self):
        return self.rows[0] if self.rows else None


class FakeDb:
    def __init__(self, user, subscription):
        self.user = user
        self.subscription = subscription
        self.calls = 0
        self.commits = 0

    async def execute(self, query):
        self.calls += 1
        if self.calls == 1:
            return Rows([self.user])
        if self.calls == 5:
            return Rows([self.subscription])
        return Rows([])

    async def commit(self):
        self.commits += 1


async def test_effective_limit_uses_manual_choice_without_changing_plan():
    async def no_test_mode(user, db):
        return False

    async def active_subscription(db, user, *, in_test_mode):
        return SimpleNamespace(plan_type=user.plan_type)

    original_test_mode = service.user_in_test_mode
    original_subscription = service.get_display_subscription
    service.user_in_test_mode = no_test_mode
    service.get_display_subscription = active_subscription
    try:
        user = SimpleNamespace(
            email="customer@example.test", is_admin=False,
            plan_type="monthly_5", device_limit_override=3,
        )
        assert await service.max_devices_for_user(None, user) == 3
        assert user.plan_type == "monthly_5"
        user.plan_type = "monthly"
        user.device_limit_override = 5
        assert await service.max_devices_for_user(None, user) == 5
        user.device_limit_override = None
        assert await service.max_devices_for_user(None, user) == 3
        user.plan_type = "monthly_5"
        assert await service.max_devices_for_user(None, user) == 5
        user.is_admin = True
        assert await service.max_devices_for_user(None, user) == 0
    finally:
        service.user_in_test_mode = original_test_mode
        service.get_display_subscription = original_subscription


async def test_admin_list_and_update_keep_paid_plan():
    async def no_global_test(db):
        return False

    async def no_test_mode(user, db):
        return False

    async def active_subscription(db, user, *, in_test_mode):
        return sub

    original_global = test_mode_settings.is_registration_test_mode_enabled
    original_test_mode = service.user_in_test_mode
    original_subscription = service.get_display_subscription
    test_mode_settings.is_registration_test_mode_enabled = no_global_test
    service.user_in_test_mode = no_test_mode
    service.get_display_subscription = active_subscription
    try:
        uid = uuid4()
        user = SimpleNamespace(
            id=uid, display_id=str(uid)[:8].upper(), email="customer@example.test",
            is_admin=False, is_verified=True, is_active=True,
            is_test_user=False, test_mode_personal=False, test_mode_excluded=False,
            created_at=None, bootstrap_hash=None, referral_code=None,
            referred_by_user_id=None, pending_promo_code=None,
            device_limit_override=None,
        )
        sub = SimpleNamespace(
            user_id=uid, status="active", is_active=True, plan_type="monthly_5",
            expires_at="2026-11-01T00:00:00Z",
        )
        db = FakeDb(user, sub)
        listed = await admin_api.list_users(skip=0, limit=None, _=True, db=db)
        assert listed[0]["max_devices"] == 5
        assert listed[0]["plan_max_devices"] == 5
        assert listed[0]["device_limit_override"] is None

        db = FakeDb(user, sub)
        updated = await admin_api.set_user_device_limit(
            user_id=uid, req=admin_api.UserDeviceLimitRequest(max_devices=3), _=True, db=db,
        )
        assert db.commits == 1
        assert updated == {"max_devices": 3, "device_limit_override": 3}
        assert sub.plan_type == "monthly_5"
        assert sub.expires_at == "2026-11-01T00:00:00Z"

        db = FakeDb(user, sub)
        listed = await admin_api.list_users(skip=0, limit=None, _=True, db=db)
        assert listed[0]["max_devices"] == 3
        assert listed[0]["plan_max_devices"] == 5
        assert listed[0]["device_limit_override"] == 3

        db = FakeDb(user, sub)
        reset = await admin_api.set_user_device_limit(
            user_id=uid, req=admin_api.UserDeviceLimitRequest(max_devices=None), _=True, db=db,
        )
        assert reset == {"max_devices": 5, "device_limit_override": None}
        assert sub.plan_type == "monthly_5"
        try:
            admin_api.UserDeviceLimitRequest(max_devices=4)
        except ValidationError:
            pass
        else:
            raise AssertionError("Only 3, 5, or plan default may be selected")

        user.is_admin = True
        db = FakeDb(user, sub)
        try:
            await admin_api.set_user_device_limit(
                user_id=uid, req=admin_api.UserDeviceLimitRequest(max_devices=5), _=True, db=db,
            )
        except HTTPException as exc:
            assert exc.status_code == 400
        else:
            raise AssertionError("Admin users must remain unlimited")
        assert db.commits == 0
    finally:
        test_mode_settings.is_registration_test_mode_enabled = original_global
        service.user_in_test_mode = original_test_mode
        service.get_display_subscription = original_subscription


async def test_referral_expiry_does_not_override_live_device_tier():
    from datetime import datetime, timedelta
    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session
    from app.models import AppSetting, Device, Payment, User, Subscription, VkHash
    from app.services.admin_subscription_ops import _user_device_limit
    from app.services.payment_service import get_payment_status

    class AsyncQueries:
        def __init__(self, session):
            self.session = session

        async def execute(self, stmt):
            return self.session.execute(stmt)

    engine = create_engine("sqlite://")
    try:
        for table in (User.__table__, Subscription.__table__, Device.__table__,
                      VkHash.__table__, AppSetting.__table__, Payment.__table__):
            table.create(engine)
        with Session(engine) as db:
            now = datetime.utcnow()
            user = User(email="referral@example.test", password_hash="unused", test_mode_excluded=True)
            db.add(user)
            db.flush()
            bonus = Subscription(user_id=user.id, plan_type="referral_bonus", status="active",
                                 amount_paid=0, expires_at=now + timedelta(days=40))
            paid = Subscription(user_id=user.id, plan_type="monthly_5", status="active",
                                 amount_paid=100, expires_at=now + timedelta(days=10))
            payment = Payment(user_id=user.id, plan_type="monthly_5", amount=100,
                              wallet="fixture", yumoney_label="local_fixture", status="completed",
                              subscription_applied=True)
            db.add_all([bonus, paid, payment])
            db.flush()

            async def check(limit, tariff_limit):
                queries = AsyncQueries(db)
                display = await service.get_display_subscription(queries, user, in_test_mode=False)
                assert display.id == bonus.id
                assert await service.max_devices_for_user(queries, user) == limit
                query = select(_user_device_limit(global_test=False, include_expired=False)).select_from(User)
                assert db.scalar(query) == limit
                row, = await admin_api.list_users(skip=0, limit=None, _=True, db=queries)
                assert row["subscription"]["plan"] == "referral_bonus"
                assert row["max_devices"] == limit
                assert row["plan_max_devices"] == tariff_limit
                result = await get_payment_status(queries, user, payment.yumoney_label)
                assert result["max_devices"] == limit
                assert result["expires_at"] == bonus.expires_at.isoformat() + "Z"

            await check(5, 5)
            user.device_limit_override = 3
            await check(3, 5)
            user.device_limit_override = None
            paid.expires_at = now - timedelta(seconds=1)
            await check(3, 3)
    finally:
        engine.dispose()


async def test_live_handshake_is_online_and_newest_server_wins():
    from datetime import datetime
    from app.services import session_presence

    uid = uuid4()
    user = SimpleNamespace(
        id=uid, display_id=str(uid)[:8].upper(), email="phone@example.test",
        is_admin=False, is_verified=True, is_active=True,
        is_test_user=False, test_mode_personal=False, test_mode_excluded=False,
        created_at=None, bootstrap_hash=None, referral_code=None,
        referred_by_user_id=None, pending_promo_code=None,
        device_limit_override=None,
    )
    phone = SimpleNamespace(
        id=uuid4(), user_id=uid, is_active=True, is_connected=False,
        preferred_server="server5", last_connected=datetime(2026, 12, 9, 13, 35),
        wg_public_key=None, wg_live_public_key=None, device_fingerprint="phone",
    )
    older = SimpleNamespace(
        id=uuid4(), user_id=uid, is_active=True, is_connected=False,
        preferred_server="server1", last_connected=datetime(2026, 12, 8, 8, 25),
        wg_public_key=None, wg_live_public_key=None, device_fingerprint="old",
    )

    class Db(FakeDb):
        async def execute(self, query):
            self.calls += 1
            if self.calls == 1:
                return Rows([user])
            if self.calls == 6:
                return Rows([older, phone])
            return Rows([])

    original = session_presence.session_online_flags
    original_global = test_mode_settings.is_registration_test_mode_enabled

    async def live(devices):
        return {str(phone.id): True, str(older.id): False}

    async def no_global(_db):
        return False

    session_presence.session_online_flags = live
    test_mode_settings.is_registration_test_mode_enabled = no_global
    try:
        listed = await admin_api.list_users(skip=0, limit=None, _=True, db=Db(user, None))
    finally:
        session_presence.session_online_flags = original
        test_mode_settings.is_registration_test_mode_enabled = original_global
    assert listed[0]["is_online"] is True
    assert listed[0]["online_devices"] == 1
    assert listed[0]["selected_server"] == 5


if __name__ == "__main__":
    asyncio.run(test_effective_limit_uses_manual_choice_without_changing_plan())
    asyncio.run(test_admin_list_and_update_keep_paid_plan())
    asyncio.run(test_referral_expiry_does_not_override_live_device_tier())
    asyncio.run(test_live_handshake_is_online_and_newest_server_wins())
    print("ok: manual override, admin API, paid-plan fallback")
