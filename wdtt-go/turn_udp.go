package main

import (
	"context"
	"fmt"
	"net"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pion/stun/v3"
)

var turnQuotaUntil sync.Map

func quotaKey(user string, endpoint udpEndpoint) string {
	return user + "@" + net.JoinHostPort(endpoint.Host, endpoint.Port)
}

func markTURNQuota(user string, endpoint udpEndpoint) {
	if endpoint.Host == "" {
		return
	}
	turnQuotaUntil.Store(quotaKey(user, endpoint), time.Now().Add(60*time.Second))
}

func turnQuotaBlocked(user string, endpoint udpEndpoint) bool {
	value, ok := turnQuotaUntil.Load(quotaKey(user, endpoint))
	if !ok {
		return false
	}
	until, ok := value.(time.Time)
	return ok && time.Now().Before(until)
}

// grantFullyPaused — каждый адрес этого логина уже на паузе.
// Такой набор нельзя считать «следующим слотом»: воркеры только переписывают
// одну и ту же квоту, а трафик не идёт, хотя счётчик уже полный.
func grantFullyPaused(user string, urls []string) bool {
	if user == "" || len(urls) == 0 {
		return false
	}
	seen := 0
	for _, raw := range urls {
		endpoint, err := parseUDPEndpoint(raw)
		if err != nil {
			continue
		}
		seen++
		if !turnQuotaBlocked(user, endpoint) {
			return false
		}
	}
	return seen > 0
}

func earliestTURNQuotaWait() time.Duration {
	now := time.Now()
	var soonest time.Duration
	turnQuotaUntil.Range(func(_, value any) bool {
		until, ok := value.(time.Time)
		if !ok || !until.After(now) {
			return true
		}
		wait := until.Sub(now)
		if soonest == 0 || wait < soonest {
			soonest = wait
		}
		return true
	})
	return soonest
}

// Отказ одного адреса — сразу другой. Если пауза на всех, не крутить попытки каждые 200 мс.
func quotaRetryWait(err error) time.Duration {
	if err != nil && strings.Contains(err.Error(), "на паузе") {
		wait := earliestTURNQuotaWait()
		if wait < time.Second {
			wait = time.Second
		}
		if wait > 60*time.Second {
			return 60 * time.Second
		}
		return wait
	}
	return 200 * time.Millisecond
}

type udpEndpoint struct{ Host, Port string }

// Preserve the tested UDP URI selection; stream transports are deliberately absent.
func parseUDPEndpoint(raw string) (udpEndpoint, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.ContainsAny(raw, "@# \t\r\n") {
		return udpEndpoint{}, fmt.Errorf("invalid TURN endpoint")
	}
	if !strings.HasPrefix(raw, "turn:") && !strings.HasPrefix(raw, "turns:") {
		raw = "turn:" + raw
	}
	uri, err := stun.ParseURI(raw)
	if err != nil || uri.Scheme != stun.SchemeTypeTURN || uri.Proto != stun.ProtoTypeUDP {
		return udpEndpoint{}, fmt.Errorf("UDP TURN endpoint required")
	}
	if uri.Host == "" || uri.Port < 1 || uri.Port > 65535 {
		return udpEndpoint{}, fmt.Errorf("invalid TURN address")
	}
	return udpEndpoint{Host: uri.Host, Port: strconv.Itoa(uri.Port)}, nil
}

func validatedTURNURL(raw string) (string, error) {
	if _, err := parseUDPEndpoint(raw); err != nil {
		return "", err
	}
	return strings.TrimSpace(raw), nil
}

func selectUDPEndpoint(urls []string, sessionID int, hostOverride, portOverride, user string) (udpEndpoint, bool, error) {
	var options []udpEndpoint
	paused := 0
	for _, raw := range urls {
		endpoint, err := parseUDPEndpoint(raw)
		if err != nil {
			continue
		}
		if hostOverride != "" {
			endpoint.Host = hostOverride
		}
		if portOverride != "" {
			port, err := strconv.Atoi(portOverride)
			if err != nil || port < 1 || port > 65535 {
				return udpEndpoint{}, false, fmt.Errorf("invalid TURN port override")
			}
			endpoint.Port = portOverride
		}
		if turnQuotaBlocked(user, endpoint) {
			paused++
			continue
		}
		if !slices.Contains(options, endpoint) {
			options = append(options, endpoint)
		}
	}
	if len(options) == 0 {
		if paused > 0 {
			return udpEndpoint{}, false, fmt.Errorf("TURN квота: все адреса на паузе")
		}
		return udpEndpoint{}, false, fmt.Errorf("провайдер не выдал UDP-адрес TURN")
	}
	if sessionID < 0 {
		sessionID = 0
	}
	return options[sessionID%len(options)], len(options) > 1, nil
}

func dialUDPTURN(ctx context.Context, urls []string, sessionID int, params *TurnParams, user string) (net.PacketConn, udpEndpoint, bool, error) {
	if err := ctx.Err(); err != nil {
		return nil, udpEndpoint{}, false, err
	}
	endpoint, hasAlternate, err := selectUDPEndpoint(urls, sessionID, params.Host, params.Port, user)
	if err != nil {
		return nil, endpoint, false, err
	}
	remote, err := resolveTurnUDPAddr(ctx, endpoint.Host, endpoint.Port)
	if err != nil {
		return nil, endpoint, false, fmt.Errorf("TURN UDP resolve: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return nil, endpoint, false, err
	}
	conn, err := dialTurnUDP(remote)
	if err != nil {
		return nil, endpoint, false, fmt.Errorf("TURN UDP connect: %w", err)
	}
	_ = conn.SetReadBuffer(socketBufSize)
	_ = conn.SetWriteBuffer(socketBufSize)
	return &connectedUDPConn{conn}, endpoint, hasAlternate, nil
}

// TURN DNS must use the existing LAN-bound resolver, never the active VPN DNS.
func resolveTurnUDPAddr(ctx context.Context, host, port string) (*net.UDPAddr, error) {
	if ip := net.ParseIP(host); ip != nil {
		number, err := strconv.Atoi(port)
		return &net.UDPAddr{IP: ip, Port: number}, err
	}
	lookup, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	addresses, err := vkDirectResolver().LookupIPAddr(lookup, host)
	if err != nil {
		return nil, err
	}
	for _, address := range addresses {
		if address.IP.To4() != nil {
			number, err := strconv.Atoi(port)
			return &net.UDPAddr{IP: address.IP, Port: number}, err
		}
	}
	return nil, fmt.Errorf("TURN UDP has no physical IPv4 address")
}
