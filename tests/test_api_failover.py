import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMMON = (ROOT / "files/usr/lib/silent-vpn/common.sh").read_text(encoding="utf-8")
SHELL = shutil.which("sh")
if not SHELL and os.name == "nt":
    git_shell = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/bin/sh.exe"
    if git_shell.is_file():
        SHELL = str(git_shell)


class ApiFailoverTests(unittest.TestCase):
    def test_public_bases_cells_then_hive(self):
        start = COMMON.index("sv_api_bases()")
        chunk = COMMON[start : start + 900]
        hive = chunk.index("SV_PUBLIC_API")
        cell1 = chunk.index("87.58.213.193:9100")
        cell2 = chunk.index("78.17.74.27:9100")
        self.assertLess(cell1, cell2)
        self.assertLess(cell1, hive)
        self.assertIn("sv_hive_timeout_for", COMMON)

    def test_old_hive_override_is_ignored(self):
        self.assertIn("*132.243.234.162*", COMMON)


@unittest.skipUnless(SHELL, "POSIX shell required for API transport scenarios")
class ApiTransportTests(unittest.TestCase):
    def request(self, successful_base, tunnel_up=False, *, failed_with_body=False, method="GET", tunnel_ready=True, expect_success=True):
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory)
            if tunnel_up:
                (run / "path.up").touch()
            environment = os.environ.copy()
            environment.update(
                SV_LIB=(ROOT / "files/usr/lib/silent-vpn").as_posix(),
                SV_VAR=(run / "state").as_posix(),
                SV_RUN=run.as_posix(),
                SV_API_OVERRIDE="",
                SV_PUBLIC_API="https://89-125-188-100.nip.io",
                SV_TUNNEL_API="http://10.66.66.1:8000",
                SV_TEST_SUCCESS=successful_base + "/api/users/me",
                SV_TEST_ERROR_BODY="1" if failed_with_body else "0",
                SV_TEST_METHOD=method,
                SV_TEST_TUNNEL_READY="0" if tunnel_ready else "1",
            )
            # Exercise the real shell request loop. The stub records attempted
            # URLs and returns a response only for the selected reachable API.
            script = '''
. "$SV_LIB/hive.sh"
sv_tunnel_api_ready() { return "$SV_TEST_TUNNEL_READY"; }
wget() {
    local out="" timeout="" url=""
    while [ "$#" -gt 0 ]; do
        case "$1" in
            -qO|-O) out="$2"; shift ;;
            --timeout=*) timeout="${1#--timeout=}" ;;
            http://*|https://*) url="$1" ;;
        esac
        shift
    done
    printf '%s %s\\n' "$url" "$timeout" >> "$SV_RUN/attempts"
    if [ "$url" != "$SV_TEST_SUCCESS" ]; then
        if [ "$SV_TEST_ERROR_BODY" = 1 ]; then
            printf '{"detail":"temporarily unavailable"}' > "$out"
            echo 'HTTP/1.1 503 Service Unavailable' >&2
        fi
        return 1
    fi
    printf '{"ok":true}' > "$out"
}
if [ "$SV_TEST_METHOD" = POST ]; then
    response="$(sv_hive_post /api/users/me '{}')"
else
    response="$(sv_hive_get /api/users/me)"
fi
cat "$response"
'''
            result = subprocess.run(
                [SHELL, "-c", script], env=environment, text=True,
                capture_output=True, timeout=10, check=True,
            )
            code = (run / "http.code").read_text().strip()
            if expect_success:
                self.assertEqual(result.stdout, '{"ok":true}')
                self.assertEqual(code, "200")
            return (run / "attempts").read_text().splitlines(), code

    def test_reachable_cell_does_not_wait_for_public_hive(self):
        attempts, _ = self.request("http://87.58.213.193:9100")
        self.assertEqual(attempts, [
            "http://87.58.213.193:9100/api/users/me 8",
        ])

    def test_failed_first_cell_uses_second_before_public_hive(self):
        attempts, _ = self.request("http://78.17.74.27:9100")
        self.assertEqual(attempts, [
            "http://87.58.213.193:9100/api/users/me 8",
            "http://78.17.74.27:9100/api/users/me 8",
        ])

    def test_active_vpn_uses_only_its_tunnel_gateway(self):
        attempts, _ = self.request("http://10.66.66.1:8000", tunnel_up=True)
        self.assertEqual(attempts, [
            "http://10.66.66.1:8000/api/users/me 8",
        ])

    def test_live_tunnel_does_not_walk_public_when_gateway_is_silent(self):
        attempts, code = self.request("http://87.58.213.193:9100", tunnel_up=True, expect_success=False)
        self.assertEqual(attempts, ["http://10.66.66.1:8000/api/users/me 8"])
        self.assertEqual(code, "000")

    def test_missing_tunnel_interface_skips_dead_gateway(self):
        attempts, _ = self.request("http://87.58.213.193:9100", tunnel_up=True, tunnel_ready=False)
        self.assertEqual(attempts, [
            "http://87.58.213.193:9100/api/users/me 8",
        ])

    def test_transient_error_body_does_not_stop_get_or_post_failover(self):
        for method in ("GET", "POST"):
            with self.subTest(method=method):
                attempts, _ = self.request("http://78.17.74.27:9100", failed_with_body=True, method=method)
                self.assertEqual(attempts, [
                    "http://87.58.213.193:9100/api/users/me 8",
                    "http://78.17.74.27:9100/api/users/me 8",
                ])

    def test_bearer_token_stays_one_header(self):
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory)
            environment = os.environ.copy()
            environment.update(
                SV_LIB=(ROOT / "files/usr/lib/silent-vpn").as_posix(),
                SV_VAR=(run / "state").as_posix(),
                SV_RUN=run.as_posix(),
                SV_API_OVERRIDE="",
                SV_PUBLIC_API="https://89-125-188-100.nip.io",
                SV_TUNNEL_API="http://10.66.66.1:8000",
                SV_TEST_SUCCESS="https://89-125-188-100.nip.io/api/users/me",
            )
            script = r'''
. "$SV_LIB/hive.sh"
mkdir -p "$SV_VAR"
printf '%s\n' 'abc.def.ghi' > "$SV_VAR/access_token"
wget() {
    local out="" url=""
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --header=Authorization:*) printf '%s\n' "$1" >> "$SV_RUN/headers" ;;
            -qO|-O) out="$2"; shift ;;
            http://*|https://*) url="$1" ;;
        esac
        shift
    done
    printf '%s\n' "$url" >> "$SV_RUN/urls"
    [ "$url" = "$SV_TEST_SUCCESS" ] || return 1
    printf '{"ok":true}' > "$out"
}
sv_hive_get /api/users/me >/dev/null
'''
            subprocess.run(
                [SHELL, "-c", script], env=environment, text=True,
                capture_output=True, timeout=10, check=True,
            )
            self.assertEqual((run / "urls").read_text().splitlines(), [environment["SV_TEST_SUCCESS"]])
            headers = (run / "headers").read_text().splitlines()
            self.assertEqual(headers, ["--header=Authorization: Bearer abc.def.ghi"])


if __name__ == "__main__":
    unittest.main()
