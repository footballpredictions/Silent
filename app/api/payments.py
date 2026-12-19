import logging
from hmac import compare_digest

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel, Field
from typing import Literal, Optional

from app.database import get_db
from app.models import User, PromoCode
from app.core.deps import get_verified_user
from app.services.payment_service import (
    create_payment_intent,
    process_payment_notification,
    process_rollypay_notification,
    get_payment_status,
    preview_payment,
)
from app.services.rollypay_page import open_app_script
from app.services.shop_catalog import build_shop_plans
from app.services.payment_wallets import read_wallet_settings, relay_notification_keys
from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/payments", tags=["payments"])


class PaymentInitRequest(BaseModel):
    plan_type: str  # monthly, two_months, quarterly (+ yearly для старых клиентов)
    promo_code: Optional[str] = None
    provider: Literal["yumoney", "rollypay"] | None = None


class PromoCheckRequest(BaseModel):
    code: str
    plan_type: str


class PaymentVpnLeaseRequest(BaseModel):
    device_fingerprint: str = Field(min_length=1, max_length=255)
    resume_only: bool = False


@router.post("/vpn-lease")
async def issue_payment_vpn_lease(
    req: PaymentVpnLeaseRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    from app.services import payment_vpn_lease

    if not settings.PAYMENT_VPN_LEASE_ENABLED:
        raise HTTPException(404)
    fingerprint = req.device_fingerprint.strip()
    if not fingerprint:
        raise HTTPException(400, "Не удалось определить устройство для оплаты")
    try:
        lease = await payment_vpn_lease.issue(db, user, fingerprint, resume_only=req.resume_only)
    except payment_vpn_lease.LeaseExpired:
        raise HTTPException(410, "Начните новую попытку оплаты")
    except payment_vpn_lease.LeaseInUse:
        raise HTTPException(409, "На другом устройстве уже открыта оплата")
    except payment_vpn_lease.LeaseQuotaExceeded as exc:
        raise HTTPException(429, "Слишком много попыток оплаты. Повторите позже.",
                            headers={"Retry-After": str(exc.retry_after)})
    return JSONResponse(lease, headers={"Cache-Control": "no-store"})


@router.post("/preview")
async def payment_preview(
    req: PaymentInitRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Read-only quote. Recomputed at settlement; no payment or promo use is created."""
    try:
        return await preview_payment(db, user, req.plan_type, req.promo_code)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/init")
async def init_payment(
    req: PaymentInitRequest,
    request: Request,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await create_payment_intent(
            db, user, req.plan_type, req.promo_code,
            app_version=request.headers.get("x-app-version"),
            requested_provider=req.provider,
        )
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        logger.error("payment init failed: %s", e)
        raise HTTPException(status_code=503, detail="Оплата временно недоступна, попробуйте позже")


@router.get("/status/{label}")
async def payment_status(
    label: str,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    """Client polls this after opening the QuickPay link to learn when the webhook lands."""
    try:
        return await get_payment_status(db, user, label)
    except ValueError:
        raise HTTPException(status_code=404, detail="Платёж не найден")


@router.post("/yumoney/notify")
async def yumoney_notify(request: Request, db: AsyncSession = Depends(get_db)):
    """YuMoney calls this webhook (HTTP notification) after a payment attempt."""
    form_data = await request.form()
    data = dict(form_data)
    result = await process_payment_notification(db, data)
    if not result["ok"]:
        # Invalid signature — never acknowledge, so a forged notification can't be "confirmed" by retrying.
        raise HTTPException(status_code=400, detail="invalid signature")
    # Always 200 for anything with a valid signature — prevents YuMoney retry storms
    # for cases we've already understood (duplicate, ignored, amount mismatch, etc).
    return {"status": "ok", "reason": result["reason"]}


@router.get("/yumoney/relay-keys", include_in_schema=False)
async def yumoney_relay_keys(request: Request, db: AsyncSession = Depends(get_db)):
    """Dedicated read-only service credential for the notification receiver."""
    token = settings.YUMONEY_RELAY_SYNC_TOKEN
    supplied = request.headers.get("Authorization", "")
    if not token or not compare_digest(supplied.encode(), f"Bearer {token}".encode()):
        raise HTTPException(status_code=404, detail="Not found")
    _, managed = await read_wallet_settings(db)
    return JSONResponse(
        {"secrets": relay_notification_keys(managed)}, headers={"Cache-Control": "no-store"},
    )


@router.get("/success-page", response_class=HTMLResponse)
async def success_page():
    """Public page YuMoney's successURL points the browser to after payment.

    Purely informational — the client app confirms completion itself via
    GET /payments/status/{label} polling, independent of whether the user
    actually returns to this page.
    """
    return HTMLResponse(_PAYMENT_SUCCESS_HTML)


_PAYMENT_SUCCESS_HTML = """<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Silent VPN — Оплата принята</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{background:#0a0a0a;font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px}
  .card{background:#111;border:1px solid #222;border-radius:16px;padding:48px 40px;max-width:480px;width:100%;text-align:center}
  .icon{width:72px;height:72px;background:#22c55e22;border-radius:50%;display:flex;align-items:center;justify-content:center;margin:0 auto 24px;font-size:32px;color:#22c55e}
  .brand{color:#fff;font-size:13px;font-weight:700;letter-spacing:3px;margin-bottom:32px;opacity:0.5}
  h1{color:#fff;font-size:22px;font-weight:700;margin-bottom:16px}
  p{color:#888;font-size:15px;line-height:1.7}
  a.btn{color:#fff;text-decoration:none;font-size:16px;display:inline-block;margin-top:28px;padding:12px 24px;border:1px solid #22c55e;border-radius:12px;background:#22c55e22}
  .hint{margin-top:24px;color:#555;font-size:13px}
</style>
</head>
<body>
<div class="card">
  <div class="brand">SILENT VPN</div>
  <div class="icon">&#10003;</div>
  <h1>Оплата принята</h1>
  <p>Открываем приложение — подписка обновится на экране «Подписка».</p>
  <a class="btn" href="silentvpn://payment" id="openApp">Вернуться в Silent VPN</a>
  <p class="hint" id="hint">Если приложение не открылось — нажмите кнопку выше.</p>
</div>
""" + open_app_script() + """
</body>
</html>"""


@router.post("/promo/check")
async def check_promo(
    req: PromoCheckRequest,
    user: User = Depends(get_verified_user),
    db: AsyncSession = Depends(get_db),
):
    from datetime import datetime
    result = await db.execute(
        select(PromoCode).where(
            PromoCode.code == req.code.strip().upper(),
            PromoCode.is_active == True,
        )
    )
    promo = result.scalar_one_or_none()
    if not promo:
        raise HTTPException(status_code=404, detail="Промокод не найден или уже использован")
    if promo.use_count >= promo.max_uses:
        raise HTTPException(status_code=400, detail="Промокод исчерпан")
    if promo.expires_at and promo.expires_at <= datetime.utcnow():
        raise HTTPException(status_code=400, detail="Промокод истёк")
    if promo.first_payment_only:
        from app.services.promo_service import has_completed_payment
        if await has_completed_payment(db, user.id):
            raise HTTPException(status_code=400, detail="Промокод доступен только для первой оплаты")

    price_map = {
        "monthly": settings.PRICE_MONTHLY,
        "two_months": settings.PRICE_TWO_MONTHS,
        "quarterly": settings.PRICE_QUARTERLY,
        "yearly": settings.PRICE_YEARLY,
        "monthly_5": settings.PRICE_MONTHLY_5,
        "two_months_5": settings.PRICE_TWO_MONTHS_5,
        "quarterly_5": settings.PRICE_QUARTERLY_5,
    }
    if req.plan_type not in price_map:
        raise HTTPException(status_code=400, detail="Неизвестный тариф")
    original = price_map[req.plan_type]
    discounted = round(original * (1 - promo.discount_percent / 100), 2)
    user.pending_promo_code = promo.code
    await db.commit()

    return {
        "code": promo.code,
        "discount_percent": promo.discount_percent,
        "extra_days": promo.extra_days,
        "original_price": original,
        "discounted_price": discounted,
    }


@router.post("/rollypay/notify")
async def rollypay_notify(request: Request, db: AsyncSession = Depends(get_db)):
    """RollyPay webhook. Подпись считается по сырому телу, поэтому тело не пересобирается."""
    body = await request.body()
    if len(body) > 32768:
        raise HTTPException(status_code=413, detail="body too large")
    result = await process_rollypay_notification(
        db, body, request.headers.get("x-timestamp", ""), request.headers.get("x-signature", ""),
    )
    if not result["ok"]:
        raise HTTPException(status_code=403, detail="invalid signature")
    return {"status": "ok", "reason": result["reason"]}


@router.get("/cancel-page", response_class=HTMLResponse)
async def cancel_page():
    """RollyPay opens this after a cancelled payment. No logo placeholder."""
    from app.services.rollypay_page import PAGE

    return HTMLResponse(PAGE, headers={"Cache-Control": "no-store"})


@router.get("/rollypay", response_class=HTMLResponse)
async def rollypay_stub_page():
    """Старый адрес заглушки. Картинки больше нет, сразу возврат в приложение."""
    from app.services.rollypay_page import PAGE

    return HTMLResponse(PAGE, headers={"Cache-Control": "no-store"})


@router.get("/provider")
async def payment_provider(request: Request, db: AsyncSession = Depends(get_db)):
    """Какой способ оплаты открыть этому приложению. Секретов и номеров кошельков нет."""
    from app.services.payment_provider import get_payment_provider, payment_options

    return JSONResponse(
        payment_options(await get_payment_provider(db), request.headers.get("x-app-version")),
        headers={"Cache-Control": "no-store"},
    )


@router.get("/plans")
async def get_plans(all: bool = False):
    """Тарифы магазина.

    По умолчанию только 3-устройственные (старые клиенты 1.0.167 и ниже).
    Новые клиенты: GET /payments/plans?all=1 — плюс тарифы на 5 устройств.
    """
    return build_shop_plans(include_five_device=bool(all))
