"""Клиент сам держит хеши звонков — Улей не ждёт слоты issuer."""

HEADER = "x-device-owned-hashes"


def client_uses_device_hashes(headers) -> bool:
    if not headers:
        return False
    raw = None
    getter = getattr(headers, "get", None)
    if callable(getter):
        raw = getter(HEADER)
        if raw is None:
            raw = getter("X-Device-Owned-Hashes")
    return str(raw or "").strip() == "1"
