"""Admin helpers: support-code lookup, orphan payments, user subscription history."""
from __future__ import annotations

import logging
from datetime import datetime

from sqlalchemy import select, func, or_, case, cast, String as SAString
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User, Payment, Subscription
from app.services.payment_service import normalize_support_code
from app.services.subscription_service import (
    get_display_subscription,
    device_plan_for_subscription,
    effective_device_limit,
    grant_manual_subscription,
    user_in_test_mode,
    is_user_admin,
    TEST_PLAN,
    TRIAL_PLAN,
)
from app.services.subscription_kinds import (
    DEFAULT_MAX_DEVICES,
    FIVE_DEVICE_MAX,
    REFERRAL_PLAN,
    PAID_STACK_SKIP_PLANS,
    devices_for_plan,
    normalize_subscription_filter,
)
from app.services.payment_manual_activate import can_manual_activate

logger = logging.getLogger(__name__)

BOOTSTRAP_EMAIL = "__bootstrap__@silent.local"


def _live_subscription_user_ids(
    *,
    plan_types: tuple[str, ...] | None = None,
    exclude_plans: tuple[str, ...] = (),
    amount_zero: bool | None = None,
):
    """Пользователи с живой подпиской; опционально по плану / amount_paid."""
    q = select(Subscription.user_id).where(
        Subscription.status == "active",
        Subscription.expires_at > datetime.utcnow(),
    )
    if plan_types:
        q = q.where(Subscription.plan_type.in_(plan_types))
    if exclude_plans:
        q = q.where(Subscription.plan_type.notin_(exclude_plans))
    if amount_zero is True:
        q = q.where(Subscription.amount_paid == 0)
    elif amount_zero is False:
        q = q.where(Subscription.amount_paid > 0)
    return q.distinct()


def _user_ids_best_kind(*kinds: str):
    """user_id по живым планам. paid = есть покупка; referral = купивший invitee с живым бонусом."""
    from app.models import ReferralReward

    now = datetime.utcnow()
    live = (
        select(
            Subscription.user_id.label("uid"),
            Subscription.plan_type.label("plan_type"),
            Subscription.amount_paid.label("amount_paid"),
        )
        .where(
            Subscription.status == "active",
            Subscription.expires_at > now,
            Subscription.plan_type != TEST_PLAN,
        )
        .subquery()
    )
    parts = []
    if "trial" in kinds:
        parts.append(
            select(live.c.uid).where(live.c.plan_type == TRIAL_PLAN).distinct()
        )
    if "paid" in kinds:
        parts.append(
            select(live.c.uid)
            .where(
                live.c.amount_paid > 0,
                live.c.plan_type.notin_((TRIAL_PLAN, TEST_PLAN, REFERRAL_PLAN)),
            )
            .distinct()
        )
    if "granted" in kinds:
        # Выдача без живой покупки (иначе пользователь в paid)
        paid_uids = (
            select(live.c.uid)
            .where(
                live.c.amount_paid > 0,
                live.c.plan_type.notin_((TRIAL_PLAN, TEST_PLAN, REFERRAL_PLAN)),
            )
            .distinct()
        )
        parts.append(
            select(live.c.uid)
            .where(
                live.c.amount_paid == 0,
                live.c.plan_type.notin_((TRIAL_PLAN, TEST_PLAN, REFERRAL_PLAN)),
                live.c.uid.notin_(paid_uids),
            )
            .distinct()
        )
    if "referral" in kinds:
        # Купил по реф.ссылке (rewarded invitee) и ещё жив +1 мес бонуса
        parts.append(
            select(live.c.uid)
            .where(live.c.plan_type == REFERRAL_PLAN)
            .where(
                live.c.uid.in_(
                    select(ReferralReward.invitee_id).where(ReferralReward.status == "rewarded")
                )
            )
            .distinct()
        )
    if not parts:
        return select(live.c.uid).where(False)
    if len(parts) == 1:
        return parts[0]
    return parts[0].union(*parts[1:])


def _user_ids_best_paid_plan(plan_type: str, devices: int | None = None):
    """Купившие с живым этим планом (amount>0), даже если сверху длиннее реф.бонус.

    monthly включает и monthly_5 (тот же срок, другой лимит устройств).
    """
    five_device_plan = f"{plan_type}_5"
    variants = (plan_type, five_device_plan)
    if devices == DEFAULT_MAX_DEVICES:
        variants = (plan_type,)
    elif devices == FIVE_DEVICE_MAX:
        variants = (five_device_plan,)
    return (
        select(Subscription.user_id)
        .where(
            Subscription.status == "active",
            Subscription.expires_at > datetime.utcnow(),
            Subscription.plan_type.in_(variants),
            Subscription.amount_paid > 0,
        )
        .distinct()
    )


def _plan_device_limit(plan_type):
    return case(
        (func.lower(func.trim(plan_type)).endswith("_5", autoescape=True), FIVE_DEVICE_MAX),
        else_=DEFAULT_MAX_DEVICES,
    )


def _user_device_limit(*, global_test: bool, include_expired: bool):
    plan = select(Subscription.plan_type).where(Subscription.user_id == User.id)
    if include_expired:
        # У кого доступ закончился, смотрим последний приобретённый или выданный тариф.
        plan = plan.where(Subscription.plan_type.notin_((TEST_PLAN, TRIAL_PLAN, REFERRAL_PLAN)))
        plan = plan.order_by(Subscription.started_at.desc())
    else:
        in_test_mode = User.test_mode_personal.is_(True)
        if global_test:
            in_test_mode = or_(in_test_mode, User.test_mode_excluded.is_(False))
        plan = plan.where(
            Subscription.status == "active",
            Subscription.expires_at > datetime.utcnow(),
            or_(Subscription.plan_type != TEST_PLAN, in_test_mode),
        ).order_by(Subscription.expires_at.desc())
    display_plan = plan.limit(1).correlate(User).scalar_subquery()
    device_plan = display_plan
    if not include_expired:
        tariff = plan.where(Subscription.plan_type.notin_(PAID_STACK_SKIP_PLANS))
        device_plan = case(
            (display_plan == REFERRAL_PLAN, tariff.limit(1).correlate(User).scalar_subquery()),
            else_=display_plan,
        )
    return case(
        (User.device_limit_override.in_((DEFAULT_MAX_DEVICES, FIVE_DEVICE_MAX)), User.device_limit_override),
        else_=_plan_device_limit(device_plan),
    )


def _orphan_payment_conditions(devices: int | None):
    conditions = [
        Payment.status == "completed",
        Payment.subscription_applied.is_(False),
        Payment.support_code.is_not(None),
    ]
    if devices is not None:
        conditions.append(_plan_device_limit(Payment.plan_type) == devices)
    return conditions


def _vpn_access_clause(*, global_test: bool, admin_email: str):
    live_sub = _live_subscription_user_ids()
    if global_test:
        return or_(
            User.is_admin.is_(True),
            func.lower(User.email) == admin_email,
            User.test_mode_excluded.is_(False),
            User.id.in_(live_sub),
        )
    return or_(
        User.is_admin.is_(True),
        func.lower(User.email) == admin_email,
        User.test_mode_personal.is_(True),
        User.id.in_(live_sub),
    )


def _user_brief(user: User, *, admin: bool, in_test: bool, sub: Subscription | None) -> dict:
    return {
        "id": str(user.id),
        "display_id": user.display_id,
        "email": user.email,
        "is_verified": user.is_verified,
        "is_active": user.is_active,
        "is_admin": admin,
        "is_test_user": bool(getattr(user, "test_mode_personal", False)),
        "test_mode_excluded": bool(getattr(user, "test_mode_excluded", False)),
        "in_test_mode": in_test,
        "subscription": {
            "active": True if admin or in_test else (sub.is_active if sub else False),
            "plan": "unlimited" if admin else ("test" if in_test else (sub.plan_type if sub else None)),
            "expires_at": None if admin or in_test else (sub.expires_at if sub else None),
            "started_at": None if admin or in_test else (sub.started_at if sub else None),
        },
    }


def _payment_dict(p: Payment) -> dict:
    from app.services.yumoney_datetime import yumoney_datetime_from_raw_response

    # Предпочитаем время из оповещения ЮMoney (в т.ч. для старых платежей в raw_response).
    yumoney_at = yumoney_datetime_from_raw_response(getattr(p, "raw_response", None))
    completed_at = yumoney_at or p.completed_at
    return {
        "id": str(p.id),
        "plan_type": p.plan_type,
        "amount": float(p.amount),
        "paid_amount": float(p.paid_amount) if p.paid_amount is not None else None,
        "status": p.status,
        "support_code": p.support_code,
        "subscription_applied": bool(getattr(p, "subscription_applied", False)),
        "manual_activated_at": p.manual_activated_at,
        "yumoney_label": p.yumoney_label,
        "created_at": p.created_at,
        "completed_at": completed_at,
    }


async def lookup_payment_by_support_code(db: AsyncSession, raw_code: str) -> dict | None:
    code = normalize_support_code(raw_code)
    if not code:
        return None
    result = await db.execute(select(Payment).where(Payment.support_code == code))
    payment = result.scalar_one_or_none()
    if not payment:
        # допускаем поиск без дефисов
        compact = code.replace("-", "")
        result = await db.execute(select(Payment).where(Payment.support_code.is_not(None)))
        for p in result.scalars().all():
            if (p.support_code or "").replace("-", "").upper() == compact:
                payment = p
                break
    if not payment:
        return None

    user_result = await db.execute(select(User).where(User.id == payment.user_id))
    user = user_result.scalar_one_or_none()
    if not user:
        return None

    admin = is_user_admin(user)
    in_test = await user_in_test_mode(user, db)
    sub = await get_display_subscription(db, user, in_test_mode=in_test)
    return {
        "payment": _payment_dict(payment),
        "user": _user_brief(user, admin=admin, in_test=in_test, sub=sub),
        "needs_activation": can_manual_activate(
            status=payment.status,
            applied=bool(getattr(payment, "subscription_applied", False)),
            is_admin=admin,
        ),
    }


async def activate_subscription_by_support_code(db: AsyncSession, raw_code: str) -> dict:
    from fastapi import HTTPException

    data = await lookup_payment_by_support_code(db, raw_code)
    if not data:
        raise HTTPException(status_code=404, detail="Код не найден")
    payment_id = data["payment"]["id"]
    result = await db.execute(select(Payment).where(Payment.id == payment_id))
    payment = result.scalar_one()
    user_result = await db.execute(select(User).where(User.id == payment.user_id))
    user = user_result.scalar_one()

    if is_user_admin(user):
        raise HTTPException(status_code=400, detail="Администратору подписка не нужна")

    if not can_manual_activate(
        status=payment.status,
        applied=bool(payment.subscription_applied),
        is_admin=False,
    ):
        if payment.subscription_applied:
            return {**data, "status": "already_active"}
        raise HTTPException(
            status_code=400,
            detail=f"Платёж в статусе «{payment.status}» вручную не выдаётся",
        )

    sub = await _grant_from_payment_row(db, user, payment)
    refreshed = await lookup_payment_by_support_code(db, payment.support_code or raw_code)
    return {**(refreshed or data), "status": "activated", "expires_at": sub.expires_at}


async def _grant_from_payment_row(db: AsyncSession, user: User, payment: Payment):
    result = await db.execute(select(Payment).where(Payment.id == payment.id)
                              .with_for_update().execution_options(populate_existing=True))
    payment = result.scalar_one()
    if payment.subscription_applied:
        from app.services.subscription_service import get_active_subscription
        current = await get_active_subscription(db, user)
        if current:
            return current
        raise ValueError("Подписка по этому платежу уже была выдана")
    now = datetime.utcnow()
    if (payment.status or "").lower() != "completed":
        payment.status = "completed"
        if payment.completed_at is None:
            payment.completed_at = now
        if payment.paid_amount is None:
            payment.paid_amount = payment.amount
        await db.flush()

    plan = (payment.plan_type or "").strip().lower()
    from app.services.payment_service import _activate_subscription
    sub = await _activate_subscription(db, payment)
    await db.flush()
    result = await db.execute(select(Payment).where(Payment.id == payment.id))
    payment = result.scalar_one()
    payment.subscription_applied = True
    payment.manual_activated_at = datetime.utcnow()
    await db.commit()
    from app.services.subscription_service import invalidate_vpn_access_cache
    invalidate_vpn_access_cache()
    try:
        from app.services.vpn_kick import restore_user_vpn_dataplane
        await restore_user_vpn_dataplane(db, user)
    except Exception as e:
        logger.warning("manual activate VPN restore failed: %s", e)
    try:
        from app.services.email_service import send_subscription_activated_email

        send_subscription_activated_email(
            user.email,
            plan,
            sub.expires_at,
            support_code=payment.support_code,
            subscription_ok=True,
        )
    except Exception as e:
        logger.warning("manual activate email failed: %s", e)
    return sub


async def activate_subscription_by_payment_id(db: AsyncSession, payment_id: str) -> dict:
    from fastapi import HTTPException
    from uuid import UUID

    try:
        pid = UUID(str(payment_id))
    except ValueError:
        raise HTTPException(status_code=400, detail="Некорректный id оплаты")
    result = await db.execute(select(Payment).where(Payment.id == pid))
    payment = result.scalar_one_or_none()
    if not payment:
        raise HTTPException(status_code=404, detail="Оплата не найдена")
    user_result = await db.execute(select(User).where(User.id == payment.user_id))
    user = user_result.scalar_one()
    if is_user_admin(user):
        raise HTTPException(status_code=400, detail="Администратору подписка не нужна")
    if not can_manual_activate(
        status=payment.status,
        applied=bool(payment.subscription_applied),
        is_admin=False,
    ):
        if payment.subscription_applied:
            return {"status": "already_active"}
        raise HTTPException(
            status_code=400,
            detail=f"Платёж в статусе «{payment.status}» вручную не выдаётся",
        )
    sub = await _grant_from_payment_row(db, user, payment)
    return {"status": "activated", "expires_at": sub.expires_at}


async def list_orphan_payments(db: AsyncSession, limit: int = 30, *, devices: int | None = None) -> list[dict]:
    """Оплаты completed без subscription_applied — кандидаты в поддержку."""
    result = await db.execute(
        select(Payment, User)
        .join(User, User.id == Payment.user_id)
        .where(*_orphan_payment_conditions(devices))
        .order_by(Payment.completed_at.desc().nullslast(), Payment.created_at.desc())
        .limit(limit)
    )
    out = []
    for payment, user in result.all():
        out.append({
            "payment": _payment_dict(payment),
            "user": {
                "id": str(user.id),
                "display_id": user.display_id,
                "email": user.email,
            },
        })
    return out


async def list_subscription_users(
    db: AsyncSession,
    *,
    q: str = "",
    page: int = 1,
    page_size: int = 50,
    filter_mode: str = "all",
    devices: int | None = None,
) -> dict:
    from app.services.test_mode_settings import is_registration_test_mode_enabled
    from app.config import settings

    global_test = await is_registration_test_mode_enabled(db)
    admin_email = settings.ADMIN_LOGIN.lower()
    page = max(1, page)
    qn = (q or "").strip().lower()
    # Поиск — все совпадения сразу (не «только текущая страница»).
    searching = bool(qn)
    page_size = min(500 if searching else 100, max(10, page_size if not searching else 500))
    offset = 0 if searching else (page - 1) * page_size

    base = select(User).where(User.email != BOOTSTRAP_EMAIL)
    if qn:
        like = f"%{qn}%"
        # display_id = str(uuid)[:8].upper() — в БД это не колонка, ищем по email и uuid
        uuid_text = cast(User.id, SAString)
        id8 = func.upper(func.substr(uuid_text, 1, 8))
        base = base.where(
            or_(
                func.lower(User.email).like(like),
                uuid_text.ilike(like),
                id8.like(f"%{qn.upper()}%"),
            )
        )

    access = _vpn_access_clause(global_test=global_test, admin_email=admin_email)
    mode = normalize_subscription_filter(filter_mode)
    paid_duration = mode in ("monthly", "two_months", "quarterly")

    if devices is not None and not paid_duration and mode != "unpaid":
        base = base.where(
            User.is_admin.is_(False),
            func.lower(User.email) != admin_email,
            _user_device_limit(global_test=global_test, include_expired=mode == "inactive") == devices,
        )

    if mode == "with_sub":
        # Покупки + выданные + любой живой реф.бонус (invitee и пригласивший)
        base = base.where(
            or_(
                User.id.in_(_user_ids_best_kind("paid", "granted", "referral")),
                User.id.in_(
                    _live_subscription_user_ids(plan_types=(REFERRAL_PLAN,))
                ),
            )
        )
    elif paid_duration:
        base = base.where(User.id.in_(_user_ids_best_paid_plan(mode, devices)))
    elif mode == "granted":
        # Как «Выданные» на дашборде: best live = admin grant (не referral_bonus)
        base = base.where(User.id.in_(_user_ids_best_kind("granted")))
    elif mode == "inactive":
        base = base.where(~access, User.is_admin.is_(False))
    elif mode == "unpaid":
        unpaid_subq = (
            select(Payment.user_id)
            .where(*_orphan_payment_conditions(devices))
            .distinct()
        )
        base = base.where(User.id.in_(unpaid_subq))
    elif mode == "referrals":
        # Купили по реф.ссылке и получили +1 мес (живой бонус) — не пригласившие
        base = base.where(User.id.in_(_user_ids_best_kind("referral")))
    elif mode == "trial":
        base = base.where(User.id.in_(_user_ids_best_kind("trial")))

    count_q = select(func.count()).select_from(base.subquery())
    total_matched = int((await db.execute(count_q)).scalar_one() or 0)

    ordered = base.order_by(
        case_admin_first(admin_email),
        User.created_at.desc(),
    )
    if mode in ("with_sub", "monthly", "two_months", "quarterly", "granted", "trial"):
        live_expires = (
            select(
                Subscription.user_id.label("uid"),
                func.max(Subscription.expires_at).label("exp"),
            )
            .where(
                Subscription.status == "active",
                Subscription.expires_at > datetime.utcnow(),
            )
            .group_by(Subscription.user_id)
            .subquery()
        )
        ordered = (
            base.outerjoin(live_expires, User.id == live_expires.c.uid)
            .order_by(
                case_admin_first(admin_email),
                live_expires.c.exp.desc().nullslast(),
                User.created_at.desc(),
            )
        )

    if searching:
        result = await db.execute(ordered.limit(min(500, total_matched or 500)))
        users = list(result.scalars().all())
        items = await _build_user_rows(db, users, global_test)
        total = len(items)
        return {
            "items": items,
            "page": 1,
            "page_size": total or page_size,
            "total": total,
            "pages": 1,
        }

    result = await db.execute(ordered.offset(offset).limit(page_size))
    users = list(result.scalars().all())
    items = await _build_user_rows(db, users, global_test)
    return {
        "items": items,
        "page": page,
        "page_size": page_size,
        "total": total_matched,
        "pages": max(1, (total_matched + page_size - 1) // page_size),
    }


def case_admin_first(admin_email: str):
    from sqlalchemy import case
    return case(
        ((User.is_admin == True) | (func.lower(User.email) == admin_email), 0),  # noqa: E712
        else_=1,
    )


async def _build_user_rows(db: AsyncSession, users: list[User], global_test: bool) -> list[dict]:
    if not users:
        return []
    user_ids = [u.id for u in users]
    subs_by_user: dict = {}
    for sub in (
        await db.execute(
            select(Subscription)
            .where(
                Subscription.user_id.in_(user_ids),
                Subscription.status == "active",
            )
            .order_by(Subscription.expires_at.desc())
        )
    ).scalars().all():
        subs_by_user.setdefault(sub.user_id, []).append(sub)

    pay_counts: dict = {}
    for uid, n in (
        await db.execute(
            select(Payment.user_id, func.count(Payment.id))
            .where(Payment.user_id.in_(user_ids), Payment.status == "completed")
            .group_by(Payment.user_id)
        )
    ).all():
        pay_counts[uid] = int(n)

    out = []
    for user in users:
        admin = is_user_admin(user)
        individual_test = bool(getattr(user, "test_mode_personal", False))
        excluded = bool(getattr(user, "test_mode_excluded", False))
        in_test = (not admin) and (individual_test or (global_test and not excluded))
        subscriptions = subs_by_user.get(user.id, [])
        sub = None
        for candidate in subscriptions:
            if not candidate.is_active:
                continue
            if candidate.plan_type == TEST_PLAN and not in_test:
                continue
            sub = candidate
            break
        brief = _user_brief(user, admin=admin, in_test=in_test, sub=sub)
        device_plan = device_plan_for_subscription(sub, subscriptions)
        brief["max_devices"] = effective_device_limit(user, device_plan)
        brief["plan_max_devices"] = devices_for_plan(device_plan)
        brief["payments_completed"] = pay_counts.get(user.id, 0)
        out.append(brief)
    return out


async def user_subscription_history(db: AsyncSession, user_id) -> dict:
    from fastapi import HTTPException
    import uuid

    uid = uuid.UUID(str(user_id))
    result = await db.execute(select(User).where(User.id == uid))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="Пользователь не найден")

    admin = is_user_admin(user)
    in_test = await user_in_test_mode(user, db)
    sub = await get_display_subscription(db, user, in_test_mode=in_test)

    payments = (
        await db.execute(
            select(Payment)
            .where(Payment.user_id == uid)
            .order_by(Payment.created_at.desc())
            .limit(100)
        )
    ).scalars().all()

    subscriptions = (
        await db.execute(
            select(Subscription)
            .where(Subscription.user_id == uid)
            .order_by(Subscription.started_at.desc())
            .limit(100)
        )
    ).scalars().all()

    return {
        "user": _user_brief(user, admin=admin, in_test=in_test, sub=sub),
        "payments": [_payment_dict(p) for p in payments],
        "subscriptions": [
            {
                "id": str(s.id),
                "plan_type": s.plan_type,
                "status": s.status,
                "amount_paid": float(s.amount_paid),
                "started_at": s.started_at,
                "expires_at": s.expires_at,
                "is_active_now": s.is_active,
                "promo_code": s.promo_code,
            }
            for s in subscriptions
        ],
    }
