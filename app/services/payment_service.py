"""YuMoney payment service — QuickPay redirect + HTTP notification, no API.

Attribution model: every payment intent gets a high-entropy random `label`
(`silent_<32 hex chars>`), stored with the intent and echoed back by YuMoney
in the notification. The label is the only thing used to match a
notification to a specific payment — this is what makes concurrent payments
from different users unambiguous even though they may complete out of order.

Multi-wallet: up to 10 wallets configured purely via env vars
(YUMONEY_WALLET_1..10 / YUMONEY_SECRET_1..10). Adding wallet #11 support
would still only require extending the range below — no other code changes.
"""
import asyncio
import json
import secrets
import hashlib
import hmac
import logging
import time
import urllib.request
from datetime import datetime, timedelta
from typing import Optional
from urllib.parse import urlencode, quote

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.config import settings
from app.models import AppSetting, Payment, User, Subscription, PromoCode
from app.services.email_service import send_subscription_activated_email
from app.services.payment_wallets import (
    active_wallets, confirm_wallet_test, environment_wallets, read_wallet_settings,
)
from app.services.yumoney_datetime import yumoney_datetime_from_notification

logger = logging.getLogger(__name__)

PLAN_PRICES = {
    "monthly": (settings.PRICE_MONTHLY, 30),  # days — только для UI/старых клиентов; срок = календарный месяц
    "two_months": (settings.PRICE_TWO_MONTHS, 60),
    "quarterly": (settings.PRICE_QUARTERLY, 90),  # 3 месяца
    "yearly": (settings.PRICE_YEARLY, 365),  # старые клиенты 1.0.160/161
    "monthly_5": (settings.PRICE_MONTHLY_5, 30),
    "two_months_5": (settings.PRICE_TWO_MONTHS_5, 60),
    "quarterly_5": (settings.PRICE_QUARTERLY_5, 90),
}

YUMONEY_QUICKPAY_URL = "https://yoomoney.ru/quickpay/confirm.xml"
ROLLYPAY_STUB_URL = "https://153-52-117-159.nip.io/rollypay/"
# Туннель уже есть у клиента: публичный Улей из РФ часто не открывается.
TUNNEL_STUB_URL = "http://10.66.66.1:8000/api/payments/rollypay"
_STUB_CACHE = {"at": 0.0, "open": False}

# Без O/0/I/1 — удобно диктовать в поддержку
_SUPPORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def generate_support_code() -> str:
    """Код вида SV-A7K2-9M3Q для письма и админки."""
    left = "".join(secrets.choice(_SUPPORT_CODE_ALPHABET) for _ in range(4))
    right = "".join(secrets.choice(_SUPPORT_CODE_ALPHABET) for _ in range(4))
    return f"SV-{left}-{right}"


def normalize_support_code(raw: str) -> str:
    s = (raw or "").strip().upper().replace(" ", "")
    if s.startswith("SV") and "-" not in s and len(s) >= 10:
        # SVXXXXYYYY → SV-XXXX-YYYY
        body = s[2:]
        if len(body) == 8:
            s = f"SV-{body[:4]}-{body[4:]}"
    return s


def get_wallets() -> list[dict]:
    """All configured wallets (env-driven, up to MAX_WALLETS). Empty slots skipped."""
    return list(environment_wallets().values())


def _next_wallet(previous_wallet: str | None, configured: list[dict] | None = None) -> str:
    """Cycle through configured slots that can verify payment notifications."""
    wallets = {w["wallet"]: bool(w["secret"]) and w.get("enabled", True)
               for w in (get_wallets() if configured is None else configured)}
    order = list(wallets)
    if previous_wallet in order:
        next_index = order.index(previous_wallet) + 1
        order = order[next_index:] + order[:next_index]
    for wallet in order:
        if wallets[wallet]:
            return wallet
    raise RuntimeError("No YuMoney wallets enabled with a notification secret")


def secret_for_wallet(wallet: str, configured: list[dict] | None = None) -> str:
    """Notification secret for a specific wallet address; falls back to shared secret."""
    for w in get_wallets() if configured is None else configured:
        if w["wallet"] == wallet:
            return w["secret"]
    return settings.YUMONEY_SECRET


def success_url() -> str:
    """Public backend page YuMoney redirects the browser to after payment."""
    return f"{settings.FRONTEND_URL.rstrip('/')}/api/payments/success-page"


def build_payment_url(plan_type: str, label: str, amount: float, wallet: str) -> str:
    """Build YuMoney QuickPay redirect URL (properly URL-encoded)."""
    params = {
        "receiver": wallet,
        "quickpay-form": "shop",
        "targets": f"Silent VPN - {plan_type}",
        "paymentType": "AC",
        "sum": f"{amount:.2f}",
        "label": label,
        "successURL": success_url(),
    }
    return f"{YUMONEY_QUICKPAY_URL}?{urlencode(params)}"


def payment_checkout_url(
    provider: str, stub_open: bool, plan_type: str, label: str, amount: float, wallet: str,
) -> str:
    """ЮMoney остаётся на quickpay. RollyPay открывает заглушку, а если она молчит — копию на Улье."""
    if (provider or "").strip().lower() == "rollypay":
        return ROLLYPAY_STUB_URL if stub_open else TUNNEL_STUB_URL
    return build_payment_url(plan_type, label, amount, wallet)


def _probe_rollypay_stub() -> bool:
    try:
        request = urllib.request.Request(ROLLYPAY_STUB_URL, method="GET")
        with urllib.request.urlopen(request, timeout=2) as response:
            body = response.read(2048).decode("utf-8", "replace")
            return response.status == 200 and "rollypay-logo.jpg" in body
    except Exception:
        return False


async def rollypay_stub_is_open() -> bool:
    now = time.monotonic()
    if now - _STUB_CACHE["at"] < 30:
        return bool(_STUB_CACHE["open"])
    open_ = await asyncio.to_thread(_probe_rollypay_stub)
    _STUB_CACHE["at"] = now
    _STUB_CACHE["open"] = open_
    return open_


async def payment_plan_amount(
    db: AsyncSession,
    user: User,
    plan_type: str,
    promo_code: Optional[str] = None,
) -> tuple[float, str | None]:
    if plan_type not in PLAN_PRICES:
        raise ValueError(f"Unknown plan: {plan_type}")

    amount, _days = PLAN_PRICES[plan_type]

    # Prefer explicit promo from client; else pending promo from registration
    code = (promo_code or getattr(user, "pending_promo_code", None) or "").strip().upper() or None
    applied_code = None

    if code:
        result = await db.execute(
            select(PromoCode).where(
                PromoCode.code == code,
                PromoCode.is_active == True,  # noqa: E712
            )
        )
        promo = result.scalar_one_or_none()
        if promo and getattr(promo, "first_payment_only", False):
            from app.services.promo_service import has_completed_payment
            if await has_completed_payment(db, user.id):
                promo = None
        if promo and promo.use_count < promo.max_uses:
            if promo.expires_at is None or promo.expires_at > datetime.utcnow():
                amount = amount * (1 - promo.discount_percent / 100)
                applied_code = promo.code
                # use_count incremented only on successful payment (process_payment_notification),
                # not here — otherwise an abandoned/failed payment would burn the promo for nothing.

    return round(amount, 2), applied_code


async def preview_payment(db: AsyncSession, user: User, plan_type: str,
                          promo_code: Optional[str] = None) -> dict:
    from app.services.subscription_renewal import quote_renewal

    if getattr(user, "is_admin", False):
        raise ValueError("Администратору подписка не нужна")
    amount, code = await payment_plan_amount(db, user, plan_type, promo_code)
    result = await db.execute(select(Subscription).where(
        Subscription.user_id == user.id, Subscription.status == "active",
    ))
    quote = quote_renewal(now=datetime.utcnow(), plan_type=plan_type, amount=amount,
                          prices=PLAN_PRICES, subscriptions=list(result.scalars().all())).as_dict()
    return {**quote, "promo_code": code, "calculated_at": datetime.utcnow().isoformat() + "Z"}


async def profile_payment_previews(db: AsyncSession, user: User) -> dict:
    """Read-only quotes delivered with account sync; checkout needs no extra network hop."""
    from app.services.subscription_renewal import quote_renewal
    from app.services.shop_catalog import build_shop_plans

    if user.is_admin or not user.is_verified:
        return {}
    now = datetime.utcnow()
    result = await db.execute(select(Subscription).where(
        Subscription.user_id == user.id, Subscription.status == "active",
        Subscription.expires_at > now,
    ))
    subscriptions = list(result.scalars().all())
    from app.services.subscription_kinds import PAID_STACK_SKIP_PLANS
    if (not any(s.plan_type not in PAID_STACK_SKIP_PLANS for s in subscriptions) and
            not getattr(user, "pending_promo_code", None)) or any(s.plan_type == "unlimited" for s in subscriptions):
        return {}
    previews = {}
    for plan in build_shop_plans(include_five_device=True):
        amount, code = await payment_plan_amount(db, user, plan["id"], None)
        quote = quote_renewal(now=now, plan_type=plan["id"], amount=amount,
                              prices=PLAN_PRICES, subscriptions=subscriptions).as_dict()
        previews[plan["id"]] = {**quote, "promo_code": code, "calculated_at": now.isoformat() + "Z"}
    return previews


async def create_payment_intent(
    db: AsyncSession, user: User, plan_type: str, promo_code: Optional[str] = None,
    app_version: Optional[str] = None, requested_provider: Optional[str] = None,
) -> dict:
    renewal = await preview_payment(db, user, plan_type, promo_code)
    from app.services.payment_provider import ROLLYPAY, resolve_payment_provider
    if await resolve_payment_provider(db, app_version, requested_provider) == ROLLYPAY:
        return await _create_rollypay_intent(db, user, plan_type, renewal)
    amount, applied_code = renewal["amount"], renewal["promo_code"]
    if applied_code:
        from app.services.promo_service import reserve_first_payment_promo
        existing = await reserve_first_payment_promo(db, user, applied_code, plan_type, amount)
        if existing:
            if existing.wallet == ROLLYPAY:
                raise ValueError("Первая оплата со скидкой уже подготовлена в RollyPay. Завершите её или обратитесь в поддержку")
            await db.commit()
            return {
                "url": build_payment_url(existing.plan_type, existing.yumoney_label, float(existing.amount), existing.wallet),
                "wallet": existing.wallet, "label": existing.yumoney_label,
                "amount": float(existing.amount), "renewal": renewal,
            }
    label = f"silent_{secrets.token_hex(16)}"
    # Serialize checkouts for this user, including their first cursor insert.
    # Keep the cursor and the wallet assigned to the payment in one commit.
    await db.execute(select(User.id).where(User.id == user.id).with_for_update())
    rotation_key = f"payment_wallet_cursor:{user.id}"
    cursor = await db.get(AppSetting, rotation_key)
    _, managed = await read_wallet_settings(db)
    wallet = _next_wallet(cursor.value if cursor else None, active_wallets(managed))
    if cursor:
        cursor.value = wallet
    else:
        db.add(AppSetting(key=rotation_key, value=wallet))

    payment = Payment(
        user_id=user.id,
        plan_type=plan_type,
        amount=amount,
        wallet=wallet,
        yumoney_label=label,
        status="pending",
        promo_code=applied_code,
    )
    db.add(payment)
    await db.commit()

    logger.info(
        "payment init: user=%s plan=%s amount=%.2f wallet=%s label=%s",
        user.id, plan_type, amount, wallet, label,
    )

    return {
        "url": build_payment_url(plan_type, label, amount, wallet),
        "wallet": wallet,
        "label": label,
        "amount": amount,
        "renewal": renewal,
    }


def _saved_rollypay_url(payment: Payment) -> str | None:
    try:
        data = json.loads(payment.raw_response or "")
    except (TypeError, json.JSONDecodeError):
        return None
    url = data.get("pay_url") if isinstance(data, dict) else None
    if isinstance(url, str) and url.startswith("https://pay.rollypay.io/pay/"):
        return url
    return None


async def _create_rollypay_intent(db: AsyncSession, user: User, plan_type: str, renewal: dict) -> dict:
    """Счёт в RollyPay. Кошельки ЮMoney не крутятся."""
    from app.services.rollypay_gateway import RollyPayError, create_checkout

    amount, applied_code = renewal["amount"], renewal.get("promo_code")
    if applied_code:
        from app.services.promo_service import reserve_first_payment_promo
        existing = await reserve_first_payment_promo(db, user, applied_code, plan_type, amount)
        if existing and existing.wallet != "rollypay":
            raise ValueError("Первая оплата со скидкой уже подготовлена. Завершите её или обратитесь в поддержку")
        saved = _saved_rollypay_url(existing) if existing else None
        if saved:
            await db.commit()
            return {
                "url": saved, "wallet": "rollypay", "label": existing.yumoney_label,
                "amount": float(existing.amount), "renewal": renewal,
            }
        if existing:
            label = existing.yumoney_label
            try:
                checkout = await create_checkout(amount, label, str(user.id), plan_type)
            except RollyPayError as error:
                logger.warning("rollypay checkout failed: %s", error)
                raise RuntimeError("rollypay checkout failed") from error
            existing.operation_id = checkout["payment_id"]
            existing.raw_response = json.dumps({"pay_url": checkout["pay_url"], "payment_id": checkout["payment_id"]})
            await db.commit()
            return {
                "url": checkout["pay_url"], "wallet": "rollypay", "label": label,
                "amount": float(existing.amount), "renewal": renewal,
            }
    label = f"silent_{secrets.token_hex(16)}"
    try:
        checkout = await create_checkout(amount, label, str(user.id), plan_type)
    except RollyPayError as error:
        logger.warning("rollypay checkout failed: %s", error)
        raise RuntimeError("rollypay checkout failed") from error
    payment = Payment(
        user_id=user.id,
        plan_type=plan_type,
        amount=amount,
        wallet="rollypay",
        yumoney_label=label,
        status="pending",
        promo_code=applied_code,
        operation_id=checkout["payment_id"],
        raw_response=json.dumps({"pay_url": checkout["pay_url"], "payment_id": checkout["payment_id"]}),
    )
    db.add(payment)
    await db.commit()
    logger.info("payment init rollypay: user=%s plan=%s", user.id, plan_type)
    return {
        "url": checkout["pay_url"],
        "wallet": "rollypay",
        "label": label,
        "amount": amount,
        "renewal": renewal,
    }


def _verify_yumoney_sign(data: dict, secret: str) -> bool:
    """Verify the current `sign` param (HMAC-SHA256 over sorted, URL-encoded params).

    Since 2026-05-18 YuMoney no longer sends `sha1_hash` at all — `sign` is the
    only signature they emit now. Algorithm (docs.yoomoney.ru notification-p2p-incoming):
    take every param except `sign`, sort keys A-Z, URL-encode (RFC 3986) each
    value, join as `key=value` with `&` (empty value -> `key=`), then HMAC-SHA256
    the resulting string with the notification secret, hex-encoded lowercase.
    """
    sign = data.get("sign", "")
    if not secret or not sign:
        return False
    parts = []
    for key in sorted(k for k in data.keys() if k != "sign"):
        value = data.get(key) or ""
        parts.append(f"{key}={quote(str(value), safe='')}")
    check_str = "&".join(parts)
    computed = hmac.new(secret.encode("utf-8"), check_str.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(computed, sign)


def _verify_yumoney_sha1(data: dict, secret: str) -> bool:
    """Legacy `sha1_hash` verification — kept as a fallback, though YuMoney stopped
    sending this parameter entirely as of 2026-05-18."""
    if not secret:
        return False
    sha1_hash = data.get("sha1_hash", "")
    if not sha1_hash:
        return False
    notification_type = data.get("notification_type", "")
    operation_id = data.get("operation_id", "")
    amount = data.get("amount", "")
    currency = data.get("currency", "643")
    datetime_str = data.get("datetime", "")
    sender = data.get("sender", "")
    codepro = data.get("codepro", "false")
    label = data.get("label", "")

    check_str = "&".join([
        notification_type, operation_id, amount, currency,
        datetime_str, sender, codepro, secret, label,
    ])
    sha1 = hashlib.sha1(check_str.encode("utf-8")).hexdigest()
    return hmac.compare_digest(sha1, sha1_hash)


def _verify_yumoney_signature(data: dict, secret: str) -> bool:
    """Verify a YuMoney notification with whichever signature it actually sent."""
    return _verify_yumoney_sign(data, secret) or _verify_yumoney_sha1(data, secret)


def _signature_valid_for_any_wallet(data: dict, configured: list[dict]) -> bool:
    """Used only when the label doesn't match a known payment (e.g. cabinet test notification)."""
    for w in configured:
        if _verify_yumoney_signature(data, w["secret"]):
            return True
    return bool(settings.YUMONEY_SECRET) and _verify_yumoney_signature(data, settings.YUMONEY_SECRET)


async def _activate_subscription(db: AsyncSession, payment: Payment) -> Subscription:
    from app.services.subscription_renewal import quote_renewal

    # Serialize different payments for the same account, not only replay of one label.
    await db.execute(select(User.id).where(User.id == payment.user_id).with_for_update())
    now = datetime.utcnow()
    active_result = await db.execute(
        select(Subscription)
        .where(Subscription.user_id == payment.user_id, Subscription.status == "active")
        .order_by(Subscription.expires_at.desc())
    )
    active_rows = list(active_result.scalars().all())
    quote = quote_renewal(now=now, plan_type=payment.plan_type, amount=float(payment.amount),
                         prices=PLAN_PRICES, subscriptions=active_rows)
    for existing in active_rows:
        existing.status = "cancelled"

    subscription = Subscription(
        user_id=payment.user_id,
        plan_type=payment.plan_type,
        status="active",
        amount_paid=float(payment.amount),
        started_at=now,
        expires_at=quote.expires_at,
        renewal_daily_rate=quote.daily_rate,
    )
    db.add(subscription)
    return subscription


async def process_payment_notification(db: AsyncSession, data: dict) -> dict:
    """
    Handle YuMoney HTTP notification.

    Returns {"ok": bool, "reason": str}:
    - ok=False (invalid signature) → caller should respond 400 (never trust unsigned data).
    - ok=True → caller responds 200 in all cases (including ignored/duplicate/failed), so
      YuMoney does not endlessly retry a notification we already understood.
    """
    label = (data.get("label") or "").strip()
    operation_id = (data.get("operation_id") or "").strip()

    _, managed = await read_wallet_settings(db)
    configured = active_wallets(managed)
    if (data.get("test_notification") or "").lower() == "true":
        # Only HMAC signs the test flag. A test can confirm a wallet but never pays an intent.
        if any(entry.get("pending_secret") for entry in managed.values()) and await confirm_wallet_test(
            db, lambda secret: _verify_yumoney_sign(data, secret)
        ):
            return {"ok": True, "reason": "wallet_confirmed"}
        if _signature_valid_for_any_wallet(data, configured):
            return {"ok": True, "reason": "unknown_label"}
        return {"ok": False, "reason": "invalid_signature"}

    payment = None
    if label.startswith("silent_"):
        result = await db.execute(
            select(Payment).where(Payment.yumoney_label == label).with_for_update()
        )
        payment = result.scalar_one_or_none()

    if not payment:
        if not _signature_valid_for_any_wallet(data, configured):
            logger.warning("payment notify: invalid signature, unknown/foreign label=%r", label)
            return {"ok": False, "reason": "invalid_signature"}
        logger.info("payment notify: signature ok but no matching payment for label=%r — ignoring", label)
        return {"ok": True, "reason": "unknown_label"}

    secret = secret_for_wallet(payment.wallet, configured)
    if not _verify_yumoney_signature(data, secret):
        logger.warning(
            "payment notify: invalid signature for label=%s wallet=%s", label, payment.wallet
        )
        return {"ok": False, "reason": "invalid_signature"}

    # An intent TTL closes the checkout UI, not the right to receive a paid transfer.
    # Durable relays may deliver after polling has marked the intent expired.
    if payment.status not in ("pending", "expired"):
        # Duplicate notification for an already-settled payment — respond 200, do nothing.
        logger.info("payment notify: payment %s already %s — idempotent", payment.id, payment.status)
        return {"ok": True, "reason": "already_processed"}

    codepro = (data.get("codepro") or "false").strip().lower()
    unaccepted = (data.get("unaccepted") or "false").strip().lower()
    currency = (data.get("currency") or "643").strip()

    if codepro == "true":
        logger.warning("payment notify: codepro=true for payment=%s — protected code, funds withheld", payment.id)
        return {"ok": True, "reason": "codepro"}
    if unaccepted == "true":
        logger.warning("payment notify: unaccepted=true for payment=%s", payment.id)
        return {"ok": True, "reason": "unaccepted"}
    if currency != "643":
        logger.warning("payment notify: unexpected currency=%s for payment=%s", currency, payment.id)
        return {"ok": True, "reason": "bad_currency"}

    if operation_id:
        dup_result = await db.execute(
            select(Payment.id).where(Payment.operation_id == operation_id)
        )
        if dup_result.scalar_one_or_none():
            logger.info("payment notify: duplicate operation_id=%s", operation_id)
            return {"ok": True, "reason": "duplicate_operation"}

    try:
        received = float(data.get("withdraw_amount") or data.get("amount") or 0)
    except (TypeError, ValueError):
        received = 0.0

    expected = float(payment.amount)
    tolerance = settings.YUMONEY_AMOUNT_TOLERANCE
    if expected > 0 and received < expected * tolerance:
        logger.warning(
            "payment notify: amount mismatch label=%s expected=%.2f got=%.2f (min=%.2f) — marking failed",
            label, expected, received, expected * tolerance,
        )
        payment.status = "failed"
        payment.raw_response = str(data)
        await db.commit()
        return {"ok": True, "reason": "amount_mismatch"}

    return await _finish_paid_payment(
        db, payment, received=received, operation_id=operation_id or None,
        raw=str(data), completed_at=yumoney_datetime_from_notification(data) or datetime.utcnow(),
    )


async def _finish_paid_payment(
    db: AsyncSession, payment: Payment, *, received: float, operation_id: str | None,
    raw: str, completed_at: datetime,
) -> dict:
    payment.status = "completed"
    payment.completed_at = completed_at
    payment.operation_id = operation_id or None
    payment.paid_amount = round(received, 2)
    payment.raw_response = raw
    if not payment.support_code:
        # Уникальный код для письма / ручной выдачи в админке
        for _ in range(8):
            code = generate_support_code()
            exists = await db.execute(
                select(Payment.id).where(Payment.support_code == code)
            )
            if exists.scalar_one_or_none() is None:
                payment.support_code = code
                break
        if not payment.support_code:
            payment.support_code = f"SV-{secrets.token_hex(4).upper()}"
    await db.flush()

    if payment.promo_code:
        promo_result = await db.execute(
            select(PromoCode).where(PromoCode.code == payment.promo_code).with_for_update()
        )
        promo = promo_result.scalar_one_or_none()
        if promo:
            promo.use_count += 1
        user_result = await db.execute(select(User).where(User.id == payment.user_id))
        applied_user = user_result.scalar_one_or_none()
        if applied_user and getattr(applied_user, "pending_promo_code", None) == payment.promo_code:
            applied_user.pending_promo_code = None

    subscription = None
    subscription_ok = False
    try:
        async with db.begin_nested():
            subscription = await _activate_subscription(db, payment)
            payment.subscription_applied = True
            await db.flush()
        subscription_ok = True
        await db.commit()
    except Exception:
        logger.exception(
            "payment notify: activate failed payment=%s — money kept, support_code=%s",
            payment.id,
            payment.support_code,
        )
        payment.subscription_applied = False
        await db.commit()

    if subscription_ok:
        from app.services.subscription_service import invalidate_vpn_access_cache
        invalidate_vpn_access_cache()
        from app.services.referral_service import apply_referral_reward_after_payment
        try:
            await apply_referral_reward_after_payment(db, payment)
        except Exception:
            logger.exception("payment notify: referral reward failed payment=%s", payment.id)

    result = await db.execute(select(User).where(User.id == payment.user_id))
    user = result.scalar_one_or_none()
    if subscription_ok and user:
        try:
            from app.services.vpn_kick import restore_user_vpn_dataplane

            await restore_user_vpn_dataplane(db, user)
        except Exception:
            logger.exception("payment notify: restore dataplane failed payment=%s", payment.id)
    if user:
        expires = None
        if subscription is not None:
            expires = subscription.expires_at
        else:
            sub_result = await db.execute(
                select(Subscription)
                .where(Subscription.user_id == payment.user_id, Subscription.status == "active")
                .order_by(Subscription.expires_at.desc())
            )
            latest = sub_result.scalars().first()
            if latest:
                expires = latest.expires_at
            else:
                from app.services.subscription_kinds import plan_expires_at

                expires = plan_expires_at(datetime.utcnow(), payment.plan_type)
        try:
            send_subscription_activated_email(
                user.email,
                payment.plan_type,
                expires,
                support_code=payment.support_code,
                subscription_ok=subscription_ok,
            )
        except Exception:
            logger.exception("payment notify: email failed payment=%s", payment.id)

    logger.info(
        "payment notify: payment=%s completed applied=%s code=%s",
        payment.id,
        subscription_ok,
        payment.support_code,
    )
    return {"ok": True, "reason": "completed"}


async def process_rollypay_notification(db: AsyncSession, body: bytes, timestamp: str, signature: str) -> dict:
    """Подпись проверяется по сырому телу. Тестовый счёт подписку не выдаёт."""
    import time
    from app.services.rollypay_gateway import verify_signature

    if not verify_signature(body, timestamp, signature, settings.ROLLYPAY_SIGNING_SECRET, now=time.time()):
        return {"ok": False, "reason": "invalid_signature"}
    try:
        event = json.loads(body.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        return {"ok": False, "reason": "invalid_signature"}
    if not isinstance(event, dict):
        return {"ok": False, "reason": "invalid_signature"}
    if event.get("test") is True:
        return {"ok": True, "reason": "test_ignored"}

    order_id = str(event.get("order_id") or "")
    status = str(event.get("status") or "")
    payment_id = str(event.get("payment_id") or "")
    if not order_id.startswith("silent_"):
        return {"ok": True, "reason": "unknown_order"}
    result = await db.execute(
        select(Payment).where(Payment.yumoney_label == order_id).with_for_update()
    )
    payment = result.scalar_one_or_none()
    if payment is None or payment.wallet != "rollypay":
        return {"ok": True, "reason": "unknown_order"}
    if payment.operation_id and payment_id and payment.operation_id != payment_id:
        logger.warning("rollypay notify: payment id mismatch label=%s", order_id)
        return {"ok": True, "reason": "mismatch"}

    if status in ("canceled", "expired") and payment.status == "pending":
        payment.status = "expired" if status == "expired" else "failed"
        await db.commit()
        return {"ok": True, "reason": status}
    if status in ("refunded", "chargeback") and payment.status == "completed":
        payment.status = status
        await db.commit()
        logger.warning("rollypay notify: %s after payment label=%s", status, order_id)
        return {"ok": True, "reason": status}
    if status != "paid":
        return {"ok": True, "reason": "ignored"}
    if payment.status not in ("pending", "expired"):
        return {"ok": True, "reason": "already_processed"}
    if str(event.get("currency") or "") != "RUB":
        return {"ok": True, "reason": "bad_currency"}
    try:
        received = float(event.get("amount") or 0)
    except (TypeError, ValueError):
        received = 0.0
    expected = float(payment.amount)
    if expected > 0 and received + 0.009 < expected:
        payment.status = "failed"
        await db.commit()
        logger.warning("rollypay notify: amount mismatch label=%s", order_id)
        return {"ok": True, "reason": "amount_mismatch"}
    return await _finish_paid_payment(
        db, payment, received=received, operation_id=payment_id or payment.operation_id,
        raw=body.decode("utf-8", "replace")[:4000], completed_at=datetime.utcnow(),
    )


async def get_payment_status(db: AsyncSession, user: User, label: str) -> dict:
    """Read-only status lookup for client polling. Lazily expires stale pending intents."""
    result = await db.execute(
        select(Payment).where(Payment.yumoney_label == label, Payment.user_id == user.id)
    )
    payment = result.scalar_one_or_none()
    if not payment:
        raise ValueError("not_found")

    if payment.status == "pending":
        created = payment.created_at or datetime.utcnow()
        ttl = timedelta(minutes=settings.YUMONEY_PAYMENT_TTL_MINUTES)
        first_payment_promo = False
        if getattr(payment, "promo_code", None):
            result = await db.execute(select(PromoCode).where(PromoCode.code == payment.promo_code))
            promo = result.scalar_one_or_none()
            first_payment_promo = bool(promo and getattr(promo, "first_payment_only", False))
        if datetime.utcnow() - created > ttl and not first_payment_promo:
            payment.status = "expired"
            await db.commit()

    details = {}
    if payment.status == "completed" and getattr(payment, "subscription_applied", False):
        from app.services.subscription_service import device_plan_for_subscription, effective_device_limit
        result = await db.execute(select(Subscription).where(
            Subscription.user_id == user.id, Subscription.status == "active",
        ).order_by(Subscription.expires_at.desc()))
        subscriptions = result.scalars().all()
        current = subscriptions[0] if subscriptions else None
        if current:
            device_plan = device_plan_for_subscription(current, subscriptions)
            details = {"expires_at": current.expires_at.isoformat() + "Z",
                       "max_devices": effective_device_limit(user, device_plan)}
    return {
        "label": payment.yumoney_label,
        "status": payment.status,
        "plan_type": payment.plan_type,
        "amount": float(payment.amount),
        "subscription_applied": getattr(payment, "subscription_applied", None),
        **details,
    }
