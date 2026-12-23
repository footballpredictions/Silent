"""Run the SSH installer in a temporary Entware tree, without network access."""
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

from test_network import BASH, ROOT


class RemoteInstallTests(unittest.TestCase):
    def run_install(self, free=100000, memory="MemAvailable: 32768 kB", after=None, build_id="a" * 64,
                    archive_mode="missing"):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            opt = base / "opt"
            (opt / "etc/ndm").mkdir(parents=True)
            (opt / "bin").mkdir()
            (base / "meminfo").write_text(memory + "\n")
            info = {"size": 1048576, "unpacked_size": 2097152}
            digest = "a" * 64
            if archive_mode != "missing":
                (base / "fixture-install.sh").write_bytes(b"echo installed >> actions\n")
                (base / "fixture-arch").write_bytes(b"aarch64\n")
                (base / "fixture-version").write_bytes(b"1.0.179\n")
                (base / "fixture-package").write_bytes(b"{}\n")
                archive = base / "good.tar.gz"
                with tarfile.open(archive, "w:gz") as package:
                    for label, name in (("install.sh", "install.sh"), ("arch", "ARCH"),
                                        ("version", "VERSION"), ("package", "PACKAGE.json")):
                        package.add(base / ("fixture-" + label), "silent-vpn-keenetic-1.0.179/" + name)
                data = archive.read_bytes()
                info["size"] = len(data)
                digest = hashlib.sha256(data).hexdigest()
                (base / "bad.tar.gz").write_bytes(bytes([data[0] ^ 1]) + data[1:])
            (base / "manifest").write_text(json.dumps({"keenetic": {"arches": {
                "armv7": {"size": 100, "unpacked_size": 100}, "aarch64": info}}}, indent=2))
            (base / "build-id").write_text(build_id)
            commands = {
                "id": "echo 0",
                "uname": "echo aarch64",
                "opkg": 'echo opkg >> actions',
                "df": f'free={free}\nif [ -f actions ]; then free={after or free}; fi\necho "dev 100000 0 $free 0% /opt"',
                "wget": f'''mode={archive_mode}
                    out=
                    while [ "$#" -gt 1 ]; do
                        case "$1" in
                            -O) out="$2"; shift ;;
                        esac
                        shift
                    done
                    case "$1" in
                    https://silentvpn3.github.io/releases.json) cp manifest "$out" ;;
                    https://silentvpn3.github.io/keenetic/silent-vpn-keenetic-1.0.179-aarch64.tar.gz)
                        echo pages >> actions
                        case "$mode" in
                            pages) cp good.tar.gz "$out" ;;
                            corrupt|invalid) cp bad.tar.gz "$out" ;;
                            *) exit 42 ;;
                        esac ;;
                    https://github.com/silentvpn3/silentvpn3.github.io/releases/download/v1.0.179/silent-vpn-keenetic-1.0.179-aarch64.tar.gz)
                        echo github >> actions
                        case "$mode" in
                            github|corrupt|pages) cp good.tar.gz "$out" ;;
                            invalid) cp bad.tar.gz "$out" ;;
                            *) exit 42 ;;
                        esac ;;
                    *) exit 43 ;;
                esac''',
                "jq": '''case "$*" in
                    *'test('*|*'match('*|*'sub('*) echo 'jq was compiled without ONIGURUMA regex' >&2; exit 5 ;;
                    *".build_id "*) cat build-id ;;
                    *".size "*) echo ''' + str(info["size"]) + ''' ;;
                    *".unpacked_size "*) echo 2097152 ;;
                    *".version "*) echo 1.0.179 ;;
                    *".sha256 "*) echo ''' + digest + ''' ;;
                    *) echo '{}' ;;
                esac''',
            }
            for name, body in commands.items():
                target = opt / "bin" / name
                target.write_text("#!/bin/sh\n" + body + "\n", newline="\n")
                target.chmod(0o755)
            script = (ROOT / "remote-install.sh").read_text(encoding="utf-8")
            script = script.replace("/opt", "./opt").replace("/proc/meminfo", "meminfo")
            # BusyBox ash can prefer its compiled-in applets over PATH.
            # Route these commands through the fixtures even on that shell.
            stubs = "".join(f'{name}() {{ ./opt/bin/{name} "$@"; }}\n'
                            for name in ("id", "uname", "df", "wget"))
            script = stubs + script
            (base / "installer.sh").write_bytes(script.encode("utf-8"))
            result = subprocess.run([BASH, "./installer.sh"], cwd=base, capture_output=True,
                                    text=True, encoding="utf-8", timeout=10)
            self.assertFalse(list(opt.glob("share/silent-keenetic-install.*")))
            actions = base / "actions"
            return result, actions.read_text().splitlines() if actions.exists() else []

    def test_low_disk_or_ram_stops_before_opkg(self):
        for options, message in [
            (dict(free=12288), "свободно 12.0 МБ, нужно 13.0 МБ"),
            (dict(memory="MemFree: 8192 kB"), "свободно 8.0 МБ, нужно 32.0 МБ"),
            (dict(memory="MemAvailable: 0 kB\nMemFree: 99999 kB"), "свободно 0.0 МБ"),
            (dict(memory=""), "Не удалось проверить"),
            (dict(free="unknown"), "Не удалось проверить"),
        ]:
            with self.subTest(options=options):
                result, actions = self.run_install(**options)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(actions, [])
                self.assertIn(message, result.stderr)

    def test_exact_capacity_continues_to_archive(self):
        result, actions = self.run_install(free=13312)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Памяти достаточно", result.stdout)
        self.assertEqual(actions, ["opkg", "opkg", "pages", "github"])

    def test_entware_without_regex_still_rejects_invalid_build_id(self):
        for value in ("", "a" * 63, "b" * 65, "a" * 63 + "G", "a" * 31 + "\n" + "b" * 32):
            with self.subTest(value=value):
                result, actions = self.run_install(build_id=value)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("build_id", result.stderr)
                self.assertEqual(actions, ["opkg", "opkg"])

    def test_prefers_verified_pages_archive(self):
        result, actions = self.run_install(archive_mode="pages")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(actions, ["opkg", "opkg", "pages", "installed"])

    def test_falls_back_to_github_on_missing_or_corrupt_mirror(self):
        for mode in ("github", "corrupt"):
            with self.subTest(mode=mode):
                result, actions = self.run_install(archive_mode=mode)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(actions, ["opkg", "opkg", "pages", "github", "installed"])

    def test_rejects_archive_when_both_hashes_are_wrong(self):
        result, actions = self.run_install(archive_mode="invalid")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA256", result.stderr)
        self.assertEqual(actions, ["opkg", "opkg", "pages", "github"])

    def test_packages_can_reduce_available_space(self):
        result, actions = self.run_install(after=1024)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(actions, ["opkg", "opkg"])
        self.assertIn("свободно 1.0 МБ, нужно 13.0 МБ", result.stderr)

    def test_landing_copy(self):
        published = ROOT.parent / "landing/keenetic-install.sh"
        if published.exists():
            self.assertEqual(published.read_text(encoding="utf-8"),
                             (ROOT / "remote-install.sh").read_text(encoding="utf-8"))
