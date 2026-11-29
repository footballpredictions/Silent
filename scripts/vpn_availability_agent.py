#!/usr/bin/env python3
"""Run one VPN availability sweep from a dedicated Linux host in Russia."""

import argparse
from configparser import ConfigParser, Error as ConfigError
import ipaddress
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
from tempfile import TemporaryDirectory
import time
from urllib import error, parse, request


TRACE_HOST = 'www.cloudflare.com'
TRACE_URL = f'https://{TRACE_HOST}/cdn-cgi/trace'
AGENT_PATH = '/api/vpn/availability-agent'
CURL = ['curl', '-4', '--noproxy', '*', '-fsS', '--max-time', '8']


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def api(base, path, headers, data=None):
    opener = request.build_opener(request.ProxyHandler({}), NoRedirect())
    body = json.dumps(data).encode() if data is not None else None
    req = request.Request(base + path, body, {**headers, 'Content-Type': 'application/json'})
    with opener.open(req, timeout=12) as response:
        return json.load(response)


def run(args, *, timeout=10, check=True):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=check).stdout


def trace(curl_args, trace_ip):
    try:
        text = run([*curl_args, '--resolve', f'{TRACE_HOST}:443:{trace_ip}', TRACE_URL])
        fields = dict(line.split('=', 1) for line in text.splitlines() if '=' in line)
        return str(ipaddress.IPv4Address(fields['ip'])), fields['loc']
    except (KeyError, ValueError, subprocess.SubprocessError):
        return None


def same_target(config, row):
    host, port, _ = row['endpoint'].split('|')
    return ((config.get('server_ip'), str(config.get('server_port'))) == (host, port)
            and (not row['slot'] or config.get('selected_server') == row['slot']))


def tunnel_config(file, profile, loopback):
    parser = ConfigParser(interpolation=None)
    parser.read_string(file.read_text(encoding='utf-8'))
    if parser.sections() != ['Interface', 'Peer']:
        raise ValueError('unexpected tunnel configuration')
    interface, peer = parser['Interface'], parser['Peer']
    address = ipaddress.IPv4Interface(interface['address'])
    if peer['publickey'].strip() != profile['server_public_key'].strip():
        raise ValueError('wrong tunnel identity')
    base = ['[Interface]', f"PrivateKey = {interface['privatekey']}", '[Peer]',
            f"PublicKey = {peer['publickey']}", f'Endpoint = {loopback}', 'AllowedIPs = 0.0.0.0/0']
    if peer.get('presharedkey'):
        base.append(f"PresharedKey = {peer['presharedkey']}")
    return str(address), '\n'.join(base) + '\n'


def check_tunnel(client, profile, trace_ip, direct_ip):
    name = f'svp{os.getpid()}'
    host = profile['server_ip']
    port = profile['server_port']
    endpoint = f'[{host}]:{port}' if ':' in host else f'{host}:{port}'
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.bind(('127.0.0.1', 0))
        loopback = f'127.0.0.1:{udp.getsockname()[1]}'
    with TemporaryDirectory(prefix='silent-vpn-probe-') as directory:
        scratch = Path(directory)
        command = [str(client), '-peer', endpoint, '-listen', loopback, '-n', '9', '-captcha-mode', 'manual',
                   '-device-id', profile['device_id'], '-password', profile['wdtt_password'],
                   '-vk', ','.join(profile['vk_hashes'][:2])]
        process = subprocess.Popen(command, cwd=scratch, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            raw_config = scratch / 'wg-turn.conf'
            deadline = time.monotonic() + 55
            while not raw_config.exists():
                if process.poll() is not None:
                    return 'unchecked'
                if time.monotonic() >= deadline:
                    return 'failed'
                time.sleep(0.5)
            address, wireguard = tunnel_config(raw_config, profile, loopback)
            wg_file = scratch / 'probe.conf'
            wg_file.write_text(wireguard, encoding='utf-8')
            run(['ip', 'netns', 'add', name])
            try:
                run(['ip', 'link', 'add', name, 'type', 'wireguard'])
                try:
                    # WireGuard's UDP socket keeps the original namespace. The probe namespace
                    # has no path to the internet except the WireGuard interface.
                    run(['ip', 'link', 'set', name, 'netns', name])
                    ns = ['ip', 'netns', 'exec', name]
                    run([*ns, 'wg', 'setconf', name, str(wg_file)])
                    run([*ns, 'ip', 'address', 'add', address, 'dev', name])
                    run([*ns, 'ip', 'link', 'set', name, 'mtu', str(profile.get('wg_mtu') or 1200), 'up'])
                    run([*ns, 'ip', 'route', 'add', 'default', 'dev', name])
                    tunneled = trace([*ns, *CURL], trace_ip)
                    if tunneled and tunneled[0] != direct_ip:
                        return 'available'
                    return 'failed'
                finally:
                    run(['ip', 'link', 'del', name], check=False)
            finally:
                run(['ip', 'netns', 'del', name], check=False)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(4)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def check_server(config, user_headers, row, trace_ip, direct):
    query = parse.urlencode({'fingerprint': config['device_fingerprint'], 'preferred_server': 'cell:' + row['id'],
                             'app_version': config['app_version']})
    try:
        profile = api(config['api_url'], '/api/vpn/config?' + query, user_headers)
        if not same_target(profile, row) or not profile.get('vk_hashes') or not profile.get('wdtt_password'):
            return 'unchecked'
        if not profile.get('server_public_key'):
            return 'unchecked'
        result = check_tunnel(Path(config['wdtt_binary']), profile, trace_ip, direct[0])
        if result == 'failed' and trace(CURL, trace_ip) == direct:
            result = check_tunnel(Path(config['wdtt_binary']), profile, trace_ip, direct[0])
        return result if trace(CURL, trace_ip) == direct else 'unchecked'
    except (OSError, ValueError, KeyError, ConfigError, subprocess.SubprocessError):
        return 'unchecked'


def sweep(config):
    if not Path(config['wdtt_binary']).is_absolute() or not os.access(config['wdtt_binary'], os.X_OK):
        raise ValueError('WDTT executable is missing')
    base = config['api_url'].rstrip('/')
    url = parse.urlsplit(base)
    if url.scheme != 'https' or not url.hostname or url.username or url.password or url.path or url.query or url.fragment:
        raise ValueError('API URL must be an HTTPS origin')
    config = {**config, 'api_url': base}
    trace_ip = socket.getaddrinfo(TRACE_HOST, 443, socket.AF_INET, socket.SOCK_STREAM)[0][4][0]
    direct = trace(CURL, trace_ip)
    if direct is None or direct[1] != 'RU':
        raise ValueError('Russian network baseline unavailable')

    agent_headers = {'X-VPN-Availability-Token': config['agent_token']}
    targets = api(base, AGENT_PATH, agent_headers)['servers']
    device = {'device_fingerprint': config['device_fingerprint'], 'device_type': 'linux',
              'device_name': 'Silent VPN monitor'}
    login = {'email': config['email'], 'password': config['password'], 'device': device}
    tokens = api(base, '/api/auth/login', {}, login)
    user_headers = {'Authorization': 'Bearer ' + tokens['access_token']}
    print(f'Проверяю VPN из РФ. Серверов: {len(targets)}', flush=True)
    for row in targets:
        result = check_server(config, user_headers, row, trace_ip, direct)
        try:
            api(base, AGENT_PATH, agent_headers, {'server_id': row['id'], 'endpoint': row['endpoint'], 'result': result})
        except error.HTTPError as exc:
            if exc.code not in (404, 409):
                raise
            result = 'unchecked (endpoint changed)'
        print(f"{row['slot'] or row['id']}: {result}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('config', type=Path)
    args = parser.parse_args()
    try:
        info = args.config.stat()
        if info.st_mode & 0o077 or info.st_uid != os.getuid():
            raise ValueError('configuration must be private and owned by the agent user')
        os.umask(0o077)

        def stop(*_):
            raise KeyboardInterrupt

        signal.signal(signal.SIGTERM, stop)
        sweep(json.loads(args.config.read_text(encoding='utf-8')))
    except KeyboardInterrupt:
        return 130
    except error.HTTPError as exc:
        print(f'API returned HTTP {exc.code}.')
        return 1
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        print(f'Probe configuration or network unavailable ({type(exc).__name__}).')
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
