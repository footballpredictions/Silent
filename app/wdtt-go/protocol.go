package main

import (
	"context"
	"fmt"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

func deniedError(reason string) error {
	switch strings.TrimSpace(reason) {
	case "wrong_password":
		return fmt.Errorf("FATAL_AUTH: неверный пароль подключения")
	case "expired", "no_subscription":
		return fmt.Errorf("FATAL_AUTH: срок действия пароля истёк")
	case "device_mismatch":
		return fmt.Errorf("FATAL_AUTH: пароль привязан к другому устройству")
	default:
		return fmt.Errorf("FATAL_AUTH: доступ запрещён (%s)", reason)
	}
}

func parseConfigReply(resp string) (string, error) {
	if resp == "NOCONF" {
		return "", nil
	}
	if strings.HasPrefix(resp, "DENIED:") {
		return "", deniedError(strings.TrimPrefix(resp, "DENIED:"))
	}
	if strings.Contains(resp, "Silent-Access: 0") || strings.Contains(resp, "Silent-Vpn-Allowed: 0") {
		return "", deniedError("no_subscription")
	}
	return resp, nil
}

// ClassifyControlPayload: keepalive / GETCONF reply vs opaque WG packet.
// kind: keepalive | noconn | denied | config | data
func ClassifyControlPayload(b []byte) (kind string, err error) {
	if len(b) == 1 && b[0] == keepaliveByte {
		return "keepalive", nil
	}
	if len(b) == 0 {
		return "data", nil
	}
	switch b[0] {
	case 'D', 'N', '[', '#':
	default:
		return "data", nil
	}
	resp := string(b)
	if resp == "NOCONF" {
		return "noconn", nil
	}
	if strings.HasPrefix(resp, "DENIED:") {
		return "denied", deniedError(strings.TrimPrefix(resp, "DENIED:"))
	}
	if strings.Contains(resp, "Silent-Access: 0") || strings.Contains(resp, "Silent-Vpn-Allowed: 0") {
		return "denied", deniedError("no_subscription")
	}
	trim := strings.TrimSpace(resp)
	if strings.HasPrefix(trim, "[Interface]") {
		return "config", nil
	}
	return "data", nil
}

func getconfPayload(localPort, deviceID, password string) []byte {
	return []byte(fmt.Sprintf("GETCONF:%s|%s|%s", localPort, deviceID, password))
}

// Сервер отдаёт конфиг только на первый пакет новой DTLS-сессии.
// Повторный GETCONF в уже работающей сессии проверяет только доступ.
type configRequest struct {
	out       chan<- string
	bootstrap bool
	mu        sync.Mutex  // очередь готовых DTLS-сессий временного VPN
	done      atomic.Bool // ответ (включая запоздалый) или окончательный отказ
}

func (r *configRequest) fetch(ctx context.Context, conn net.Conn, localPort, deviceID, password string, id int) (requested, delivered bool, err error) {
	timeout := 15 * time.Second
	if r.bootstrap {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.done.Load() || ctx.Err() != nil {
			return false, false, nil
		}
		// 9 воркеров, общий бюджет входа на телефоне 30 секунд.
		timeout = 3 * time.Second
	}
	conf, err := requestConfig(conn, localPort, deviceID, password, timeout)
	if err != nil {
		if strings.Contains(err.Error(), "FATAL_AUTH") {
			r.done.Store(true)
			return true, false, err
		}
		log.Printf("[ВОРКЕР #%d] Ошибка конфига: %v", id, err)
		return true, false, nil
	}
	if !r.deliver(conf, id) {
		log.Printf("[ВОРКЕР #%d] Сервер ещё не выдал WireGuard-конфиг", id)
		return true, false, nil
	}
	return true, true, nil
}

func (r *configRequest) deliver(conf string, id int) bool {
	if conf == "" {
		return false
	}
	if r.bootstrap {
		if !strings.HasPrefix(strings.TrimSpace(conf), "[Interface]") || !strings.Contains(conf, "[Peer]") {
			return false
		}
		if !r.done.CompareAndSwap(false, true) {
			return false
		}
	}
	select {
	case r.out <- conf:
		log.Printf("[ВОРКЕР #%d] Конфиг получен", id)
	default:
		log.Printf("[ВОРКЕР #%d] Конфиг уже был доставлен другим воркером", id)
	}
	return true
}

func requestConfig(conn net.Conn, localPort, deviceID, password string, timeout time.Duration) (string, error) {
	if _, err := conn.Write(getconfPayload(localPort, deviceID, password)); err != nil {
		return "", fmt.Errorf("отправка GETCONF: %w", err)
	}

	b := make([]byte, 4096)
	if err := conn.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		return "", fmt.Errorf("установка дедлайна: %w", err)
	}
	n, err := conn.Read(b)
	_ = conn.SetReadDeadline(time.Time{})
	if err != nil {
		return "", fmt.Errorf("чтение ответа конфига: %w", err)
	}

	return parseConfigReply(string(b[:n]))
}

// maskConfigSecret скрывает приватный ключ WireGuard в строке конфига,
// которая попадает в stdout. Остальные поля проходят как есть.
func maskConfigSecret(line string) string {
	trimmed := strings.TrimSpace(line)
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, "privatekey") {
		return line
	}
	if idx := strings.IndexAny(trimmed, "=:"); idx != -1 {
		return strings.TrimSpace(trimmed[:idx+1]) + " <скрыт>"
	}
	return "PrivateKey = <скрыт>"
}
