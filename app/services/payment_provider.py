"""Выбранный способ оплаты. Секретов здесь нет: yumoney, rollypay или mixed.

В mixed старые клиенты получают один провайдер, а новые могут выбрать его.
"""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting
from app.services.hive_slots import parse_client_version

PROVIDER_KEY = "payment_provider"
AGREEMENT_KEY = "payment_agreement"
YUMONEY = "yumoney"
ROLLYPAY = "rollypay"
MIXED = "mixed"
PROVIDERS = frozenset({YUMONEY, ROLLYPAY})
MODES = frozenset({YUMONEY, ROLLYPAY, MIXED})
# 1.0.179 — первые сборки с RollyPay. iPhone пока 1.0.171 и остаётся на ЮMoney.
NEW_PAYMENT_CLIENT = (1, 0, 179)
PAYMENT_CHOICE_CLIENT = (1, 0, 180)


def normalize_provider(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text if text in PROVIDERS else YUMONEY


def normalize_mode(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text if text in MODES else YUMONEY


def payment_options(mode: str | None, app_version: str | None) -> dict:
    """Keep the original provider field for clients without the chooser."""
    chosen = normalize_mode(mode)
    if chosen != MIXED:
        return {"provider": chosen}
    parsed = parse_client_version(app_version)
    result = {"provider": ROLLYPAY if parsed is not None and parsed >= NEW_PAYMENT_CLIENT else YUMONEY}
    if parsed is not None and parsed >= PAYMENT_CHOICE_CLIENT:
        result["providers"] = [YUMONEY, ROLLYPAY]
    return result


def provider_for_client(mode: str | None, app_version: str | None, requested: str | None = None) -> str:
    options = payment_options(mode, app_version)
    if requested is None:
        return options["provider"]
    parsed = parse_client_version(app_version)
    if parsed is None or parsed < PAYMENT_CHOICE_CLIENT:
        return options["provider"]
    if requested in options.get("providers", [options["provider"]]):
        return requested
    raise ValueError("Способ оплаты изменился. Выберите тариф ещё раз.")


async def get_payment_provider(db: AsyncSession) -> str:
    row = await db.get(AppSetting, PROVIDER_KEY)
    return normalize_mode(row.value if row else None)


async def resolve_payment_provider(
    db: AsyncSession, app_version: str | None, requested: str | None = None,
) -> str:
    return provider_for_client(await get_payment_provider(db), app_version, requested)


async def set_payment_provider(db: AsyncSession, provider: str) -> str:
    chosen = normalize_mode(provider)
    if chosen != (provider or "").strip().lower():
        raise ValueError("Неизвестный способ оплаты.")
    row = await db.get(AppSetting, PROVIDER_KEY)
    if row is None:
        db.add(AppSetting(key=PROVIDER_KEY, value=chosen))
    else:
        row.value = chosen
    await db.commit()
    return chosen


async def get_payment_agreement(db: AsyncSession) -> str:
    row = await db.get(AppSetting, AGREEMENT_KEY)
    return normalize_provider(row.value if row else None)


async def set_payment_agreement(db: AsyncSession, agreement: str) -> str:
    chosen = normalize_provider(agreement)
    if chosen != (agreement or "").strip().lower():
        raise ValueError("Неизвестное соглашение.")
    row = await db.get(AppSetting, AGREEMENT_KEY)
    if row is None:
        db.add(AppSetting(key=AGREEMENT_KEY, value=chosen))
    else:
        row.value = chosen
    await db.commit()
    return chosen
