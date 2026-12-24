"""Exercise the OpenWrt transport log filter with the WDTT line format."""
import subprocess
import unittest

from test_path_runtime import ROOT, SHELL


@unittest.skipUnless(SHELL, "POSIX shell required")
class TransportDiagnosticsTests(unittest.TestCase):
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
2026/12/20 12:00:00 [ДИСП] Запись в WireGuard: 8 горутин
2026/12/20 12:00:00 [ДИСП] Запись в WireGuard: 8 горутин TOKEN_SECRET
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
            "Запись в WireGuard: 8 горутин",
            "Пакетная запись: до 16 датаграмм",
            "Пакетная запись недоступна. Передача по одной датаграмме",
            "Очередь VPN — отброшено пакетов 14",
            "Потоки — готово 1/63, соединений 2",
            "Повторы транспорта — DTLS 1, квота TURN 1, TURN Allocate 1, GETCONF 1",
            "Потоки — готово 0/63, соединений 0",
        ])
