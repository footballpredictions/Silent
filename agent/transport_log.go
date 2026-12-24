package main

import (
	"bytes"
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var (
	wdttReady  = regexp.MustCompile(`^\[ДИСП\] Воркер #[0-9]+ (?:зарегистрирован \(всего:|отключён \(осталось:) ([0-9]+)\)$`)
	wdttActive = regexp.MustCompile(`^\[СТАТИСТИКА\] Активных: ([0-9]+) \| Трафик: `)
	wdttWorker = regexp.MustCompile(`^\[ВОРКЕР #[0-9]+\] `)
	wdttBuffer = regexp.MustCompile(`^\[ДИСП\] Приёмный буфер: ([0-9]+) КиБ$`)
	wdttDrops  = regexp.MustCompile(`^\[ДИСП\] Переполнение очереди: ([0-9]+)$`)
	wdttBatch  = regexp.MustCompile(`^\[ДИСП\] (Пакетная запись: до [0-9]+ датаграмм)$`)
)

// transportLog consumes the process stream without retaining raw output or secrets.
type transportLog struct {
	log                           func(string)
	target                        int
	line                          []byte
	oversize                      bool
	ready, lastReady, lastActive  int
	dtls, quota, allocate, config int
}

func newTransportLog(target int, log func(string)) *transportLog {
	return &transportLog{target: target, log: log, ready: -1, lastReady: -2, lastActive: -1}
}

func (d *transportLog) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		part, rest, complete := bytes.Cut(p, []byte{'\n'})
		if !d.oversize && len(d.line)+len(part) <= 4096 {
			d.line = append(d.line, part...)
		} else {
			d.oversize = true
		}
		if complete {
			if !d.oversize {
				d.observe(string(d.line))
			}
			d.line = d.line[:0]
			d.oversize = false
		}
		p = rest
	}
	return n, nil
}

func (d *transportLog) observe(raw string) {
	msg := strings.TrimLeft(raw, "0123456789/:. ")
	if match := wdttBuffer.FindStringSubmatch(msg); match != nil {
		d.log("Буфер сокета 9000 — " + match[1] + " КиБ")
		return
	}
	if match := wdttDrops.FindStringSubmatch(msg); match != nil {
		d.log("Очередь VPN — отброшено пакетов " + match[1])
		return
	}
	if match := wdttBatch.FindStringSubmatch(msg); match != nil {
		d.log(match[1])
		return
	}
	const desktopWriters = "Запись в WireGuard: 8 горутин"
	if msg == "[ДИСП] "+desktopWriters {
		d.log(desktopWriters)
		return
	}
	if msg == "[ДИСП] Пакетная запись недоступна" {
		d.log("Пакетная запись недоступна. Передача по одной датаграмме")
		return
	}
	if match := wdttReady.FindStringSubmatch(msg); match != nil {
		if n, err := strconv.Atoi(match[1]); err == nil && n <= d.target {
			d.ready = n
		}
		return
	}
	if match := wdttActive.FindStringSubmatch(msg); match != nil {
		active, err := strconv.Atoi(match[1])
		if err != nil || active > d.target {
			return
		}
		if d.ready != d.lastReady || active != d.lastActive {
			if d.ready >= 0 {
				d.log(fmt.Sprintf("Потоки — готово %d/%d, соединений %d", d.ready, d.target, active))
			} else {
				d.log(fmt.Sprintf("Потоки — соединений %d/%d", active, d.target))
			}
			d.lastReady, d.lastActive = d.ready, active
		}
		d.flushRetries()
		return
	}
	if tag := wdttWorker.FindStringIndex(msg); tag != nil {
		event := msg[tag[1]:]
		switch {
		case strings.HasPrefix(event, "[DTLS] Реле не ответило"), strings.HasPrefix(event, "DTLS handshake — повтор"):
			d.dtls++
		case strings.HasPrefix(event, "[TURN] Квота"), strings.HasPrefix(event, "[TURN] Все серверы на паузе"):
			d.quota++
		case strings.HasPrefix(event, "[TURN] Allocate вернул неполный ответ"), strings.HasPrefix(event, "[TURN] Ошибка allocation/кредов"):
			d.allocate++
		case strings.HasPrefix(event, "Ошибка конфига:"), strings.HasPrefix(event, "Сервер ещё не выдал WireGuard-конфиг"):
			d.config++
		}
	}
}

func (d *transportLog) flushRetries() {
	if d.dtls+d.quota+d.allocate+d.config != 0 {
		d.log(fmt.Sprintf("Повторы транспорта — DTLS %d, квота TURN %d, TURN Allocate %d, GETCONF %d",
			d.dtls, d.quota, d.allocate, d.config))
		d.dtls, d.quota, d.allocate, d.config = 0, 0, 0, 0
	}
}
