"""Выбранный способ оплаты. Секретов здесь нет: только yumoney или rollypay."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AppSetting

PROVIDER_KEY = "payment_provider"
AGREEMENT_KEY = "payment_agreement"
YUMONEY = "yumoney"
ROLLYPAY = "rollypay"
PROVIDERS = frozenset({YUMONEY, ROLLYPAY})


def normalize_provider(value: str | None) -> str:
    text = (value or "").strip().lower()
    return text if text in PROVIDERS else YUMONEY


async def get_payment_provider(db: AsyncSession) -> str:
    row = await db.get(AppSetting, PROVIDER_KEY)
    return normalize_provider(row.value if row else None)


async def set_payment_provider(db: AsyncSession, provider: str) -> str:
    chosen = normalize_provider(provider)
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
