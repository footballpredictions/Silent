"""RollyPay signature and webhook. No live API key."""
from __future__ import annotations

import hashlib
import hmac
import json
import time
import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from scripts.test_payment_unit import _result


def _svc():
    try:
        import app.services.payment_service as svc
        return svc
    except ModuleNotFoundError:
        return None


def _sign(body: bytes, secret: str, stamp: str) -> str:
    return hmac.new(secret.encode(), stamp.encode() + b"." + body, hashlib.sha256).hexdigest()


class RollyPayReturnTests(unittest.TestCase):
    def test_checkout_returns_through_the_public_site(self):
        from app.config import settings
        from app.services import rollypay_gateway as gateway

        captured = {}

        class _Response:
            status = 200

            def read(self, _limit):
                return (
                    b'{"pay_url":"https://pay.rollypay.io/pay/example",'
                    b'"payment_id":"1b75acce-2222-4000-8000-000000000001"}'
                )

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        def _open(request, timeout=8):
            captured["body"] = json.loads(request.data.decode())
            captured["timeout"] = timeout
            return _Response()

        previous = settings.ROLLYPAY_API_KEY
        settings.ROLLYPAY_API_KEY = "test-key"
        try:
            with patch.object(gateway, "urlopen", _open):
                gateway._post_checkout("199.00", "silent_example", "user", "Silent VPN monthly")
        finally:
            settings.ROLLYPAY_API_KEY = previous
        body = captured["body"]
        self.assertEqual(body["success_redirect_url"], "https://153-52-117-159.nip.io/api/payments/success-page")
        self.assertEqual(body["fail_redirect_url"], "https://153-52-117-159.nip.io/api/payments/cancel-page")
        self.assertNotIn("89-125-188-100", body["success_redirect_url"])
        self.assertNotIn("rollypay-logo", body["fail_redirect_url"])

    def test_return_page_stays_visible_inside_a_payment_webview(self):
        from app.api.payments import _PAYMENT_SUCCESS_HTML
        from app.services.rollypay_page import PAGE

        for html in (_PAYMENT_SUCCESS_HTML, PAGE):
            self.assertNotIn("window.location.href = link", html)
            self.assertNotIn('location.href = "silentvpn:', html)
            self.assertNotIn("location.href = 'silentvpn:", html)
            self.assertIn("package=com.silent.vpn", html)
            self.assertIn("package=com.android.chrome", html)
            self.assertIn("scheme=https", html)
            self.assertIn("; wv\\)", html)
            self.assertIn("#stay", html)
            self.assertIn("frame.src = browser", html)
            self.assertNotIn("rollypay-logo", html)
        self.assertIn("Оплата принята", _PAYMENT_SUCCESS_HTML)
        self.assertIn("Оплата отменена", PAGE)


class RollyPayIdTests(unittest.TestCase):
    def test_live_cashbox_uses_a_uuid(self):
        from app.services.rollypay_gateway import payment_id_ok
        self.assertTrue(payment_id_ok("1b75acce-2222-4000-8000-000000000001"))
        self.assertTrue(payment_id_ok("pay_a1b2c3d4"))
        self.assertFalse(payment_id_ok("not an id"))
        self.assertFalse(payment_id_ok(""))


class RollyPaySignatureTests(unittest.TestCase):
    def test_accepts_the_documented_hmac(self):
        from app.services.rollypay_gateway import verify_signature
        body = b'{"status":"paid"}'
        stamp = str(int(time.time()))
        secret = "sign-secret"
        self.assertTrue(verify_signature(body, stamp, _sign(body, secret, stamp), secret, now=time.time()))

    def test_rejects_a_changed_body_or_old_stamp(self):
        from app.services.rollypay_gateway import verify_signature
        body = b'{"status":"paid"}'
        stamp = str(int(time.time()))
        secret = "sign-secret"
        self.assertFalse(verify_signature(body + b" ", stamp, _sign(body, secret, stamp), secret, now=time.time()))
        old = str(int(time.time()) - 3600)
        self.assertFalse(verify_signature(body, old, _sign(body, secret, old), secret, now=time.time()))


class RollyPayNotifyTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.svc = _svc()
        if not self.svc:
            self.skipTest("fastapi/sqlalchemy stack not installed locally")
        from app.config import settings
        self._secret = settings.ROLLYPAY_SIGNING_SECRET
        settings.ROLLYPAY_SIGNING_SECRET = "sign-secret"

    def tearDown(self):
        from app.config import settings
        settings.ROLLYPAY_SIGNING_SECRET = self._secret

    def _payment(self):
        return SimpleNamespace(
            id="pay-1", user_id="user-1", plan_type="monthly", amount=199.0,
            wallet="rollypay", yumoney_label="silent_abc123", status="pending",
            operation_id="pay_test", paid_amount=None, promo_code=None, raw_response=None,
            completed_at=None, support_code="SV-TEST-PAY1", subscription_applied=False,
        )

    def _event(self, **fields):
        data = {"event_type": "payment.paid", "payment_id": "pay_test", "order_id": "silent_abc123",
                "status": "paid", "amount": "199.00", "currency": "RUB", "test": False}
        data.update(fields)
        body = json.dumps(data).encode()
        stamp = str(int(time.time()))
        return body, stamp, _sign(body, "sign-secret", stamp)

    async def test_bad_signature_does_not_pay(self):
        db = AsyncMock()
        body, stamp, _ = self._event()
        result = await self.svc.process_rollypay_notification(db, body, stamp, "0" * 64)
        self.assertFalse(result["ok"])
        db.execute.assert_not_called()

    async def test_sandbox_does_not_grant_a_subscription(self):
        db = AsyncMock()
        body, stamp, sign = self._event(test=True)
        result = await self.svc.process_rollypay_notification(db, body, stamp, sign)
        self.assertEqual(result["reason"], "test_ignored")
        db.execute.assert_not_called()

    async def test_paid_event_grants_once(self):
        payment = self._payment()
        user = SimpleNamespace(id="user-1", email="u@example.com", pending_promo_code=None)
        db = AsyncMock()
        db.begin_nested = MagicMock()
        db.execute = AsyncMock(side_effect=[_result(scalar=payment), _result(scalar=user)])
        body, stamp, sign = self._event()
        with patch.object(self.svc, "_activate_subscription", new_callable=AsyncMock) as activate, \
             patch("app.services.referral_service.apply_referral_reward_after_payment", new_callable=AsyncMock), \
             patch("app.services.vpn_kick.restore_user_vpn_dataplane", new_callable=AsyncMock), \
             patch.object(self.svc, "send_subscription_activated_email"):
            activate.return_value = SimpleNamespace(expires_at=datetime.utcnow() + timedelta(days=30))
            result = await self.svc.process_rollypay_notification(db, body, stamp, sign)
        self.assertEqual(result["reason"], "completed")
        self.assertEqual(payment.status, "completed")
        self.assertTrue(payment.subscription_applied)
        activate.assert_awaited_once()
