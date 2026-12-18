package main

import (
	"context"
	"crypto/tls"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/dtls/v3"
	"github.com/pion/dtls/v3/pkg/crypto/selfsign"
	"github.com/pion/stun/v3"
)

// Allocate and Refresh work, but the relay never returns the DTLS handshake.
type silentRelay struct{ net.PacketConn }

func (c silentRelay) WriteTo(p []byte, addr net.Addr) (int, error) {
	msg := &stun.Message{Raw: p}
	if !stun.IsMessage(p) || msg.Decode() != nil || msg.Type.Class == stun.ClassIndication {
		return len(p), nil
	}
	return c.PacketConn.WriteTo(p, addr)
}

const fixtureConfig = "[Interface]\nAddress = 10.66.1.2/32\n[Peer]\nEndpoint = 127.0.0.1:9000\n"

func TestBootstrapConfigWithSilentFirstRelay(t *testing.T) {
	_, good := newLocalTURNServer(t, nil)
	socket, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, silent := startLocalTURNServer(t, "127.0.0.1", silentRelay{socket}, nil)
	// Odd worker IDs use the second endpoint. Worker 1 never finishes DTLS.
	urls := []string{"turn:" + good, "turn:" + silent}
	configs, stats, requests := startBootstrapGroup(t, urls, func(int32) string { return fixtureConfig })
	select {
	case config := <-configs:
		if config != fixtureConfig {
			t.Fatal("unexpected bootstrap configuration")
		}
	case <-time.After(6 * time.Second):
		t.Fatalf("no bootstrap config: allocated=%d active=%d GETCONF=%d",
			stats.allocatedRelays.Load(), stats.activeConnections.Load(), requests.Load())
	}
}

func TestBootstrapConfigRetriesOnFreshDTLS(t *testing.T) {
	for _, test := range []struct{ name, first string }{
		{"lost", ""},
		{"unavailable", "NOCONF"},
		{"unexpected", "unrelated"},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, good := newLocalTURNServer(t, nil)
			configs, stats, requests := startBootstrapGroup(t, []string{"turn:" + good}, func(n int32) string {
				if n == 1 {
					return test.first
				}
				return fixtureConfig
			})
			select {
			case config := <-configs:
				if config != fixtureConfig {
					t.Fatal("delivered a non-config packet")
				}
			case <-time.After(6 * time.Second):
				t.Fatalf("no retry: active=%d GETCONF=%d", stats.activeConnections.Load(), requests.Load())
			}
			waitForWorkers(t, stats, 3)
			if requests.Load() != 2 || len(configs) != 0 {
				t.Fatalf("expected exactly two requests and one config, GETCONF=%d", requests.Load())
			}
		})
	}
}

func TestBootstrapConfigDenied(t *testing.T) {
	_, good := newLocalTURNServer(t, nil)
	configs, stats, requests := startBootstrapGroup(t, []string{"turn:" + good}, func(n int32) string {
		if n == 1 {
			return "DENIED:wrong_password"
		}
		return fixtureConfig
	})
	waitForWorkers(t, stats, 2)
	if requests.Load() != 1 || len(configs) != 0 {
		t.Fatalf("retried after DENIED: GETCONF=%d", requests.Load())
	}
}

func TestBootstrapConfigLateReply(t *testing.T) {
	_, good := newLocalTURNServer(t, nil)
	retrying := make(chan struct{})
	configs, _, requests := startBootstrapGroup(t, []string{"turn:" + good}, func(n int32) string {
		switch n {
		case 1:
			// Don't answer until the client hands off to a fresh session.
			select {
			case <-retrying:
				return fixtureConfig
			case <-t.Context().Done():
			}
		case 2:
			close(retrying)
		}
		return ""
	})
	select {
	case config := <-configs:
		if config != fixtureConfig || requests.Load() != 2 {
			t.Fatal("late configuration was not accepted on handoff")
		}
	case <-time.After(7 * time.Second):
		t.Fatalf("late response lost, GETCONF=%d", requests.Load())
	}
}

func waitForWorkers(t *testing.T, stats *Stats, want int32) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for stats.activeConnections.Load() < want {
		if time.Now().After(deadline) {
			t.Fatalf("only %d workers became ready", stats.activeConnections.Load())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func startBootstrapGroup(t *testing.T, urls []string, reply func(int32) string) (<-chan string, *Stats, *atomic.Int32) {
	t.Helper()
	cert, err := selfsign.GenerateSelfSigned()
	if err != nil {
		t.Fatal(err)
	}
	peer, err := dtls.Listen("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)}, &dtls.Config{
		Certificates:         []tls.Certificate{cert},
		ExtendedMasterSecret: dtls.RequireExtendedMasterSecret,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	var requests atomic.Int32
	var sessions sync.WaitGroup
	sessions.Go(func() {
		for {
			conn, err := peer.Accept()
			if err != nil {
				return
			}
			sessions.Go(func() {
				defer conn.Close()
				if conn.(*dtls.Conn).HandshakeContext(ctx) != nil {
					return
				}
				context.AfterFunc(ctx, func() { conn.Close() })
				buf := make([]byte, 1024)
				n, err := conn.Read(buf)
				if err != nil || string(buf[:n]) != "GETCONF:9000|boot:fixture|fixture-pass" {
					return
				}
				if response := reply(requests.Add(1)); response != "" {
					_, _ = conn.Write([]byte(response))
				}
				<-ctx.Done()
			})
		}
	})
	tp := &TurnParams{Hashes: []string{"fixture"}}
	previousGrants := accountGrants
	accountGrants = newAccountGrantBrokers(tp.Hashes, func(context.Context, string, int) (string, string, []string, error) {
		return "fixture", "fixture-pass", urls, nil
	})
	stats := NewStats()
	dispatcher := &Dispatcher{}
	dispatcher.workers.Store(&[]*WorkerSlot{})
	configs := make(chan string, 1)
	var paused int32
	sessions.Go(func() {
		WorkerGroup(ctx, 1, 0, tp, peer.Addr().(*net.UDPAddr), dispatcher, "9000", true,
			configs, []int{1, 2, 3, 4, 5, 6, 7, 8, 9}, &paused, "boot:fixture", "fixture-pass", stats, nil, nil)
	})
	t.Cleanup(func() {
		cancel()
		_ = peer.Close()
		sessions.Wait()
		accountGrants = previousGrants
	})
	return configs, stats, &requests
}
