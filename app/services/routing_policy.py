"""Shared, versioned domain routing policy. No per-client routing state lives here."""
import hashlib
import ipaddress
import json
import re
from urllib.parse import urlsplit

from app.services.routing_policy_defaults import DIRECT_DOMAINS, VPN_DOMAINS

KEY = "routing_policy_v1"
MAX_DOMAINS = 2000
MAX_EDITOR_DOMAINS = 4096
RUSSIAN_DOMAIN_ZONES = frozenset({
    'ru', 'su', 'xn--p1ai', 'moscow', 'tatar', 'xn--80adxhks', 'xn--80asehdb',
    'xn--80aswg', 'xn--c1avg', 'xn--d1acj3b', 'xn--p1acf', 'yandex',
})


def normalize_domains(values: list[str], *, limit: int = MAX_DOMAINS) -> list[str]:
    if not isinstance(values, list) or len(values) > limit:
        raise ValueError(f"Слишком много сайтов (максимум {limit})")
    result = set()
    for value in values:
        if not isinstance(value, str) or len(value) > 1024:
            raise ValueError("Укажите домен или адрес сайта")
        value = value.strip()
        if not value:
            continue
        if "://" in value:
            url = urlsplit(value)
            if url.scheme not in ("http", "https") or url.username or url.password or not url.hostname:
                raise ValueError("Укажите HTTP/HTTPS адрес сайта")
            value = url.hostname
        value = value.removeprefix("*.").strip(".").lower()
        try:
            value = value.encode("idna").decode("ascii")
        except UnicodeError as exc:
            raise ValueError("Некорректный домен") from exc
        try:
            ipaddress.ip_address(value)
        except ValueError:
            pass
        else:
            raise ValueError("Укажите домен, а не IP-адрес")
        if len(value) > 253 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                                   for label in value.split(".")):
            raise ValueError("Некорректный домен: " + value)
        if "." not in value and value not in RUSSIAN_DOMAIN_ZONES:
            raise ValueError("Укажите полный домен: " + value)
        result.add(value)
    return sorted(result)


def build_policy(direct_domains: list[str], vpn_domains: list[str], *,
                 allow_legacy_direct_zones: bool = False,
                 direct_exact_domains: list[str] | None = None) -> dict:
    direct = normalize_domains(direct_domains, limit=MAX_EDITOR_DOMAINS)
    if not allow_legacy_direct_zones:
        direct = [domain for domain in direct if domain not in RUSSIAN_DOMAIN_ZONES]
    payload = {"schema_version": 1, "direct_domains": direct,
               "vpn_domains": normalize_domains(vpn_domains)}
    if direct_exact_domains is not None:
        payload["direct_exact_domains"] = [domain for domain in normalize_domains(direct_exact_domains, limit=MAX_EDITOR_DOMAINS)
                                           if domain not in RUSSIAN_DOMAIN_ZONES]
    return stamp_policy(payload)


def stamp_policy(payload: dict) -> dict:
    payload["revision"] = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    payload["refresh_seconds"] = 300
    if len(json.dumps(payload)) > 240000:
        raise ValueError("Список сайтов слишком большой")
    return payload


def compact_suffixes(domains: list[str]) -> list[str]:
    if len(domains) <= MAX_DOMAINS:
        return domains
    known = set(domains)
    compacted = []
    for domain in domains:
        labels = domain.split(".")
        if not any(".".join(labels[i:]) in known for i in range(1, len(labels))):
            compacted.append(domain)
    return compacted


def client_policy(policy: dict, profile: str | None = None) -> dict:
    domains = policy["direct_domains"]
    exact = policy.get("direct_exact_domains", [])
    if profile != "unified":
        known = set(domains)
        pinned = [domain for domain in policy.get("legacy_direct_domains", []) if domain in known]
        pinned_set = set(pinned)
        domains = sorted((pinned + [domain for domain in compact_suffixes(domains) if domain not in pinned_set])[:MAX_DOMAINS])
        exact = exact[:MAX_DOMAINS]
    payload = {
        "schema_version": 1,
        "direct_domains": domains,
        "vpn_domains": policy["vpn_domains"],
    }
    if profile:
        payload.update(profile=profile, direct_exact_domains=exact)
    return stamp_policy(payload)


def policy_from_record(data: dict) -> dict:
    policy = build_policy(data["direct_domains"], data["vpn_domains"],
                          direct_exact_domains=data.get("direct_exact_domains"))
    if data.get("catalog_imported") is True:
        policy["catalog_imported"] = True
        policy["legacy_direct_domains"] = normalize_domains(data.get("legacy_direct_domains", []))
    return policy


async def load_policy(db) -> dict:
    from sqlalchemy import select
    from app.models import AppSetting
    row = (await db.execute(select(AppSetting).where(AppSetting.key == KEY))).scalar_one_or_none()
    if row:
        return policy_from_record(json.loads(row.value))
    return build_policy(DIRECT_DOMAINS, VPN_DOMAINS)


async def save_policy(db, direct_domains: list[str] | None = None, vpn_domains: list[str] | None = None,
                      *, direct_exact_domains: list[str] | None = None,
                      catalog: dict | None = None, expected_revision: str | None = None) -> dict:
    from sqlalchemy import select
    from app.models import AppSetting
    row = (await db.execute(select(AppSetting).where(AppSetting.key == KEY).with_for_update())).scalar_one_or_none()
    previous = policy_from_record(json.loads(row.value)) if row else build_policy(DIRECT_DOMAINS, VPN_DOMAINS)
    if expected_revision is not None and expected_revision != previous["revision"]:
        raise PolicyChanged()
    if catalog is not None:
        from app.services.whitelist_catalog import AGGREGATE_SUFFIXES, SOURCES
        if previous.get("catalog_imported"):
            return previous
        direct_domains = set(previous["direct_domains"])
        exact = set(previous.get("direct_exact_domains", []))
        entries = catalog.get("entries")
        sources = catalog.get("sources", {})
        if not entries or any(not sources.get(source.id, {}).get("entries") for source in SOURCES):
            raise ValueError("Снимок каталога недоступен")
        for entry in entries:
            domain = normalize_domains([entry["value"]])[0]
            if domain in AGGREGATE_SUFFIXES or domain in RUSSIAN_DOMAIN_ZONES:
                raise ValueError("Каталог содержит слишком широкое правило")
            if entry["kind"] == "suffix":
                direct_domains.add(domain)
            elif entry["kind"] == "exact":
                exact.add(domain)
            else:
                raise ValueError("Неизвестный тип правила каталога")
        direct_domains = sorted(direct_domains)
        direct_exact_domains = sorted(exact)
        vpn_domains = previous["vpn_domains"]
    if direct_exact_domains is None:
        direct_exact_domains = previous.get("direct_exact_domains")
    payload = build_policy(direct_domains, vpn_domains, direct_exact_domains=direct_exact_domains)
    client_policy(payload, "unified")
    if catalog is not None or previous.get("catalog_imported"):
        payload["catalog_imported"] = True
        payload["legacy_direct_domains"] = previous.get("legacy_direct_domains", client_policy(previous)["direct_domains"])
    if row:
        row.value = json.dumps(payload)
    else:
        db.add(AppSetting(key=KEY, value=json.dumps(payload)))
    await db.commit()
    return payload


class PolicyChanged(ValueError):
    pass
