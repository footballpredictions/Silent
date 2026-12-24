package main

import (
	"reflect"
	"strings"
	"testing"
)

func TestTransportLogCountsAndSanitizesWorkerProgress(t *testing.T) {
	var lines []string
	d := newTransportLog(63, func(line string) { lines = append(lines, line) })
	chunks := []string{
		"[ДИСП] Запись в WireGuard: 8 горутин\n",
		"[ДИСП] Приёмный буфер: 2048 КиБ\n",
		"[ДИСП] Пакетная запись: до 16 датаграмм\n",
		"[ДИСП] Пакетная запись: до 16 датаграмм TOKEN_SECRET\n",
		"[ДИСП] Пакетная запись недоступна\n",
		"[ДИСП] Переполнение очереди: 14\n",
		"[ДИСП] Переполнение очереди: 5 KEY_SECRET\n",
		"Замер VPN — 32 Мбит/с\n",
		"2026/12/20 12:00:00 [ДИСП] Воркер #3 зарегистрирован (всего: 1)\n",
		"[ВОРКЕР #4] [DTLS] Реле не ответило, пробуем запасной адрес\n",
		"[ВОРКЕР #5] [TURN] Квота, следующий сервер\n",
		"[ВОРКЕР #6] [TURN] Allocate вернул неполный ответ, TOKEN_SECRET\n",
		"[ВОРКЕР #7] Ошибка конфига: KEY_SECRET\n",
		"[СТАТИСТИКА] Активн", "ых: 2 | Трафик: 0.17 МБ\n",
		"[СТАТИСТИКА] Активных: 2 | Трафик: 0.19 МБ\n",
		strings.Repeat("secret", 700), "[СТАТИСТИКА] Активных: 1 | Трафик: 0.19 МБ\n",
		"[ДИСП] Воркер #3 отключён (осталось: 0)\n",
		"[СТАТИСТИКА] Активных: 0 | Трафик: 0.19 МБ\n",
		"[СТАТИСТИКА] Активных: 300 | Трафик: 0.19 МБ\n",
	}
	for _, chunk := range chunks {
		if n, err := d.Write([]byte(chunk)); n != len(chunk) || err != nil {
			t.Fatalf("Write: %d %v", n, err)
		}
	}
	d.flushRetries()
	want := []string{
		"Запись в WireGuard: 8 горутин",
		"Буфер сокета 9000 — 2048 КиБ",
		"Пакетная запись: до 16 датаграмм",
		"Пакетная запись недоступна. Передача по одной датаграмме",
		"Очередь VPN — отброшено пакетов 14",
		"Потоки — готово 1/63, соединений 2",
		"Повторы транспорта — DTLS 1, квота TURN 1, TURN Allocate 1, GETCONF 1",
		"Потоки — готово 0/63, соединений 0",
	}
	if !reflect.DeepEqual(lines, want) {
		t.Fatalf("got %q, want %q", lines, want)
	}
}
