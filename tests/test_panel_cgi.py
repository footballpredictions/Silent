"""Local panel reports the running tunnel and releases profile response files."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHELL = shutil.which("sh")
if not SHELL and os.name == "nt":
    candidate = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/bin/sh.exe"
    if candidate.is_file():
        SHELL = str(candidate)
SESSION = (ROOT / "files/usr/lib/silent-vpn/session.sh").read_text(encoding="utf-8")
CONNECTED = SESSION[SESSION.index("sv_session_connected()"):SESSION.index("sv_connect_abort()")]


@unittest.skipUnless(SHELL, "POSIX shell required for panel CGI scenarios")
class PanelCgiTests(unittest.TestCase):
    def test_logout_returns_before_the_temporary_channel(self):
        lib = (ROOT / "files/usr/lib/silent-vpn").as_posix()
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, f'''
export SV_LIB="{lib}"
. "$SV_LIB/session.sh"
sv_path_clear() {{ sleep 3; echo clear > "$SV_RUN/slow"; }}
sv_gate_up() {{ sleep 3; echo gate > "$SV_RUN/slow"; }}
sv_cloak_stop() {{ :; }}
sv_log() {{ :; }}
mkdir -p "$SV_VAR" "$SV_RUN"
printf '%s' secret > "$SV_VAR/access_token"
start=$(date +%s)
sv_panel_logout
end=$(date +%s)
echo elapsed=$((end - start))
if [ ! -s "$SV_VAR/access_token" ]; then echo token-gone; fi
''')
            self.assertIn("token-gone", output)
            elapsed = int(output.split("elapsed=", 1)[1].split()[0])
            self.assertLess(elapsed, 2, output)

    def test_call_in_stores_the_token_and_returns(self):
        lib = (ROOT / "files/usr/lib/silent-vpn").as_posix()
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, f'''
export SV_LIB="{lib}"
. "$SV_LIB/session.sh"
wget() {{ sleep 3; printf '%s' '{{"error":{{"error_msg":"slow"}}}}'; }}
sv_cloak_stop() {{ :; }}
sv_cloak_start_bootstrap() {{ return 0; }}
sv_cloak_wait() {{ return 0; }}
sv_path_apply_turn() {{ return 0; }}
sv_log() {{ :; }}
start=$(date +%s)
sv_call_in_begin 'vk1.a.real-token'
end=$(date +%s)
echo elapsed=$((end - start))
if [ -s "$SV_VAR/vk-token" ]; then echo token-saved; fi
if grep -q real-token "$SV_RUN/call-in.json" "$SV_RUN/panel.log" 2>/dev/null; then echo token-leaked; fi
''')
            self.assertIn("token-saved", output)
            self.assertNotIn("token-leaked", output)
            elapsed = int(output.split("elapsed=", 1)[1].split()[0])
            self.assertLess(elapsed, 2, output)

    def test_connect_answers_before_the_tunnel_restarts(self):
        source = (ROOT / 'files/www/cgi-bin/silent-api').read_text(encoding='utf-8')
        source = source.replace('SV_LIB="/usr/lib/silent-vpn"', '')
        for name in ['common', 'hive', 'session']:
            source = source.replace(f'. "$SV_LIB/{name}.sh"', '')
        with tempfile.TemporaryDirectory() as directory:
            started = __import__('time').monotonic()
            output = self.run_script(directory, r'''
sv_mkdir() { :; }
sv_http_allow_lan() { return 0; }
sv_session_active() { return 0; }
sv_connect_pending() { return 1; }
sv_connect_full() { echo body >> "$SV_RUN/trace"; sleep 3; }
PATH_INFO=/connect
REQUEST_METHOD=POST
''' + source)
            elapsed = __import__('time').monotonic() - started
            self.assertLess(elapsed, 2, output)
            self.assertIn('"started":true', output)
            self.assertNotIn('Failed to fetch', output)

    def test_servers_cgi_rejects_an_api_error_without_inventing_a_selection(self):
        source = (ROOT / "files/www/cgi-bin/silent-api").read_text(encoding="utf-8")
        source = source.replace('SV_LIB="/usr/lib/silent-vpn"', '')
        for name in ("common", "hive", "session"):
            source = source.replace(f'. "$SV_LIB/{name}.sh"', '')
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, r'''
sv_mkdir() { :; }
sv_http_allow_lan() { return 0; }
sv_session_active() { return 0; }
sv_hive_selected_slot() { return 1; }
sv_hive_servers() {
    printf '{"detail":"Сервер временно недоступен"}' > "$SV_RUN/api.json"
    printf '%s\n' "$SV_RUN/api.json"
}
PATH_INFO=/servers
REQUEST_METHOD=GET
''' + source)
        self.assertIn("Status: 502", output)
        self.assertNotIn("selected_server", output)

    def test_disconnect_cgi_reports_failed_cleanup(self):
        source = (ROOT / 'files/www/cgi-bin/silent-api').read_text(encoding='utf-8')
        source = source.replace('SV_LIB="/usr/lib/silent-vpn"', '')
        for name in ['common', 'hive', 'session']:
            source = source.replace(f'. "$SV_LIB/{name}.sh"', '')
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, r'''
sv_mkdir() { :; }
sv_http_allow_lan() { return 0; }
sv_session_active() { return 0; }
sv_disconnect_full() { return 1; }
PATH_INFO=/disconnect
REQUEST_METHOD=POST
''' + source)
            self.assertIn('Status: 500', output)
            self.assertNotIn('"ok":true', output)

    def test_exclusions_cgi_does_not_report_success_when_policy_fails(self):
        source = (ROOT / 'files/www/cgi-bin/silent-api').read_text(encoding='utf-8')
        source = source.replace('SV_LIB="/usr/lib/silent-vpn"', '')
        for name in ['common', 'hive', 'session']:
            source = source.replace(f'. "$SV_LIB/{name}.sh"', '')
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, r'''
sv_mkdir() { :; }
sv_http_allow_lan() { return 0; }
sv_session_active() { return 0; }
sv_session_connected() { return 1; }
sv_panel_logout() { :; }
jsonfilter() { cat >/dev/null; echo true; }
# ash rejects function names with hyphens. Mock the executable on PATH.
printf '#!/bin/sh\necho "$*" > "$SV_RUN/ctl-call"\nexit 1\n' > "$SV_RUN/silent-vpn-ctl"
chmod +x "$SV_RUN/silent-vpn-ctl"
export PATH="$SV_RUN:$PATH"
uci() { echo 1; }
PATH_INFO=/exclusions
REQUEST_METHOD=POST
''' + source)
            self.assertEqual((Path(directory) / "ctl-call").read_text().strip(), "ru-direct 1")
            self.assertIn('Status: 503', output)
            self.assertNotIn('Status: 200', output)

    def run_script(self, directory, script):
        # Windows CreateProcess truncates long `sh -c` strings (~8k); run from a file.
        environment = os.environ.copy()
        environment.update(SV_RUN=Path(directory).as_posix(), SV_VAR=Path(directory).as_posix())
        path = Path(directory) / "panel-cgi.sh"
        path.write_text(script.replace("\r\n", "\n"), encoding="utf-8", newline="\n")
        return subprocess.run([SHELL, str(path)], env=environment, capture_output=True,
                              text=True, encoding="utf-8", timeout=10, check=True).stdout

    def test_local_online_requires_live_process_and_applied_path(self):
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, CONNECTED + r'''
touch "$SV_RUN/connected" "$SV_RUN/path.up"
echo $$ > "$SV_RUN/cloak.pid"
sv_tunnel_api_ready() { return 0; }
sv_session_connected && echo LIVE
sv_tunnel_api_ready() { return 1; }
sv_session_connected || echo NO_ROUTE
sv_tunnel_api_ready() { return 0; }
rm "$SV_RUN/path.up"
sv_session_connected || echo NO_PATH
touch "$SV_RUN/path.up"
echo 99999999 > "$SV_RUN/cloak.pid"
sv_session_connected || echo DEAD
echo invalid > "$SV_RUN/cloak.pid"
sv_session_connected || echo INVALID
''')
            self.assertEqual(output.splitlines(), ["LIVE", "NO_ROUTE", "NO_PATH", "DEAD", "INVALID"])

    def test_call_in_reads_the_vk_redirect_without_a_pasted_address(self):
        lib = (ROOT / "files/usr/lib/silent-vpn").as_posix()
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, f'''
export SV_LIB="{lib}"
. "$SV_LIB/session.sh"
wget() {{ :; }}
sv_cloak_stop() {{ :; }}
sv_cloak_start_bootstrap() {{ return 0; }}
sv_cloak_wait() {{ return 0; }}
sv_path_apply_turn() {{ return 0; }}
sv_log() {{ :; }}
curl() {{
  hdr=""
  out=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -D) hdr="$2"; shift 2 ;;
      -o) out="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  printf '%s\\n' 'HTTP/1.1 302 Found' 'Location: https://oauth.vk.ru/blank.html#access_token=vk1.a.real-token&expires_in=0&user_id=1' > "$hdr"
  : > "$out"
}}
printf 'remixsid\\tsecret\\n' > "$SV_RUN/vk-login.jar"
sv_vk_wait
if [ -s "$SV_VAR/vk-token" ]; then echo token-saved; fi
if grep -q real-token "$SV_RUN/call-in.json" "$SV_RUN/panel.log" 2>/dev/null; then echo token-leaked; fi
[ "$(sv_urldecode 'https%3A%2F%2Fid.vk.com%2Fauth')" = "https://id.vk.com/auth" ] && echo decoded
sv_vk_allowed "http://127.0.0.1/" && echo allowed-private || echo rejected-private
sv_vk_allowed "https://vk.com.evil.com/" && echo allowed-lookalike || echo rejected-lookalike
token="$(sv_vk_token_from 'https://oauth.vk.ru/blank.html#access_token=vk1.a.shortlived&expires_in=3600')"
[ -z "$token" ] && echo temporary-ignored
''')
            self.assertIn('{"ready":true}', output)
            self.assertIn("token-saved", output)
            self.assertNotIn("token-leaked", output)
            self.assertNotIn("real-token", output)
            self.assertIn("decoded", output)
            self.assertIn("rejected-private", output)
            self.assertIn("rejected-lookalike", output)
            self.assertIn("temporary-ignored", output)

    def test_vk_login_puts_the_auth_query_on_the_browser_url(self):
        lib = (ROOT / "files/usr/lib/silent-vpn").as_posix()
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, f'''
export SV_LIB="{lib}"
. "$SV_LIB/session.sh"
curl() {{
  hdr=""
  out=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -D) hdr="$2"; shift 2 ;;
      -o) out="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  printf '%s\\n' 'HTTP/1.1 302 Found' 'Location: https://id.vk.com/auth?app_id=7793118&response_type=token&redirect_uri=https%3A%2F%2Foauth.vk.com%2Fblank.html&return_auth_hash=abc' > "$hdr"
  : > "$out"
}}
sv_vk_open "$SV_VK_AUTHORIZE" 1 GET || true
''')
            self.assertIn("Status: 200", output)
            self.assertIn('location.replace("/cgi-bin/silent-api/vk?', output)
            self.assertIn("app_id=7793118", output)
            self.assertIn("return_auth_hash=abc", output)
            self.assertIn("Открываем вход VK", output)
            self.assertNotIn("Некорректный URL", output)
            source = (ROOT / "files/usr/lib/silent-vpn/session.sh").read_text(encoding="utf-8")
            self.assertNotIn("Location.prototype", source)

    def test_vk_login_page_is_proxied_without_a_paste_field(self):
        lib = (ROOT / "files/usr/lib/silent-vpn").as_posix()
        with tempfile.TemporaryDirectory() as directory:
            output = self.run_script(directory, f'''
export SV_LIB="{lib}"
. "$SV_LIB/session.sh"
curl() {{
  hdr=""
  out=""
  while [ $# -gt 0 ]; do
    case "$1" in
      -D) hdr="$2"; shift 2 ;;
      -o) out="$2"; shift 2 ;;
      *) shift ;;
    esac
  done
  printf '%s\\n' 'HTTP/1.1 200 OK' 'Content-Type: text/html; charset=utf-8' > "$hdr"
  printf '%s\\n' '<head><title>VK</title></head>' > "$out"
}}
sv_vk_open "$SV_VK_AUTHORIZE" 1 GET
''')
            self.assertIn("<title>VK</title>", output)
            self.assertIn("/cgi-bin/silent-api/vk-wait", output)
            self.assertNotIn("вставьте", output)
            self.assertIn("oauth.vk.com/authorize", (ROOT / "files/usr/lib/silent-vpn/session.sh").read_text(encoding="utf-8"))

    def test_profile_cgi_removes_its_response_without_clearing_session(self):
        # Run the actual CGI dispatch. The API boundary substitutes a profile file,
        # so cleanup is tested without accessing any real account or network.
        source = (ROOT / "files/www/cgi-bin/silent-api").read_text(encoding="utf-8")
        source = source.replace('SV_LIB="/usr/lib/silent-vpn"', '')
        for name in ["common", "hive", "session"]:
            source = source.replace(f'. "$SV_LIB/{name}.sh"', '')
        with tempfile.TemporaryDirectory() as directory:
            script = r'''
sv_mkdir() { mkdir -p "$SV_RUN"; }
sv_http_allow_lan() { return 0; }
sv_session_active() { return 0; }
sv_session_connected() { return 1; }
sv_panel_logout() { :; }
sv_hive_me() {
    printf '{"email":"fixture@example.test"}' > "$SV_RUN/profile.tmp"
    echo "$SV_RUN/profile.tmp"
}
printf '%s' 'fixture-token' > "$SV_VAR/access_token"
PATH_INFO=/profile
''' + source + r'''
[ ! -f "$SV_RUN/profile.tmp" ] && echo CLEANED
[ -s "$SV_VAR/access_token" ] && echo SESSION_PRESERVED
'''
            output = self.run_script(directory, script)
            self.assertIn('{"email":"fixture@example.test"}', output)
            self.assertIn("CLEANED", output)
            self.assertIn("SESSION_PRESERVED", output)


if __name__ == "__main__":
    unittest.main()
