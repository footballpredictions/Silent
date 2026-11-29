package main

import "testing"

func TestRelayJournalWorkerRecoveryDoesNotReportWholeTunnelFailure(t *testing.T) {
	// Replay the reported 63 -> 62 -> 63 recovery. The failed control probes
	// explain one worker replacement, not the health of the entire VPN.
	for _, tc := range []struct {
		raw, message string
	}{
		{"[ДИСП] Воркер #1 зарегистрирован (всего: 63)", "Воркер №1 активен · активных каналов: 63"},
		{"[ВОРКЕР #1] TURN: канал не отвечает на повторную проверку после потери сети", "Воркер №1 · TURN: нет ответа на две проверки · обновляем недоступный канал"},
		{"[ДИСП] Воркер #1 отключён (осталось: 62)", "Воркер №1 отключён · активных каналов: 62"},
		{"[ДИСП] Воркер #1 зарегистрирован (всего: 63)", "Воркер №1 активен · активных каналов: 63"},
	} {
		message, level := relayJournalEvent(tc.raw)
		if message != tc.message || level != 0 {
			t.Errorf("per-worker recovery: got (%q, %d), want (%q, info)", message, level, tc.message)
		}
	}
}

func TestRelayJournalDTLSChannelRecoveryAfterWake(t *testing.T) {
	for _, tc := range []struct {
		raw, message string
		level        int
	}{
		{"[ВОРКЕР #2] TURN: разрешение и канал продлены после сна", "Воркер №2 · TURN: разрешение и канал продлены после сна", 1},
		{"[ВОРКЕР #2] Ошибка Reader: EOF", "Воркер №2 · DTLS: канал закрыт ретранслятором (EOF) · переподключение", 0},
		{"[ДИСП] Воркер #2 отключён (осталось: 57)", "Воркер №2 отключён · активных каналов: 57", 0},
		{"[СТАТИСТИКА] Активных: 59 | Трафик: 23.85 МБ", "[СТАТИСТИКА] Активных: 59 | Трафик: 23.85 МБ", 0},
		{"[ВОРКЕР #2] [READY] Туннель готов к работе ✓", "[READY] Канал готов ✓", 1},
		{"[ДИСП] Воркер #2 зарегистрирован (всего: 63)", "Воркер №2 активен · активных каналов: 63", 0},
	} {
		message, level := relayJournalEvent(tc.raw)
		if message != tc.message || level != tc.level {
			t.Errorf("wake recovery: got (%q, %d), want (%q, %d)", message, level, tc.message, tc.level)
		}
	}
}

func TestRelayJournalRetainsZeroWorkersAndRealFailures(t *testing.T) {
	for _, tc := range []struct {
		raw, message string
		level        int
	}{
		// Zero can also occur during an intentional stop. Keep the count visible
		// without pretending the stateless journal knows why the VPN stopped.
		{"[ДИСП] Воркер #1 отключён (осталось: 0)", "Воркер №1 отключён · активных каналов: 0", 0},
		{"[СТАТИСТИКА] Активных: 0 | Трафик: 0.00 МБ", "[СТАТИСТИКА] Активных: 0 | Трафик: 0.00 МБ", 0},
		{"[ВОРКЕР #1] TURN: сервер не подтвердил продление канала после сна", "Воркер №1 · TURN: сервер не подтвердил продление канала после сна", 2},
		{"[ВОРКЕР #1] TURN: продление allocation не подтверждено, канал закрывается · код 437", "Воркер №1 · TURN: ошибка продления канала · код 437", 2},
		{"[ВОРКЕР #1] Ошибка Writer: i/o timeout", "Воркер №1 · DTLS: таймаут записи", 2},
		{"[FATAL] panic worker", "Внутренняя ошибка сетевого модуля", 2},
	} {
		message, level := relayJournalEvent(tc.raw)
		if message != tc.message || level != tc.level {
			t.Errorf("failure evidence lost: got (%q, %d), want (%q, %d)", message, level, tc.message, tc.level)
		}
	}
}

func TestRelayJournalOnlyPublishesStructuredEvents(t *testing.T) {
	for _, tc := range []struct {
		raw, message string
		level        int
	}{
		{"[ГРУППА #1] Запрос кредов (хеш: confidential...)", "", 0},
		{"[STREAM 100] VK token=confidential", "", 0},
		{"[ГРУППА #1] Креды OK, TURN: [turn:192.0.2.1], 3 воркеров", "[VK] Параметры TURN получены", 1},
		{"[СЕССИЯ #2] Relay: 192.0.2.1:5432", "[TURN] Канал выделен", 1},
		{"[ВОРКЕР #2] [DTLS] Соединение установлено ✓", "[DTLS] Соединение установлено ✓", 1},
		{"[ВОРКЕР #2] Конфиг получен", "[ВОРКЕР #2] Конфиг получен", 1},
		{"[ВОРКЕР #63] [READY] Туннель готов к работе ✓", "[READY] Канал готов ✓", 1},
		{"[ВОРКЕР #2] Ошибка конфига: private-key=confidential", "Воркер №2 · GETCONF: настройки не получены", 2},
		{"[ВОРКЕР #2] [TURN] Квота relay, ждём без refresh кредов (попытка 1): confidential", "Воркер №2 · TURN: квота каналов, ожидаем повтор", 2},
		{"[ДИСП] Воркер #2 зарегистрирован (всего: 3)", "Воркер №2 активен · активных каналов: 3", 0},
		{"[ДИСП] Воркер #2 отключён (осталось: 1)", "Воркер №2 отключён · активных каналов: 1", 0},
		{"[СТАТИСТИКА] Активных: 3 | Трафик: 0.29 МБ", "[СТАТИСТИКА] Активных: 3 | Трафик: 0.29 МБ", 0},
		{"[ВОРКЕР #2] Keepalive: запись не прошла, канал закрывается", "Воркер №2 · DTLS: ошибка keepalive, канал закрывается", 2},
		{"[ВОРКЕР #2] Access-check: запись не прошла, канал закрывается", "Воркер №2 · DTLS: ошибка проверки доступа, канал закрывается", 2},
		{"[ВОРКЕР #2] TURN: продление allocation не подтверждено, канал закрывается", "Воркер №2 · TURN: ошибка продления канала", 2},
		{"[ВОРКЕР #2] TURN: продление permission не подтверждено, канал закрывается", "Воркер №2 · TURN: ошибка продления разрешения", 2},
		{"[ВОРКЕР #2] TURN: продление allocation не подтверждено, канал закрывается · код 437", "Воркер №2 · TURN: ошибка продления канала · код 437", 2},
		{"[ВОРКЕР #2] TURN: продление permission не подтверждено, канал закрывается · таймаут", "Воркер №2 · TURN: ошибка продления разрешения · таймаут", 2},
		{"[ВОРКЕР #2] TURN: NAT изменился, старый канал недействителен", "Воркер №2 · сеть: NAT изменился, канал обновляется", 0},
		{"[ВОРКЕР #2] TURN: физическая сеть изменилась, нужен новый сокет", "Воркер №2 · сеть: обновляем UDP-сокет после смены интерфейса", 0},
		{"[ВОРКЕР #2] TURN: канал не отвечает на повторную проверку после потери сети", "Воркер №2 · TURN: нет ответа на две проверки · обновляем недоступный канал", 0},
		{"[ВОРКЕР #2] TURN: сервер не подтвердил продление канала после сна", "Воркер №2 · TURN: сервер не подтвердил продление канала после сна", 2},
		{"[ВОРКЕР #2] TURN: разрешение и канал продлены после сна", "Воркер №2 · TURN: разрешение и канал продлены после сна", 1},
		{"[ВОРКЕР #2] DTLS: срок простоя канала истёк, новое рукопожатие", "Воркер №2 · DTLS: срок простоя канала истёк, новое рукопожатие", 0},
		{"[ВОРКЕР #2] Ошибка Reader: unexpected EOF", "Воркер №2 · DTLS: ретранслятор закрыл соединение (EOF)", 2},
		{"[ВОРКЕР #2] Ошибка Reader: read udp 192.0.2.1:1234: network is unreachable", "Воркер №2 · DTLS: сеть недоступна при чтении", 2},
		{"[ВОРКЕР #2] Ошибка Writer: write udp 192.0.2.1:1234: i/o timeout", "Воркер №2 · DTLS: таймаут записи", 2},
		{"[ВОРКЕР #2] Ошибка Reader: confidential-key=do-not-export", "Воркер №2 · DTLS: ошибка чтения канала", 2},
		{"[ВОРКЕР #2] Ошибка TURN Reader: read udp 192.0.2.1:1234: i/o timeout", "Воркер №2 · TURN: таймаут чтения", 2},
		{"[ВОРКЕР #2] Ошибка TURN Writer: write udp 192.0.2.1:1234: network is unreachable", "Воркер №2 · TURN: сеть недоступна при записи", 2},
	} {
		message, level := relayJournalEvent("2026/11/13 16:45:21 " + tc.raw + "\n")
		if message != tc.message || level != tc.level {
			t.Errorf("got (%q, %d), want (%q, %d)", message, level, tc.message, tc.level)
		}
	}
}
