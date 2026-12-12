"""Test the Windows client with a local RCI double, no router or outbound traffic."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading
import unittest

ROOT = Path(__file__).resolve().parents[1]


class Router(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.handle_request(None)

    def do_POST(self):
        self.handle_request(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))

    def handle_request(self, data):
        status, result = 200, {}
        headers = {}
        self.server.actions.append((self.path, data))
        if self.path == "/auth" and data is None:
            status = 401
            headers = {"X-NDM-Realm": "Keenetic", "X-NDM-Challenge": "test-challenge",
                       "Set-Cookie": "session=test; Path=/"}
        elif self.headers.get("Cookie") != "session=test":
            status = 403
        elif self.path == "/auth":
            if data != {"login": "admin", "password": "38b9c5f810893d9f63a19657035991466475c06d5ed1c996601d757ac17b6bd6"}:
                status = 401
        elif self.path == "/rci/show/version":
            result = {"hw_id": "KN-1012", "arch": "aarch64",
                      "ndw": {"components": "base,opkg,storage,ext,openvpn,opkg-kmod-netfilter,ssh"}}
        elif self.path == "/rci/show/running-config":
            result = {"message": ["system", " hostname router", "!"] + self.server.disk}
        elif self.path == "/rci/show/media":
            result = {"FlashStorage": {"bus": "mtd", "partition": {"Partition0": {
                "state": "MOUNTED", "fstype": "ubifs", "free": "96000000"}}}}
        elif self.path == "/rci/parse":
            if data.startswith("opkg disk "):
                self.server.disk = ["opkg", " disk storage:/"]
            result = {"status": [{"status": "message", "message": "OK"}]}
        else:
            status = 404
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())


class SetupTests(unittest.TestCase):
    def test_http_session(self):
        shells = [exe for exe in ("powershell.exe", "pwsh") if shutil.which(exe)]
        if not shells:
            self.skipTest("PowerShell unavailable")
        with HTTPServer(("127.0.0.1", 0), Router) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                for shell in shells:
                    server.actions, server.disk = [], []
                    script = r"""
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Net.Http
. ./keenetic-setup.ps1
function Confirm-KnChange {}
function Get-KnRequiredBytes { 56MB }
function Test-KnPort { $true }
function ssh.exe {
    if ($args -notcontains '222' -or $args[-1] -notmatch 'passwd && wget .*router-install.sh && sh /tmp/sv.sh$') {throw 'ssh args'}
    $global:LASTEXITCODE = 0
    Write-Host 'SSH_OK'
}
$auth = @{login='admin';secret=(ConvertTo-SecureString 'example' -AsPlainText -Force)}
$client = [Net.Http.HttpClient]::new()
$client.BaseAddress = [uri]'http://127.0.0.1:PORT/'
$router = '127.0.0.1'
Connect-KnAdmin
Invoke-KnSetup
$client.Dispose()
"""
                    proc = subprocess.run([shell, "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                           "RemoteSigned", "-Command", script.replace("PORT", str(server.server_port))],
                                          cwd=ROOT, env={k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"},
                                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=25)
                    self.assertEqual(proc.returncode, 0, proc.stdout)
                    self.assertIn(b"SSH_OK", proc.stdout)
                    self.assertEqual([data for path, data in server.actions if path == "/rci/parse"], [
                        "opkg disk storage:/ https://bin.entware.net/aarch64-k3.10/installer/aarch64-installer.tar.gz",
                        "system configuration save"])
            finally:
                server.shutdown()
                worker.join()
