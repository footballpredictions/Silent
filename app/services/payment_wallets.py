"""Wallet settings. Published payment links keep their original recipient."""
import json
from collections.abc import Callable

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.security import decrypt_value, encrypt_value
from app.models import AppSetting

MAX_WALLETS = 10
WALLET_SETTINGS_KEY = "yumoney_wallets_v1"


def environment_wallets() -> dict[int, dict]:
    wallets = {}
    for slot in range(1, MAX_WALLETS + 1):
        wallet = getattr(settings, f"YUMONEY_WALLET_{slot}").strip()
        if wallet:
            secret = getattr(settings, f"YUMONEY_SECRET_{slot}").strip() or settings.YUMONEY_SECRET
            wallets[slot] = {"wallet": wallet, "secret": secret}
    return wallets


async def read_wallet_settings(db: AsyncSession, *, update: bool = False):
    if update and db.get_bind().dialect.name == "postgresql":
        # A row lock cannot serialize the first insert of the settings row.
        await db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": WALLET_SETTINGS_KEY})
    row = await db.get(AppSetting, WALLET_SETTINGS_KEY, populate_existing=update)
    return row, json.loads(row.value) if row else {}


def active_wallets(managed: dict) -> list[dict]:
    slots = environment_wallets()
    for index, entry in managed.items():
        if entry.get("active_secret"):
            slots[int(index)] = {"wallet": entry["wallet"], "secret": decrypt_value(entry["active_secret"])}
    return [
        {**slots[slot], "enabled": not managed.get(str(slot), {}).get("disabled", False)}
        for slot in sorted(slots)
    ]


def wallet_status(managed: dict) -> list[dict]:
    environment = environment_wallets()
    rows = []
    for slot in range(1, MAX_WALLETS + 1):
        entry = managed.get(str(slot), {})
        fallback = environment.get(slot, {})
        active = bool(entry.get("active_secret") or fallback.get("secret"))
        rows.append({
            "slot": slot,
            "wallet": entry.get("wallet") or fallback.get("wallet", ""),
            "active": active,
            "enabled": active and not entry.get("disabled", False),
            "awaiting_test": bool(entry.get("pending_secret")),
            "managed": not fallback,
        })
    return rows


async def stage_wallet(db: AsyncSession, slot: int, wallet: str, secret: str) -> list[dict]:
    row, managed = await read_wallet_settings(db, update=True)
    environment = environment_wallets()
    previous = managed.get(str(slot), {})
    if slot in environment:
        raise ValueError("Этот слот настроен на сервере. Выберите свободный слот.")
    if previous.get("active_secret"):
        raise ValueError("Этот кошелёк уже принимает оплату. Для нового номера выберите свободный слот.")
    other_managed = [entry for index, entry in managed.items() if int(index) != slot]
    if any(item.get("wallet") == wallet for item in [*environment.values(), *other_managed]):
        raise ValueError("Этот номер уже используется в другом слоте.")
    other_keys = [item["secret"] for item in environment.values()]
    other_keys.extend(
        decrypt_value(entry[key])
        for entry in other_managed
        for key in ("active_secret", "pending_secret")
        if entry.get(key)
    )
    if secret in other_keys:
        raise ValueError("Укажите отдельное секретное слово из настроек этого кошелька.")

    managed[str(slot)] = {**previous, "wallet": wallet, "pending_secret": encrypt_value(secret)}
    value = json.dumps(managed)
    if row is None:
        db.add(AppSetting(key=WALLET_SETTINGS_KEY, value=value))
    else:
        row.value = value
    await db.commit()
    return wallet_status(managed)


async def set_wallet_enabled(db: AsyncSession, slot: int, enabled: bool) -> list[dict]:
    row, managed = await read_wallet_settings(db, update=True)
    entry = managed.get(str(slot), {})
    environment = environment_wallets().get(slot, {})
    if not (entry.get("active_secret") or environment.get("secret")):
        raise ValueError("Кошелёк ещё не готов принимать оплату.")
    entry["disabled"] = not enabled
    managed[str(slot)] = entry
    value = json.dumps(managed)
    if row is None:
        db.add(AppSetting(key=WALLET_SETTINGS_KEY, value=value))
    else:
        row.value = value
    await db.commit()
    return wallet_status(managed)


def relay_notification_keys(managed: dict) -> list[str]:
    return [
        decrypt_value(entry[key])
        for entry in managed.values()
        for key in ("active_secret", "pending_secret")
        if entry.get(key)
    ]


async def confirm_wallet_test(db: AsyncSession, verify: Callable[[str], bool]) -> bool:
    row, managed = await read_wallet_settings(db, update=True)
    for entry in managed.values():
        if pending := entry.get("pending_secret"):
            if verify(decrypt_value(pending)):
                entry["active_secret"] = entry.pop("pending_secret")
                row.value = json.dumps(managed)
                await db.commit()
                return True
    return False
