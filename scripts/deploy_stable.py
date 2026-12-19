"""Полный деплой backend: app/ + ai/ + admin-ui/dist → хост VPS + restart api/nginx.

Живой Python — volume `./app` и `./ai` (как admin-ui). Recreate контейнера не откатывает код.
Не трогает wdtt.service.
"""
from __future__ import annotations

import io
import hashlib
import json
import argparse
import os
import subprocess
import sys
import time
import shlex
from pathlib import Path, PurePosixPath

from _deploy_common import BACKEND_ROOT, CONTAINER, REMOTE, connect, run
from deploy_hive_tunnel_broker import ACL_SOURCE, PRESENCE_SOURCE, install as install_tunnel_broker
from fix_tunnel_dnat import FIX_SH

PREFLIGHT_TESTS = (
    "scripts/test_node_profiles_unit.py",
    "scripts/test_routing_policy_unit.py",
    "scripts/test_nginx_http_api_unit.py",
    "scripts/test_cell_http_guard_unit.py",
    "scripts/test_admin_ui_cache_unit.py",
    "scripts/test_hive_capacity_regression_unit.py",
    "scripts/test_dashboard_online_consistency_unit.py",
    "scripts/test_hive_online_partial_unit.py",
    "scripts/test_email_relay_loop_unit.py",
    "scripts/test_email_smtp_unit.py",
    "scripts/test_admin_page_loading_unit.py",
    "scripts/test_deploy_stable_selection_unit.py",
    "scripts/test_vpn_kick_unit.py",
    "scripts/test_vpn_kick_storm_unit.py",
    "scripts/test_deleted_user_vpn_unit.py",
    "scripts/test_cell_agent_build_id_unit.py",
    "scripts/test_hive_cell_delete_unit.py",
    "scripts/test_hive_tunnel_broker_unit.py",
    "scripts/test_availability_refresh_unit.py",
    "scripts/test_availability_polling_unit.py",
    "scripts/test_availability_unit.py",
    "scripts/test_cell_relay_policy_unit.py",
    "scripts/test_availability_evidence_unit.py",
    "scripts/test_availability_client_evidence_unit.py",
    "scripts/test_availability_local_health_unit.py",
    "scripts/test_availability_local_probes_unit.py",
    "scripts/test_session_presence_unit.py",
    "scripts/test_standby_api_unit.py",
    "scripts/test_admin_promo_delete_unit.py",
    "scripts/test_dashboard_node_stats_unit.py",
    "scripts/test_cell_disk_metrics_unit.py",
    "scripts/test_vps_cleanup_install_unit.py",
    "scripts/test_vps_cleanup_unit.py",
    "scripts/test_promo_analytics_unit.py",
)


def _preflight() -> None:
    """Fail closed: do not upload if dataplane invariants are broken."""
    for rel in PREFLIGHT_TESTS:
        path = BACKEND_ROOT / rel.replace("/", os.sep)
        if not path.is_file():
            raise SystemExit(f"preflight missing {rel}")
        print(f"preflight {rel}")
        r = subprocess.run([sys.executable, str(path)], cwd=str(BACKEND_ROOT))
        if r.returncode != 0:
            raise SystemExit(f"preflight failed: {rel} — deploy aborted")

SKIP_DIRS = {"__pycache__", ".git", "node_modules", ".pytest_cache"}

# Tested fixes must not remain only in the local checkout while a partial
# deployment restarts a different production baseline.
CRITICAL_PYTHON = (
    'app/main.py', 'app/schema_migrations.py', 'app/api/admin.py', 'app/api/hive.py',
    'app/services/hive_service.py', 'app/services/hive_slots.py',
    'app/services/wg_peer_gc.py', 'app/services/session_presence.py',
    'app/services/hive_online_snapshot.py', 'app/services/email_relays.py',
    'app/services/availability_store.py', 'app/services/hive_incidents.py', 'app/services/vpn_service.py',
    'app/services/vpn_kick.py', 'app/services/vpn_deny_net.py',
    'app/services/hive_profiles.py', 'app/services/node_profile_runtime.py',
    'ai/availability_agent.py', 'ai/availability_classifier.py',
    'ai/availability_model.py', 'ai/availability_probes.py',
    'ai/availability_knowledge.py', 'ai/availability_report.py',
    'ai/cell_relay_policy.py',
    'app/core/deps.py', 'app/api/auth.py', 'app/services/standby_auth_grants.py',
    'app/services/standby_snapshot.py', 'app/services/hive_standby.py',
    'app/services/hive_cell_sync.py', 'app/services/hive_cell_agent_auto.py',
    'app/services/hive_provision_service.py', 'app/services/cell_hardening.py',
    'app/services/hive_tunnel_acl.py',
    'app/models/payment.py',
    'app/services/dashboard_node_stats.py',
    'app/services/vps_cleanup_settings.py', 'app/services/inactive_user_cleanup.py',
    'app/services/promo_analytics.py',
)


def _source_hash(data: bytes) -> str:
    return hashlib.sha256(data.replace(b'\r\n', b'\n').rstrip(b'\n') + b'\n').hexdigest()


def _expected_source_hashes(*, pending_paths=(), verify_paths=()) -> dict[str, str]:
    return {rel: _source_hash((BACKEND_ROOT / rel).read_bytes())
            for rel in sorted(set(CRITICAL_PYTHON) | set(verify_paths))
            if rel not in set(pending_paths)}


def _remote_release_snapshot(client, paths: list[str]) -> dict:
    # Read inside the actual API container, not merely the host checkout.
    source = "import hashlib,json,pathlib,sys; print(json.dumps({p: hashlib.sha256(pathlib.Path(sys.argv[1],p).read_bytes().replace(b'\\r\\n',b'\\n').rstrip(b'\\n')+b'\\n').hexdigest() if pathlib.Path(sys.argv[1],p).is_file() else None for p in " + repr(paths) + "}))"
    program = f'''import json,subprocess
def run(*args): return subprocess.run(args,capture_output=True,text=True,check=True,timeout=20).stdout
mounts=json.loads(run('docker','inspect',{CONTAINER!r},'--format','{{{{json .Mounts}}}}'))
apis=run('docker','ps','--filter','label=com.docker.compose.project=backend','--filter','label=com.docker.compose.service=api','--format','{{{{.Names}}}}').splitlines()
running=run('docker','inspect',{CONTAINER!r},'--format','{{{{.State.Running}}}}').strip()=='true'
# A stopped API must remain repairable. The verified bind-mount source is the
# same authority; no fallback to source baked into an old image is allowed.
hashes=json.loads(run('docker','exec',{CONTAINER!r},'python','-c',{source!r},'/app') if running else run('python3','-c',{source!r},{REMOTE!r}))
print(json.dumps(dict(mounts=mounts,apis=apis,hashes=hashes,container_running=running)))
'''
    _, stdout, _ = client.exec_command('python3 -c ' + shlex.quote(program), timeout=30)
    raw = stdout.read().decode('utf-8')
    if stdout.channel.recv_exit_status():
        raise SystemExit('Cannot verify the running API source; deployment aborted before publication')
    return json.loads(raw)


def _verify_deploy_sources(client, *, pending_paths=(), verify_paths=()) -> dict:
    expected = _expected_source_hashes(pending_paths=pending_paths, verify_paths=verify_paths)
    snapshot = _remote_release_snapshot(client, list(expected))
    expected_apis = [CONTAINER] if snapshot.get('container_running', True) else []
    if snapshot['apis'] != expected_apis:
        raise SystemExit('Expected exactly one canonical API container; deployment aborted')
    mounts = {m['Destination']: m for m in snapshot['mounts']}
    for sub in ('app', 'ai'):
        mount = mounts.get('/app/' + sub, {})
        if mount.get('Source') != REMOTE + '/' + sub or mount.get('RW') is not False:
            raise SystemExit('Unexpected API code mount: ' + sub + '; deployment aborted')
    drift = [p for p, sha in expected.items() if snapshot['hashes'].get(p) != sha]
    if drift:
        raise SystemExit('Production source differs from tested local code: ' + ', '.join(drift)
                         + '. Include reviewed files explicitly; no files were changed by this check.')
    print(f'PASS running API source: {len(expected)} files, canonical container and read-only mounts')
    return {'verified_at': time.time(), 'container': CONTAINER, 'source_hashes': expected}


def _record_deploy_manifest(client, manifest: dict) -> None:
    # Kept outside public static/update trees. No credentials or source bodies.
    target = REMOTE + '/.deploy-manifest.json'
    temporary = target + '.tmp'
    with client.open_sftp() as sftp:
        with sftp.file(temporary, 'wb') as out:
            out.write(json.dumps(manifest, indent=2).encode('utf-8'))
        sftp.chmod(temporary, 0o600)
        sftp.posix_rename(temporary, target)


def _upload_py_tree(sftp, client, sub: str) -> int:
    base = BACKEND_ROOT / sub
    n = 0
    for root, dirs, names in os.walk(base):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in names:
            if not name.endswith(".py"):
                continue
            lp = Path(root) / name
            rel = lp.relative_to(BACKEND_ROOT).as_posix()
            rp = f"{REMOTE}/{rel}"
            client.exec_command(f"mkdir -p {os.path.dirname(rp)}")
            sftp.put(str(lp), rp)
            n += 1
    print(f"upload {sub}/: {n} py")
    return n


def _selected_python_paths(paths: list[str]) -> list[str]:
    result = []
    for rel in paths:
        path = PurePosixPath(rel)
        if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] not in ("app", "ai") or path.suffix != ".py":
            raise ValueError(f"Not an app/ai Python file: {rel}")
        local = (BACKEND_ROOT / path).resolve()
        if not local.is_relative_to(BACKEND_ROOT.resolve()) or not local.is_file():
            raise ValueError(f"Missing or outside backend: {rel}")
        compile(local.read_text(encoding="utf-8-sig"), str(local), "exec")
        normalized = path.as_posix()
        if normalized not in result:
            result.append(normalized)
    return result


def _upload_admin_ui(sftp, client, dist: Path) -> None:
    """Publish entry point last; retain assets used by already-open admin tabs."""
    stamp = str(time.time_ns())
    files = sorted((p for p in dist.rglob('*') if p.is_file()), key=lambda p: (p.name == 'index.html', p.as_posix()))
    for local in files:
        rel = local.relative_to(dist).as_posix()
        remote = f"{REMOTE}/admin-ui/dist/{rel}"
        run(client, f"mkdir -p {shlex.quote(os.path.dirname(remote))}")
        temporary = f"{remote}.deploy-{stamp}"
        sftp.put(str(local), temporary)
        sftp.chmod(temporary, 0o644)
        sftp.posix_rename(temporary, remote)
        print("ui", rel)


def _upload_cell_agent_source(sftp, client) -> None:
    import runpy
    names = runpy.run_path(str(BACKEND_ROOT / 'cell-agent/build_id.py'))['SHIPPED']
    paths = [BACKEND_ROOT / 'cell-agent' / name for name in names]
    for path in paths:
        compile(path.read_text(encoding='utf-8'), str(path), 'exec')
    stamp = str(time.time_ns())
    for path in paths:
        remote = f'{REMOTE}/cell-agent/{path.name}'
        temporary = f'{remote}.deploy-{stamp}'
        sftp.put(str(path), temporary)
        sftp.chmod(temporary, 0o644)
        sftp.posix_rename(temporary, remote)
        print('cell-agent source', path.name)


SCHEMA_MODULE = "app/schema_migrations.py"
API_ENTRYPOINT = "app/main.py"
# Legacy entrypoint that already ran the v1 DDL on every successful startup.
LEGACY_V1_MAIN = "5d695afc4b36a03d80a3f4010549eb6dc064ec5465d0ffe936c2609838f4b67f"


def _prepare_schema(client, *, adopt_v1: bool = False) -> None:
    if adopt_v1:
        current = _remote_release_snapshot(client, [API_ENTRYPOINT])
        if current["hashes"].get(API_ENTRYPOINT) != LEGACY_V1_MAIN:
            raise RuntimeError("Unknown schema baseline. Aborting before changing the API entrypoint.")
    cmd = f"docker exec {shlex.quote(CONTAINER)} python -m app.schema_migrations"
    if adopt_v1:
        cmd += " --adopt-v1"
    _, stdout, _ = client.exec_command(cmd + " 2>&1", timeout=90)
    stdout.read()
    if stdout.channel.recv_exit_status() != 0:
        # Database exceptions can include credentials or values from user rows.
        raise RuntimeError("API schema migration failed. Worker rotation was not started.")
    print("Schema prepared:", "existing v1 verified" if adopt_v1 else "migration completed")


def _deploy_selected_python(paths: list[str], *, admin_ui: Path | None = None, cell_agent_source: bool = False, nginx_config: bool = False, vps_cleanup: bool = False, rolling_api: bool = False, tunnel_acl: bool = False, adopt_v1: bool = False) -> None:
    paths = _selected_python_paths(paths)
    if adopt_v1 and (not rolling_api or tunnel_acl or set(paths) != {SCHEMA_MODULE, API_ENTRYPOINT}):
        raise ValueError("Adoption requires only the schema module and main.py in rolling mode")
    # The entrypoint must remain on the working version until its dependencies and schema are ready.
    paths.sort(key=lambda path: 2 if path == API_ENTRYPOINT else 1 if path == SCHEMA_MODULE else 0)
    if not paths:
        raise SystemExit("No Python files selected")
    _preflight()
    client = connect()
    backups: dict[str, str] = {}
    rotated = False
    try:
        _verify_deploy_sources(client, pending_paths=paths)
        if 'app/services/hive_provision_service.py' in paths:
            _verify_provision_binary(client)
        if tunnel_acl:
            _enable_tunnel_acl(client)
        broker_manifest = install_tunnel_broker(client) if {ACL_SOURCE, PRESENCE_SOURCE}.intersection(paths) else {}
        with client.open_sftp() as sftp:
            stamp = str(time.time_ns())
            for rel in paths:
                remote = f"{REMOTE}/{rel}"
                try:
                    existing = sftp.stat(remote)
                except OSError as exc:
                    if exc.errno != 2:
                        raise
                    existing = None
                # Preserve old bytes; new service modules have no previous version.
                if existing is not None:
                    with sftp.file(remote, "rb") as source, sftp.file(f"{remote}.before-{stamp}", "wb") as backup:
                        backup.write(source.read())
                temporary = f"{remote}.deploy-{stamp}"
                sftp.put(str(BACKEND_ROOT / rel), temporary)
                sftp.chmod(temporary, existing.st_mode & 0o777 if existing else 0o644)
                sftp.posix_rename(temporary, remote)
                if rolling_api:
                    backups[remote] = f"{remote}.before-{stamp}" if existing else ""
                print("selected Python", rel)
                if rel == SCHEMA_MODULE:
                    pending = [API_ENTRYPOINT] if API_ENTRYPOINT in paths else []
                    _verify_deploy_sources(client, pending_paths=pending, verify_paths=[SCHEMA_MODULE])
                    _prepare_schema(client, adopt_v1=adopt_v1)
            if admin_ui is not None:
                _upload_admin_ui(sftp, client, admin_ui)
            if cell_agent_source:
                _upload_cell_agent_source(sftp, client)
            if nginx_config:
                remote = f'{REMOTE}/docker/nginx.conf'
                with sftp.file(remote, 'rb') as source, sftp.file(f'{remote}.before-{stamp}', 'wb') as backup:
                    backup.write(source.read())
                sftp.put(str(BACKEND_ROOT / 'docker/nginx.conf'), remote)
                print('selected nginx config')
        if rolling_api:
            _verify_deploy_sources(client, verify_paths=paths)
            rotated = True
            _roll_api_workers(client)
            _verify_admin_ui(client)
            _verify_registered_cell_allowlist(client)
        else:
            _restart_and_verify(client, expected_admin_index=admin_ui / 'index.html' if admin_ui else None)
        manifest = _verify_deploy_sources(client, verify_paths=paths)
        manifest.update(broker_manifest)
        if vps_cleanup:
            from deploy_vps_cleanup import install
            manifest.update(install(client))
        _record_deploy_manifest(client, manifest)
    except (Exception, SystemExit, KeyboardInterrupt):
        if backups:
            with client.open_sftp() as sftp:
                # Restore dependents before their dependencies.
                for remote, backup in reversed(tuple(backups.items())):
                    if backup:
                        sftp.posix_rename(backup, remote)
                    else:
                        sftp.remove(remote)
            if rotated:
                _roll_api_workers(client)
            print("Rolled back Python files and verified API availability")
        raise
    finally:
        client.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python-only", nargs="+", metavar="PATH", help="Only existing app/ai Python files; keep UI/compose/cell-agent unchanged")
    parser.add_argument("--with-admin-ui", action="store_true", help="Also publish the built admin UI with --python-only")
    parser.add_argument("--admin-ui-only", action="store_true", help="Publish and verify only static admin assets without restarting API/VPN")
    parser.add_argument("--cell-agent-source-only", action="store_true", help="Publish agent bundle only; requires an active controlled-rollout lease")
    parser.add_argument("--with-cell-agent-source", action="store_true", help="Publish the SHIPPED agent source bundle with --python-only")
    parser.add_argument("--with-nginx", action="store_true", help="Publish docker/nginx.conf with --python-only")
    parser.add_argument("--rolling-api", action="store_true", help="Replace API workers one at a time for Python-only changes")
    parser.add_argument("--enable-tunnel-acl", action="store_true", help="Enable per-cell Nginx includes before rolling API deployment")
    parser.add_argument("--with-vps-cleanup", action="store_true", help="Install the safe host cleaner after backend verification")
    parser.add_argument("--adopt-v1", action="store_true", help="First rolling upgrade from the verified legacy v1 API")
    args = parser.parse_args()
    if args.adopt_v1 and not args.rolling_api:
        parser.error("--adopt-v1 needs --rolling-api")
    if args.with_vps_cleanup and not args.python_only:
        parser.error('--with-vps-cleanup requires --python-only')
    if args.rolling_api and (
        not args.python_only or args.with_admin_ui or args.with_cell_agent_source
        or args.with_nginx or args.with_vps_cleanup
    ):
        parser.error("--rolling-api accepts only --python-only without other rollout options")
    if args.enable_tunnel_acl and not args.rolling_api:
        parser.error("--enable-tunnel-acl requires --rolling-api")
    dist = BACKEND_ROOT / "admin-ui" / "dist"
    if args.cell_agent_source_only:
        if args.python_only or args.admin_ui_only or args.with_admin_ui or args.with_cell_agent_source or args.with_nginx:
            parser.error('--cell-agent-source-only cannot be combined with other deployment flags')
        _preflight()
        client = connect()
        try:
            _verify_deploy_sources(client)
            check = "import asyncio,time; from app.database import AsyncSessionLocal; from app.models import AppSetting\nasync def main():\n async with AsyncSessionLocal() as db:\n  row=await db.get(AppSetting,'standby_agent_rollout_hold_until'); assert row and float(row.value)>time.time()+60, 'controlled rollout lease required'\nasyncio.run(main())"
            command = f'docker exec -e PYTHONPATH=/app {CONTAINER} python -c {shlex.quote(check)}'
            _, out, err = client.exec_command(command, timeout=20)
            if out.channel.recv_exit_status()!=0:
                raise SystemExit('Active controlled-rollout lease required; bundle was not uploaded')
            with client.open_sftp() as sftp:
                _upload_cell_agent_source(sftp,client)
        finally:
            client.close()
        print('Done: cell-agent source only, API/nginx/VPN unchanged')
        return
    if args.admin_ui_only:
        if args.python_only or args.with_admin_ui or args.with_cell_agent_source or args.with_nginx:
            parser.error("--admin-ui-only cannot be combined with backend deployment flags")
        if not (dist / 'index.html').is_file():
            raise SystemExit("Сначала: cd admin-ui && npm run build")
        client = connect()
        try:
            _verify_deploy_sources(client)
            with client.open_sftp() as sftp:
                _upload_admin_ui(sftp, client, dist)
            _verify_admin_ui(client, dist / 'index.html')
            _record_deploy_manifest(client, _verify_deploy_sources(client))
        finally:
            client.close()
        print("Done: admin UI only, services unchanged")
        return
    if (not args.python_only or args.with_admin_ui) and not (dist / 'index.html').is_file():
        raise SystemExit("Сначала: cd admin-ui && npm run build")
    if args.python_only:
        _deploy_selected_python(args.python_only, admin_ui=dist if args.with_admin_ui else None, cell_agent_source=args.with_cell_agent_source, nginx_config=args.with_nginx, vps_cleanup=args.with_vps_cleanup, rolling_api=args.rolling_api, tunnel_acl=args.enable_tunnel_acl, adopt_v1=args.adopt_v1)
        return
    if args.with_admin_ui:
        parser.error("--with-admin-ui requires --python-only")
    if args.with_cell_agent_source:
        parser.error("--with-cell-agent-source requires --python-only")
    if args.with_nginx:
        parser.error("--with-nginx requires --python-only")
    _preflight()

    client = connect()
    _verify_deploy_sources(client, pending_paths=CRITICAL_PYTHON)
    _verify_provision_binary(client)
    broker_manifest = install_tunnel_broker(client)
    sftp = client.open_sftp()

    _upload_py_tree(sftp, client, "app")
    _upload_py_tree(sftp, client, "ai")

    _upload_admin_ui(sftp, client, dist)

    client.exec_command(f"mkdir -p {REMOTE}/cell-agent")
    _upload_cell_agent_source(sftp, client)

    client.exec_command(f"mkdir -p {REMOTE}/scripts")
    for name in ("fix_tunnel_dnat.py", "_deploy_common.py"):
        lp = BACKEND_ROOT / "scripts" / name
        if lp.is_file():
            sftp.put(str(lp), f"{REMOTE}/scripts/{name}")
            print(f"upload scripts/{name}")
    sftp.putfo(io.BytesIO(FIX_SH.encode()), "/tmp/fix_tunnel_dnat.sh")
    print("upload /tmp/fix_tunnel_dnat.sh")

    compose_local = BACKEND_ROOT / "docker-compose.yml"
    sftp.put(str(compose_local), f"{REMOTE}/docker-compose.yml")
    print("upload docker-compose.yml")

    static_dir = BACKEND_ROOT / "static"
    client.exec_command(f"mkdir -p {REMOTE}/static/theme")
    for name in ("logo.png", "logo-32.png", "vk-agent-oauth.html"):
        lp = static_dir / name
        if lp.is_file():
            sftp.put(str(lp), f"{REMOTE}/static/{name}")
            print(f"static/{name}")

    client.exec_command(f"mkdir -p {REMOTE}/docker")
    nginx_conf = BACKEND_ROOT / "docker" / "nginx.conf"
    if nginx_conf.is_file():
        sftp.put(str(nginx_conf), f"{REMOTE}/docker/nginx.conf")
        print("upload docker/nginx.conf")

    sftp.close()
    # Existing images may still have the legacy Uvicorn-only entrypoint.
    if _remote_release_snapshot(client, [SCHEMA_MODULE])["container_running"]:
        _verify_deploy_sources(client)
        _prepare_schema(client)
    _restart_and_verify(client, expected_admin_index=dist / 'index.html')
    manifest = _verify_deploy_sources(client)
    manifest.update(broker_manifest)
    _record_deploy_manifest(client, manifest)
    client.close()


def _verify_admin_ui(client, expected_index: Path | None = None) -> None:
    """Check the served SPA, not just uploaded files: stale HTML must fail publication."""
    import hashlib
    import json

    expected_sha = hashlib.sha256(expected_index.read_bytes()).hexdigest() if expected_index else None
    program = f'''
import hashlib,json,urllib.request
from app.config import settings
expected_sha={expected_sha!r}
sha=None
def fetch(path, method='GET'):
    request=urllib.request.Request('http://127.0.0.1:8000'+path,method=method,headers={{'Host':settings.ADMIN_PUBLIC_HOST}})
    with urllib.request.urlopen(request,timeout=10) as response:
        assert response.status==200, (path,response.status)
        return response.headers,response.read()
for path in ('/','/hive','/dashboard','/index.html'):
    headers,body=fetch(path)
    assert 'no-store' in headers.get('Cache-Control',''), ('cached admin entry',path)
    current=hashlib.sha256(body).hexdigest()
    assert sha is None or current==sha, ('different admin entries',path)
    assert expected_sha is None or current==expected_sha, ('served admin build differs from uploaded build',path)
    sha=current
headers,body=fetch('/admin-ui-version.json')
assert 'no-store' in headers.get('Cache-Control',''), 'cached admin version'
manifest=json.loads(body)
assert manifest.get('version') and manifest.get('assets'), 'missing admin version/assets'
for asset in manifest['assets']:
    assert asset.startswith('/assets/'), 'invalid admin asset'
    fetch(asset,'HEAD')
print(json.dumps({{'public_host':settings.ADMIN_PUBLIC_HOST,'entry_sha':sha}}))
'''
    stdin, stdout, stderr = client.exec_command(f'docker exec -i {shlex.quote(CONTAINER)} python -', timeout=90)
    stdin.write(program)
    stdin.flush()
    stdin.channel.shutdown_write()
    output = stdout.read().decode(errors='replace')
    status = stdout.channel.recv_exit_status()
    if status:
        raise SystemExit('Admin UI postflight failed: ' + stderr.read().decode(errors='replace')[-1500:])
    probe = json.loads(output)
    host = probe['public_host']
    for port in (443, 2083):
        command = shlex.join(['curl', '-skS', '--connect-timeout', '3', '--max-time', '12',
                              '--resolve', f'{host}:{port}:127.0.0.1', '-D', '-',
                              f'https://{host}:{port}/hive'])
        _, stdout, stderr = client.exec_command(command, timeout=20)
        raw = stdout.read()
        status = stdout.channel.recv_exit_status()
        if status or b'\r\n\r\n' not in raw:
            raise SystemExit(f'Admin UI HTTPS postflight failed on port {port}')
        headers, body = raw.split(b'\r\n\r\n', 1)
        lines = headers.decode().splitlines()
        if len(lines[0].split()) < 2 or lines[0].split()[1] != '200':
            raise SystemExit(f'Admin UI HTTPS status failed on port {port}')
        values = {key.lower(): value.strip() for key, value in
                  (line.split(':', 1) for line in lines[1:] if ':' in line)}
        if 'no-store' not in values.get('cache-control', '') or hashlib.sha256(body).hexdigest() != probe['entry_sha']:
            raise SystemExit(f'Admin UI HTTPS serves cached or different entry on port {port}')
    print('PASS admin publication: no-store entry/version, identical routes, expected build, assets and HTTPS 443/2083')


def _verify_registered_cell_allowlist(client) -> None:
    import ipaddress
    import json
    import re
    import socket

    program = '''import asyncio,json
from sqlalchemy import select
from app.database import AsyncSessionLocal
from app.models import HiveCell
async def main():
    async with AsyncSessionLocal() as db:
        rows=(await db.execute(select(HiveCell.public_ip).where(HiveCell.is_queen==False,HiveCell.status.in_(('active','draining'))))).scalars().all()
        print(json.dumps(list(rows)))
asyncio.run(main())
'''
    stdin, stdout, stderr = client.exec_command(f'docker exec -i {shlex.quote(CONTAINER)} python -', timeout=30)
    stdin.write(program)
    stdin.flush()
    stdin.channel.shutdown_write()
    ips = json.loads(stdout.read())
    if stdout.channel.recv_exit_status():
        raise SystemExit('Could not verify registered cell allowlist')
    nginx = CONTAINER.replace('-api-', '-nginx-')
    _, stdout, stderr = client.exec_command(f'docker exec {shlex.quote(nginx)} nginx -T', timeout=30)
    conf = stdout.read().decode()
    if stdout.channel.recv_exit_status():
        raise SystemExit('Nginx config validation failed')
    match = re.search(r'server\s*\{\s*listen\s+80\s+default_server;(.*?)\blocation\b', conf, re.S)
    if not match:
        raise SystemExit('Missing default HTTP tunnel server')
    addresses = re.findall(r'\ballow\s+([^;]+);', match.group(1))
    include = 'include /etc/ssl/silent/hive-cell-*.allow;'
    if include in match.group(1):
        addresses += re.findall(
            r'^# configuration file /etc/ssl/silent/hive-cell-(?:[0-9a-f]{32}|[\d.]+)\.allow:\s*\nallow ([\d.]+);',
            conf, re.M,
        )
    networks = [ipaddress.ip_network(address.strip(), strict=False) for address in addresses]
    resolved = {host: ipaddress.ip_address(socket.gethostbyname(host)) for host in ips}
    missing = [host for host, address in resolved.items() if not any(address in network for network in networks)]
    if missing:
        raise SystemExit('Registered cell tunnel/bootstrap denied by nginx: ' + ', '.join(missing))
    print(f'PASS nginx tunnel allowlist: all {len(ips)} registered active cells')


def _enable_tunnel_acl(client) -> None:
    import runpy

    program = runpy.run_path(str(BACKEND_ROOT / 'app/services/hive_tunnel_acl.py'))['_HOST_APPLY']
    stdin, stdout, stderr = client.exec_command("python3 - enable - -", timeout=60)
    stdin.write(program)
    stdin.flush()
    stdin.channel.shutdown_write()
    output = stdout.read().decode(errors="replace")
    if stdout.channel.recv_exit_status() or output.strip() != "enabled":
        raise SystemExit("Nginx cell access include failed: " + stderr.read().decode(errors="replace")[-800:])
    print("PASS Nginx cell access include")


def _verify_provision_binary(client) -> None:
    probe = """
import os
from pathlib import Path
configured = os.environ.get('HIVE_WDTT_BINARY_PATH', '').strip()
custom = Path(configured) if configured else None
def usable(path):
    return path.is_file() and path.stat().st_size >= 500_000 and os.access(path, os.R_OK)
defaults = (Path('/app/wdtt/wdtt-server'), Path('/usr/local/bin/wdtt-server'))
assert usable(custom) if custom is not None and custom.is_file() else any(map(usable, defaults))
"""
    _, stdout, stderr = client.exec_command(
        f"docker exec {shlex.quote(CONTAINER)} python -I -c {shlex.quote(probe)}", timeout=12,
    )
    stdout.read()
    if stdout.channel.recv_exit_status():
        raise RuntimeError("The WDTT binary is unavailable inside the API container: " + stderr.read().decode(errors="replace")[-400:])
    print("PASS WDTT binary readable inside the API container")


def _roll_api_workers(client) -> None:
    """Wait for each new Uvicorn worker before retiring the next one."""
    worker_probe = """
import json, os, pathlib, signal, sys
root = pathlib.Path("/proc")
cmd = (root / "1/cmdline").read_bytes().split(bytes([0]))
if not any(x.endswith(b"/uvicorn") for x in cmd) or b"app.main:app" not in cmd:
    raise SystemExit("Expected the Uvicorn supervisor as PID 1")
jobs = {}
for entry in (root / "1/task/1/children").read_text().split():
    proc = root / entry
    try:
        if b"multiprocessing.spawn" in (proc / "cmdline").read_bytes():
            jobs[entry] = (proc / "stat").read_text().rsplit(")", 1)[1].split()[19]
    except FileNotFoundError:
        continue
action, *arguments = sys.argv[1:] or ["inspect"]
if action == "add":
    if len(jobs) != 2:
        raise SystemExit("Expected two workers before starting the spare")
    os.kill(1, signal.SIGTTIN)
elif action in ("replace", "remove"):
    pid, started = arguments
    if jobs.get(pid) != started or len(jobs) != 3:
        raise SystemExit("API worker no longer matches the verified process")
    if action == "replace":
        os.kill(int(pid), signal.SIGTERM)
    else:
        os.kill(1, signal.SIGTTOU)
print(json.dumps(jobs))
"""
    source = f"""
import datetime, json, re, subprocess, threading, time, urllib.request
container = {CONTAINER!r}
worker_probe = {worker_probe!r}
def workers(*args):
    output = subprocess.check_output(
        ["docker", "exec", container, "python", "-c", worker_probe, *args], timeout=10)
    return json.loads(output)
def health():
    with urllib.request.urlopen("http://127.0.0.1:8000/api/health", timeout=1.5) as response:
        if response.status != 200: raise RuntimeError("API health is not 200")
        response.read()
def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()
def wait_ready(since, remaining, known, forbidden=None):
    deadline = time.monotonic() + 42
    while time.monotonic() < deadline:
        if errors: raise RuntimeError("API health failed during worker rotation: " + errors[0])
        observed = workers()
        if any(observed.get(p) != start for p, start in remaining.items()):
            raise RuntimeError("Another API worker exited during rotation")
        new = observed.keys() - known.keys()
        if forbidden not in observed and len(new) == 1 and len(observed) == 3:
            new_pid = next(iter(new))
            logs = subprocess.check_output(
                ["docker", "logs", "--since", since, "--tail", "800", container],
                stderr=subprocess.STDOUT, text=True, timeout=10)
            marker = re.search(r"Started server process \[" + new_pid + r"\]", logs)
            if marker and "Application startup complete." in logs[marker.end():]:
                health()
                return observed, new_pid
        time.sleep(.5)
    raise RuntimeError("New API worker did not become ready")
def remove_spare(spare):
    current = workers()
    if len(current) == 2:
        return
    if len(current) != 3 or spare not in current:
        raise RuntimeError("Could not identify the spare API worker")
    remaining = {{p: start for p, start in current.items() if p != spare}}
    workers("remove", spare, current[spare])
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        observed = workers()
        if observed == remaining:
            health()
            return
        if any(observed.get(p) != start for p, start in remaining.items()):
            raise RuntimeError("API supervisor retired an unexpected worker")
        time.sleep(.3)
    raise RuntimeError("Spare API worker did not exit")
errors = []
def monitor():
    while not finished.is_set():
        try: health()
        except Exception as exc: errors.append(type(exc).__name__)
        finished.wait(.2)
original = workers()
if len(original) != 2:
    raise RuntimeError("Rolling deploy expects exactly two healthy API workers")
health()
finished = threading.Event()
watcher = threading.Thread(target=monitor, daemon=True)
watcher.start()
spare = None
try:
    since = now()
    workers("add")
    current, spare = wait_ready(since, original, original)
    print(f"Spare API worker {{spare}} ready", flush=True)
    for pid, started in original.items():
        since = now()
        workers("replace", pid, started)
        remaining = {{p: start for p, start in current.items() if p != pid}}
        current, new = wait_ready(since, remaining, current, pid)
        print(f"API worker {{pid}} → {{new}}; health OK", flush=True)
finally:
    try:
        if spare is None:
            current = workers()
            extra = current.keys() - original.keys()
            if len(current) == 3 and len(extra) == 1 and all(current.get(p) == start for p, start in original.items()):
                spare = extra.pop()
        if spare is not None:
            remove_spare(spare)
    finally:
        finished.set()
        watcher.join()
if errors:
    raise RuntimeError("API health failed during worker rotation")
print("API health passed throughout worker rotation", flush=True)
"""
    _, stdout, stderr = client.exec_command("python3 -c " + shlex.quote(source), timeout=170)
    output = stdout.read().decode("utf-8", errors="replace")
    diagnostic = stderr.read().decode("utf-8", errors="replace")
    print(output, end="")
    if stdout.channel.recv_exit_status():
        raise RuntimeError(diagnostic.strip() or "Rolling API worker rotation failed")


def _restart_and_verify(client, *, expected_admin_index: Path | None = None) -> None:
    # Every deployment must supply its own helper; /tmp may have been cleaned.
    with client.open_sftp() as sftp:
        sftp.putfo(io.BytesIO(FIX_SH.encode()), "/tmp/fix_tunnel_dnat.sh")
    # Код уже на хосте. up -d api --no-deps recreate только если compose изменился;
    # после volume ./app и ./ai recreate безопасен. wdtt не трогаем.
    script = f"""#!/bin/bash
set -e
cd {REMOTE}
echo "=== compose apply (no-deps, never wdtt) ==="
docker compose up -d api nginx --no-deps
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if docker inspect -f '{{{{.State.Running}}}}' {CONTAINER} 2>/dev/null | grep -q true; then
    break
  fi
  sleep 1
done
docker exec {CONTAINER} pip install -q paramiko httpx redis disposable-email-domains 2>/dev/null || true
docker compose restart api nginx
sleep 14
echo "=== mounts ==="
n=$(docker inspect -f '{{{{range .Mounts}}}}{{{{println .Destination}}}}{{{{end}}}}' {CONTAINER} | grep -cE '^/app/(app|ai)$' || true)
echo "app/ai mounts: $n (need 2)"
if [ "$n" != "2" ]; then
  echo "ERROR: app/ai volumes missing after up" >&2
  docker inspect -f '{{{{json .Mounts}}}}' {CONTAINER}
  exit 1
fi
echo "=== tunnel DNAT ==="
bash /tmp/fix_tunnel_dnat.sh
echo "=== verify ==="
curl -sf http://127.0.0.1:8000/api/health && echo " health OK"
curl -sf http://127.0.0.1:8000/health && echo " /health OK" || true
alt=$(curl -sk -o /dev/null -w "%{{http_code}}" --connect-timeout 3 --resolve 89-125-188-100.nip.io:2083:127.0.0.1 https://89-125-188-100.nip.io:2083/api/health || true)
echo "alt2083 HTTP $alt (expect 200)"
admin=$(curl -s -o /dev/null -w "%{{http_code}}" http://127.0.0.1:8000/)
echo "admin: $admin"
hive=$(curl -s -o /dev/null -w "%{{http_code}}" -H "Host: 89-125-188-100.nip.io" http://127.0.0.1:8000/api/admin/hive/cells)
echo "hive/cells HTTP $hive (expect 401)"
if [ "$hive" = "404" ]; then
  echo "ERROR: hive routes missing" >&2
  exit 1
fi
wdtt=$(systemctl is-active wdtt.service || true)
echo "wdtt: $wdtt"
if [ "$wdtt" != "active" ]; then
  echo "ERROR: wdtt is not active (script did not restart it)" >&2
  exit 1
fi
echo "=== postflight (kick-storm / latency) ==="
python3 - <<'PY'
import sys
import time
import urllib.request
t0 = time.monotonic()
try:
    urllib.request.urlopen("http://127.0.0.1:8000/api/health", timeout=3)
except Exception as e:
    print("ERROR: health request failed", e)
    sys.exit(1)
dt = time.monotonic() - t0
print(f"health_rtt {{dt:.3f}}s")
if dt > 1.5:
    print("ERROR: API health slower than 1.5s — likely event-loop / pool stall")
    sys.exit(1)
PY
sleep 18
kicks=$(docker logs --since 20s {CONTAINER} 2>&1 | grep -c "queen wg kick" || true)
echo "queen_wg_kick_20s=$kicks"
if [ "${{kicks:-0}}" -gt 40 ]; then
  echo "ERROR: unpaid kick storm ($kicks wg kicks / 20s). Do not leave this on prod." >&2
  exit 1
fi
"""
    sftp2 = client.open_sftp()
    sftp2.putfo(io.BytesIO(script.encode()), "/tmp/deploy_stable.sh")
    sftp2.close()
    run(client, "bash /tmp/deploy_stable.sh 2>&1", timeout=240)
    _verify_admin_ui(client, expected_admin_index)
    _verify_registered_cell_allowlist(client)
    # The caller still verifies source hashes and writes the deployment manifest.
    print("PASS API runtime and publication checks")


if __name__ == "__main__":
    main()
