"""Server-owned, absolute payment tunnel lifetime. A user has one active lease."""

import hashlib
import json
import re
import time
import uuid
from hmac import compare_digest

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decrypt_value, encrypt_value, generate_token
from app.models import AppSetting, User


TTL_SECONDS = 120
REFILL_WINDOW_SECONDS = 15 * 60
MAX_PER_WINDOW = 3
PREFIX = "boot:pay:"
REF_PATTERN = re.compile(r"boot:pay:([0-9a-f]{32}):([A-Za-z0-9_-]{43})")


class LeaseQuotaExceeded(Exception):
    def __init__(self, retry_after: int):
        self.retry_after = retry_after


class LeaseInUse(Exception):
    pass


class LeaseExpired(Exception):
    pass


def _key(owner: uuid.UUID) -> str:
    return f"payment_vpn_lease:{owner.hex}"


async def issue(db: AsyncSession, user: User, fingerprint: str, *, resume_only: bool = False) -> dict:
    # Lock the existing account row, including when its first lease has no settings row yet.
    owner = user.id
    await db.execute(select(User.id).where(User.id == owner).with_for_update())
    now = int(time.time())
    row = await db.get(AppSetting, _key(owner), populate_existing=True)
    state = json.loads(row.value) if row else {}
    binding = hashlib.sha256(fingerprint.encode()).hexdigest()
    if state.get("expires_at", 0) > now:
        if not compare_digest(state["device"], binding):
            raise LeaseInUse()
        token = decrypt_value(state["secret"])
    else:
        if resume_only:
            raise LeaseExpired()
        recent = [t for t in state.get("starts", ()) if t > now - REFILL_WINDOW_SECONDS]
        if len(recent) >= MAX_PER_WINDOW:
            raise LeaseQuotaExceeded(recent[0] + REFILL_WINDOW_SECONDS - now)
        token = generate_token(32)
        state = {
            "id": uuid.uuid4().hex,
            "device": binding,
            "secret": encrypt_value(token),
            "expires_at": now + TTL_SECONDS,
            "starts": [*recent, now],
        }
        if row:
            row.value = json.dumps(state)
        else:
            db.add(AppSetting(key=_key(owner), value=json.dumps(state)))
    await db.commit()
    return {
        "device_ref": f"{PREFIX}{owner.hex}:{token}",
        "remaining_seconds": state["expires_at"] - now,
    }


async def authorize(db: AsyncSession, device_ref: str) -> dict | None:
    match = REF_PATTERN.fullmatch(device_ref)
    if not match:
        return None
    owner = uuid.UUID(hex=match[1])
    row = await db.get(AppSetting, _key(owner))
    if row is None:
        return None
    state = json.loads(row.value)
    expires_at = state["expires_at"]
    if not 0 < expires_at - int(time.time()) <= TTL_SECONDS:
        return None
    if not compare_digest(decrypt_value(state["secret"]), match[2]):
        return None
    active = await db.scalar(select(User.is_active).where(User.id == owner))
    return {"lease_id": state["id"], "expires_at": expires_at} if active else None
