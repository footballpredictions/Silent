"""Выбранный способ оплаты. Секретов здесь нет: yumoney, rollypay или mixed.

mixed — режим для разных сборок. Клиенту всегда уходит yumoney или rollypay,
имя режима наружу не отдаётся: старое приложение не знает третьего значения.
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


def normalize_provider(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text if text in PROVIDERS else YUMONEY


def normalize_mode(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text if text in MODES else YUMONEY


def provider_for_client(mode: str | None, app_version: str | None) -> str:
    """Что реально открыть этому приложению. Пустая и старая версия — ЮMoney."""
    chosen = normalize_mode(mode)
    if chosen != MIXED:
        return normalize_provider(chosen)
    parsed = parse_client_version(app_version)
    if parsed is not None and parsed >= NEW_PAYMENT_CLIENT:
        return ROLLYPAY
    return YUMONEY


async def get_payment_provider(db: AsyncSession) -> str:
    row = await db.get(AppSetting, PROVIDER_KEY)
    return normalize_mode(row.value if row else None)


async def resolve_payment_provider(db: AsyncSession, app_version: str | None) -> str:
    return provider_for_client(await get_payment_provider(db), app_version)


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
