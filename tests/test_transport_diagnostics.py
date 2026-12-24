"""Exercise the OpenWrt transport log filter with the WDTT line format."""
import subprocess
import tempfile
import unittest
from pathlib import Path

from test_path_runtime import ROOT, SHELL


@unittest.skipUnless(SHELL, "POSIX shell required")
class TransportDiagnosticsTests(unittest.TestCase):
    def test_tunnel_rate_peak_uses_actual_interval_and_per_core_load(self):
        script = ROOT / "files/usr/lib/silent-vpn/transport-log.awk"
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory)
            (proc / "net").mkdir()
            driver = proc / "samples.awk"
            driver.write_text(r'''
function sample(t, rx, tx, idle, errors) {
    print t, 0 > root "/uptime"
    close(root "/uptime")
    print "eth0: 99999999 0 0 0 0 0 0 0 99999999 0 0 0 0 0 0 0" > root "/net/dev"
    print "svpath:", rx, 1, 0, 0, 0, 0, 0, 0, tx, 1, 0, 0, 0, 0, 0, 0 >> root "/net/dev"
    close(root "/net/dev")
    print "cpu0", t * 10, 0, 0, t * 90, 0, 0, 0, 0 > root "/stat"
    print "cpu1", t * 100 - idle, 0, 0, idle, 0, 0, 0, 0 >> root "/stat"
    close(root "/stat")
    print "Udp: InDatagrams RcvbufErrors SndbufErrors" > root "/net/snmp"
    print "Udp: 50", errors, 2 >> root "/net/snmp"
    close(root "/net/snmp")
    print "sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode ref pointer drops" > root "/net/udp"
    print "0: 0100007F:2329 00000000:0000 07 0:0 00:0 0 0 0 200 2 0 100" >> root "/net/udp"
    print "1: 0100007F:2328 00000000:0000 07 0:0 00:0 0 0 0 201 2 0", int(t/2) >> root "/net/udp"
    close(root "/net/udp")
    sample_traffic()
}
BEGIN {
    sample(100, 10000000000, 100, 3000, 50)
    sample(104, 10020000000, 1000100, 3040, 53)
    sample(108, 10040000000, 2000100, 3080, 53)
    sample(111, 1, 1, 3100, 0)
    sample(114, 100, 100, 3110, 0)
    sample(117, 200, 200, 3120, 0)
    sample(120, 300, 300, 3130, 0)
    sample(123, 3750300, 300, 3160, 0)
}
''', encoding="utf-8", newline="\n")
            output = subprocess.check_output(
                [SHELL, "-c", 'awk -v root="$1" -v iface=svpath -f "$2" -f "$3" /dev/null',
                 "test", str(proc), str(script), str(driver)],
                text=True, encoding="utf-8", timeout=8,
            )
        self.assertEqual(output.splitlines(), [
            "Замер VPN — ↓ 40.0 ↑ 2.0 Мбит/с, CPU1 90%, ошибки буферов датаграмм 3, потери сокета 9000 — 2",
            "Замер VPN — ↓ 10.0 ↑ 0.0 Мбит/с, CPU1 90%, ошибки буферов датаграмм 0, потери сокета 9000 — 1",
        ])

    def test_counts_ready_workers_and_only_reports_known_retry_reasons(self):
        script = ROOT / "files/usr/lib/silent-vpn/transport-log.awk"
        trace = """
2026/12/20 12:00:00 [ДИСП] Воркер #3 зарегистрирован (всего: 1)
2026/12/20 12:00:00 [ВОРКЕР #4] [DTLS] Реле не ответило, пробуем запасной адрес
2026/12/20 12:00:00 [ВОРКЕР #5] [TURN] Квота, следующий сервер
2026/12/20 12:00:00 [ВОРКЕР #6] [TURN] Allocate вернул неполный ответ, TOKEN_SECRET
2026/12/20 12:00:00 [ВОРКЕР #7] Ошибка конфига: KEY_SECRET
2026/12/20 12:00:00 [ДИСП] Приёмный буфер: 2048 КиБ
2026/12/20 12:00:00 [ДИСП] Приёмный буфер: 2048 КиБ KEY_SECRET
2026/12/20 12:00:00 [ДИСП] Пакетная запись: до 16 датаграмм
2026/12/20 12:00:00 [ДИСП] Пакетная запись: до 16 датаграмм KEY_SECRET
2026/12/20 12:00:00 [ДИСП] Пакетная запись недоступна
2026/12/20 12:00:00 [ДИСП] Переполнение очереди: 14
2026/12/20 12:00:00 [ДИСП] Переполнение очереди: 5 KEY_SECRET
2026/12/20 12:00:01 [СТАТИСТИКА] Активных: 2 | Трафик: 0.17 МБ
2026/12/20 12:00:04 [СТАТИСТИКА] Активных: 2 | Трафик: 0.17 МБ
2026/12/20 12:00:07 [СТАТИСТИКА] Активных: 2 | Трафик: 0.19 МБ
2026/12/20 12:00:08 [ДИСП] Воркер #3 отключён (осталось: 0)
2026/12/20 12:00:10 [СТАТИСТИКА] Активных: 0 | Трафик: 0.19 МБ
2026/12/20 12:00:13 [СТАТИСТИКА] Активных: 300 | Трафик: 0.19 МБ
"""
        result = subprocess.run(
            [SHELL, "-c", 'awk -v target=63 -f "$1"', "test", str(script)],
            input=trace, text=True, encoding="utf-8", capture_output=True, check=True, timeout=8,
        )
        self.assertEqual(result.stdout.splitlines(), [
            "Буфер сокета 9000 — 2048 КиБ",
            "Пакетная запись: до 16 датаграмм",
            "Пакетная запись недоступна. Передача по одной датаграмме",
            "Очередь VPN — отброшено пакетов 14",
            "Потоки — готово 1/63, соединений 2",
            "Повторы транспорта — DTLS 1, квота TURN 1, TURN Allocate 1, GETCONF 1",
            "Потоки — готово 0/63, соединений 0",
        ])
