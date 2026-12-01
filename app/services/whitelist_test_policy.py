"""Read-only opt-in projection of source candidates for isolated Android testing."""
import json

from app.services.routing_policy import MAX_EDITOR_DOMAINS, RUSSIAN_DOMAIN_ZONES, client_policy, normalize_domains
from app.services.whitelist_catalog import AGGREGATE_SUFFIXES


def build_catalog_test_policy(catalog: dict, active_policy: dict) -> dict:
    if not catalog or not catalog.get('entries'):
        raise ValueError('CatalogUnavailable')
    exact, suffix = set(), set()
    for entry in catalog['entries']:
        domain = normalize_domains([entry['value']])[0]
        if entry['kind'] == 'exact':
            exact.add(domain)
        elif entry['kind'] == 'suffix' and domain not in AGGREGATE_SUFFIXES:
            suffix.add(domain)
        else:
            raise ValueError('InvalidCatalogRule')
    suffix.update(domain for domain in normalize_domains(active_policy['direct_domains'], limit=MAX_EDITOR_DOMAINS)
                  if domain not in RUSSIAN_DOMAIN_ZONES)
    payload = client_policy({
        'direct_domains': normalize_domains(sorted(suffix), limit=MAX_EDITOR_DOMAINS),
        'direct_exact_domains': normalize_domains(sorted(exact)),
        'vpn_domains': normalize_domains(active_policy['vpn_domains']),
        'legacy_direct_domains': client_policy(active_policy)['direct_domains'],
    }, 'catalog-test')
    payload['catalog_revision'] = catalog['revision']
    payload['reachability'] = 'not_measured'
    if len(json.dumps(payload)) > 240000:
        raise ValueError('CatalogPolicyTooLarge')
    return payload
