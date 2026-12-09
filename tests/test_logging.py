"""Production diagnostics must not write logs or expose older diagnostics."""
import subprocess
import tempfile
import unittest
from pathlib import Path
from test_path_runtime import ROOT, SHELL


@unittest.skipUnless(SHELL, 'POSIX shell required')
class LoggingTests(unittest.TestCase):
    def test_agent_log_is_silent_and_does_not_write_files_or_syslog(self):
        common = (ROOT / 'files/usr/lib/silent-vpn/common.sh').read_text(encoding='utf-8')
        with tempfile.TemporaryDirectory() as directory:
            logs = Path(directory) / 'logs'
            logs.mkdir()
            script = common.replace('/var/log', './logs') + '''
logger() { echo syslog-called; }
sv_log 'connection diagnostics'
'''
            driver = Path(directory) / 'check.sh'
            driver.write_text(script, encoding='utf-8', newline='\n')
            result = subprocess.run([SHELL, str(driver)], cwd=directory, capture_output=True,
                                    text=True, encoding='utf-8', timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout, '')
            self.assertEqual(result.stderr, '')
            self.assertEqual(list(logs.iterdir()), [])

    def test_old_log_endpoints_do_not_return_or_modify_saved_logs(self):
        cgi = (ROOT / 'files/www/cgi-bin/silent-api').read_text(encoding='utf-8')
        routes = cgi[cgi.index('case "$OP" in'):].replace('/var/log', './logs')
        with tempfile.TemporaryDirectory() as directory:
            logs = Path(directory) / 'logs'
            logs.mkdir()
            saved = logs / 'silent-vpn.log'
            saved.write_text('old private diagnostics', encoding='utf-8')
            script = '''
SV_RUN=./run
mkdir -p "$SV_RUN"
sv_panel_log_show() { echo "19:55:35 Временный канал включён"; }
sv_status_dump() { echo private-snapshot; }
''' + 'OP=log\n' + routes
            driver = Path(directory) / 'show.sh'
            driver.write_text(script, encoding='utf-8', newline='\n')
            result = subprocess.run([SHELL, str(driver)], cwd=directory, capture_output=True,
                                    text=True, encoding='utf-8', timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('Временный канал включён', result.stdout)
            self.assertNotIn('private', result.stdout)
            self.assertNotIn('Лог отключён', result.stdout)
            self.assertEqual(saved.read_text(encoding='utf-8'), 'old private diagnostics')
            cleared = '''
SV_RUN=./run
mkdir -p "$SV_RUN"
echo raw > "$SV_RUN/panel.log"
sv_status_dump() { echo private-snapshot; }
OP=log-clear
''' + routes
            driver = Path(directory) / 'clear.sh'
            driver.write_text(cleared, encoding='utf-8', newline='\n')
            result = subprocess.run([SHELL, str(driver)], cwd=directory, capture_output=True,
                                    text=True, encoding='utf-8', timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('Лог очищен', result.stdout)
            self.assertEqual(saved.read_text(encoding='utf-8'), 'old private diagnostics')
            self.assertEqual((Path(directory) / 'run' / 'panel.log').read_text(encoding='utf-8'), '')

    def test_panel_log_shows_short_russian_lines(self):
        common = ROOT / 'files/usr/lib/silent-vpn/common.sh'
        with tempfile.TemporaryDirectory() as directory:
            run = Path(directory) / 'run'
            run.mkdir()
            (run / 'panel.log').write_text(
                '19:53:11 lan name example\n'
                '19:55:32 включается временный канал\n'
                '19:55:35 xfer SECRETKEY\t92\t180\n'
                '19:55:35 ping ok attempt=1\n'
                '19:55:35 временный канал включён n=9\n'
                '19:56:39 конфиги получены\n'
                '19:57:36 основной канал workers=63 hashes=6\n'
                '19:57:36 cloak started pid=1 peer=1.2.3.4:56000 streams=63 mode=teams\n'
                '19:57:36 сервер 87.58.213.193:56000\n'
                '19:57:40 туннель ответил\n'
                '19:57:50 connect ok\n',
                encoding='utf-8', newline='\n')
            driver = Path(directory) / 'filter.sh'
            driver.write_text(
                f'SV_RUN={run.as_posix()}\n. "{common.as_posix()}"\nsv_panel_log_show\n',
                encoding='utf-8', newline='\n')
            result = subprocess.run([SHELL, str(driver)], capture_output=True,
                                    text=True, encoding='utf-8', timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn('SECRETKEY', result.stdout)
            self.assertNotIn('lan name', result.stdout)
            self.assertNotIn('ping ok', result.stdout)
            self.assertIn('19:55:32 Включается временный канал', result.stdout)
            self.assertIn('19:55:35 Временный канал включён, 9 воркеров', result.stdout)
            self.assertIn('19:56:39 Конфиги получены', result.stdout)
            self.assertIn('19:57:36 Основной канал, 63 воркера, 6 хешей', result.stdout)
            self.assertIn('19:57:36 Сервер 87.58.213.193:56000', result.stdout)
            self.assertIn('19:57:40 Туннель ответил', result.stdout)
            self.assertIn('19:57:50 Подключено', result.stdout)
