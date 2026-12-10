"""RollyPay checkout and webhook signature. The API key never leaves this process."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import uuid
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from app.config import settings

PAY_HOST = "https://pay.rollypay.io/pay/"
CALLBACK_URL = "https://89-125-188-100.nip.io/api/payments/rollypay/notify"
# The hive name does not open from inside the tunnel. The payment host is reachable
# and proxies these pages back to the hive.
RELAY_ORIGIN = "https://153-52-117-159.nip.io"
RETURN_URL = f"{RELAY_ORIGIN}/api/payments/success-page"
FAIL_URL = f"{RELAY_ORIGIN}/api/payments/cancel-page"
_MAX_SKEW_SECONDS = 600


class RollyPayError(RuntimeError):
    pass


def verify_signature(body: bytes, timestamp: str, signature: str, secret: str, *, now: float) -> bool:
    stamp = (timestamp or "").strip()
    sign = (signature or "").strip().lower()
    if not secret or not stamp.isdigit() or not sign:
        return False
    if abs(now - int(stamp)) > _MAX_SKEW_SECONDS:
        return False
    expected = hmac.new(secret.encode("utf-8"), stamp.encode("utf-8") + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sign)


def payment_id_ok(value) -> bool:
    if not isinstance(value, str) or not value or len(value) > 80:
        return False
    if value.startswith("pay_"):
        return True
    parts = value.split("-")
    return len(parts) == 5 and all(part.isalnum() for part in parts)


def _post_checkout(amount: str, order_id: str, customer_id: str, description: str) -> dict:
    key = (settings.ROLLYPAY_API_KEY or "").strip()
    if not key:
        raise RollyPayError("not configured")
    payload = {
        "amount": amount,
        "payment_currency": "RUB",
        "order_id": order_id,
        "description": description,
        "customer_id": customer_id,
        "terminal_id": settings.ROLLYPAY_TERMINAL_ID,
        "success_redirect_url": RETURN_URL,
        "fail_redirect_url": FAIL_URL,
    }
    request = Request(
        settings.ROLLYPAY_API_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "X-API-Key": key,
            "X-Nonce": str(uuid.uuid4()),
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=8) as response:
            raw = response.read(16384)
            status = response.status
    except HTTPError as error:
        raise RollyPayError(f"http {error.code}") from None
    except (URLError, TimeoutError, OSError):
        raise RollyPayError("unreachable") from None
    if status != 200:
        raise RollyPayError(f"http {status}")
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise RollyPayError("bad response") from None
    pay_url = data.get("pay_url") if isinstance(data, dict) else None
    payment_id = data.get("payment_id") if isinstance(data, dict) else None
    if not isinstance(pay_url, str) or not pay_url.startswith(PAY_HOST):
        raise RollyPayError("bad pay url")
    if not payment_id_ok(payment_id):
        raise RollyPayError("bad payment id")
    return {"pay_url": pay_url, "payment_id": payment_id}


async def create_checkout(amount: float, order_id: str, customer_id: str, plan_type: str) -> dict:
    return await asyncio.to_thread(
        _post_checkout, f"{amount:.2f}", order_id, customer_id, f"Silent VPN {plan_type}",
    )
