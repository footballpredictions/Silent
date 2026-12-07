package main

import (
	"context"
	"fmt"
	"net"
	"strconv"
	"strings"

	"github.com/pion/stun/v3"
)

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

func turnUDPEndpoints(urls []string, hostOverride, portOverride string) ([]udpEndpoint, error) {
	var options []udpEndpoint
	seen := make(map[udpEndpoint]struct{}, len(urls))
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
				return nil, fmt.Errorf("invalid TURN port override")
			}
			endpoint.Port = portOverride
		}
		if _, exists := seen[endpoint]; !exists {
			seen[endpoint] = struct{}{}
			options = append(options, endpoint)
		}
	}
	if len(options) == 0 {
		return nil, fmt.Errorf("провайдер не выдал UDP-адрес TURN")
	}
	return options, nil
}

func orderedTurnUDPEndpoints(urls []string, sessionID int, hostOverride, portOverride string) ([]udpEndpoint, error) {
	options, err := turnUDPEndpoints(urls, hostOverride, portOverride)
	if err != nil {
		return nil, err
	}
	start := max(sessionID, 0) % len(options)
	if start == 0 {
		return options, nil
	}
	ordered := append(make([]udpEndpoint, 0, len(options)), options[start:]...)
	return append(ordered, options[:start]...), nil
}

func dialUDPTURN(ctx context.Context, endpoint udpEndpoint) (net.PacketConn, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	remote, err := resolveUDPAddrNoRoute("udp", net.JoinHostPort(endpoint.Host, endpoint.Port))
	if err != nil {
		return nil, fmt.Errorf("TURN UDP resolve: %w", err)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	conn, err := dialUDPForTURN(ctx, remote)
	if err != nil {
		return nil, fmt.Errorf("TURN UDP connect: %w", err)
	}
	_ = conn.SetReadBuffer(socketBufSize)
	_ = conn.SetWriteBuffer(socketBufSize)
	return &connectedUDPConn{conn}, nil
}
