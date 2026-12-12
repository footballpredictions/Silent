"""Run the SSH installer in a temporary Entware tree, without network access."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_network import BASH, ROOT


class RemoteInstallTests(unittest.TestCase):
    def run_install(self, free=100000, memory="MemAvailable: 32768 kB", after=None, build_id="a" * 64):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            opt = base / "opt"
            (opt / "etc/ndm").mkdir(parents=True)
            (opt / "bin").mkdir()
            (base / "meminfo").write_text(memory + "\n")
            info = {"size": 1048576, "unpacked_size": 2097152}
            (base / "manifest").write_text(json.dumps({"keenetic": {"arches": {
                "armv7": {"size": 100, "unpacked_size": 100}, "aarch64": info}}}, indent=2))
            (base / "build-id").write_text(build_id)
            commands = {
                "id": "echo 0",
                "uname": "echo aarch64",
                "opkg": 'echo opkg >> actions',
                "df": f'free={free}\nif [ -f actions ]; then free={after or free}; fi\necho "dev 100000 0 $free 0% /opt"',
                "wget": '''case "$*" in
                    *releases.json) cp manifest "$3" ;;
                    *) echo archive >> actions; exit 42 ;;
                esac''',
                "jq": '''case "$*" in
                    *'test('*|*'match('*|*'sub('*) echo 'jq was compiled without ONIGURUMA regex' >&2; exit 5 ;;
                    *".build_id "*) cat build-id ;;
                    *".size "*) echo 1048576 ;;
                    *".unpacked_size "*) echo 2097152 ;;
                    *".version "*) echo 1.0.179 ;;
                    *".sha256 "*) echo ''' + "a" * 64 + ''' ;;
                    *) echo '{}' ;;
                esac''',
            }
            for name, body in commands.items():
                target = opt / "bin" / name
                target.write_text("#!/bin/sh\n" + body + "\n", newline="\n")
                target.chmod(0o755)
            script = (ROOT / "remote-install.sh").read_text(encoding="utf-8")
            script = script.replace("/opt", "./opt").replace("/proc/meminfo", "meminfo")
            result = subprocess.run([BASH, "-c", script], cwd=base, capture_output=True,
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
        self.assertEqual(result.returncode, 42, result.stdout + result.stderr)
        self.assertIn("Памяти достаточно", result.stdout)
        self.assertEqual(actions, ["opkg", "opkg", "archive"])

    def test_entware_without_regex_still_rejects_invalid_build_id(self):
        for value in ("", "a" * 63, "b" * 65, "a" * 63 + "G", "a" * 31 + "\n" + "b" * 32):
            with self.subTest(value=value):
                result, actions = self.run_install(build_id=value)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("build_id", result.stderr)
                self.assertNotIn("archive", actions)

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
