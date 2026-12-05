package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/stun/v3"
	"github.com/pion/turn/v5"
)

func TestUDPSelectionRetainsTestedEndpointOrder(t *testing.T) {
	urls := []string{"turn:first.example:3478?transport=udp", "turn:first.example:443?transport=tcp", "turns:secure.example:5349?transport=tcp", "second.example:4567"}
	for i := 0; i < 9; i++ {
		got, err := orderedTurnUDPEndpoints(urls, i, "", "")
		want := []udpEndpoint{{"first.example", "3478"}, {"second.example", "4567"}}[i%2]
		if err != nil || len(got) != 2 || got[0] != want {
			t.Fatalf("session %d: %+v %v, want %+v", i, got, err, want)
		}
	}
	response := map[string]interface{}{"turn_server": map[string]interface{}{"urls": []interface{}{urls[0], urls[1], urls[2], urls[3]}}}
	parsed := parseVKCallsTURNAddresses(response)
	if len(parsed) != 2 || parsed[0] != urls[0] || parsed[1] != urls[3] {
		t.Fatalf("UDP credentials changed: %v", parsed)
	}
	got, err := orderedTurnUDPEndpoints(urls, 1, "127.0.0.1", "1234")
	if err != nil || len(got) != 1 || got[0] != (udpEndpoint{"127.0.0.1", "1234"}) {
		t.Fatalf("override: %+v %v", got, err)
	}
}

func TestUDPRejectsStreamEndpointsAndInvalidAddresses(t *testing.T) {
	for _, raw := range []string{"turn:relay.example?transport=tcp", "turns:relay.example", "https://relay.example", "turn:user:password@relay.example:3478", "turn:relay.example:0", "turn:relay.example:3478\ninvalid"} {
		if _, err := parseUDPEndpoint(raw); err == nil {
			t.Fatalf("non-UDP/invalid endpoint accepted: %q", raw)
		}
	}
	for _, raw := range []string{"turn:relay.example", "relay.example:3478", "turn:[::1]:3478?transport=udp"} {
		if _, err := parseUDPEndpoint(raw); err != nil {
			t.Fatalf("valid UDP endpoint rejected: %q: %v", raw, err)
		}
	}
	if _, err := orderedTurnUDPEndpoints([]string{"turns:relay.example"}, 0, "", ""); err == nil {
		t.Fatal("must not dial stream-only provider address over UDP")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := dialUDPTURN(ctx, udpEndpoint{"127.0.0.1", "1"}); err == nil {
		t.Fatal("canceled dial succeeded")
	}
}

// Real allocation and bidirectional datagrams through the same Android adapter.
func TestUDPActualRelayWithMobileNet(t *testing.T) {
	_, addr := newLocalTURNServer(t, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	endpoint, err := parseUDPEndpoint(addr)
	if err != nil {
		t.Fatal(err)
	}
	transport, err := dialUDPTURN(ctx, endpoint)
	if err != nil {
		t.Fatal(err)
	}
	defer transport.Close()
	client, err := turn.NewClient(&turn.ClientConfig{Conn: transport, STUNServerAddr: addr, TURNServerAddr: addr, Username: "fixture", Password: "fixture-pass", RTO: 40 * time.Millisecond, Net: mobileNet{}})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if err = client.Listen(); err != nil {
		t.Fatal(err)
	}
	relay, err := client.Allocate()
	if err != nil {
		t.Fatal(err)
	}
	defer relay.Close()
	peer, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	for _, size := range []int{64, 1400, 512, 127} {
		payload := bytes.Repeat([]byte{byte(size % 251)}, size)
		_ = peer.SetDeadline(time.Now().Add(2 * time.Second))
		_ = relay.SetDeadline(time.Now().Add(2 * time.Second))
		if _, err = relay.WriteTo(payload, peer.LocalAddr()); err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 2048)
		n, source, err := peer.ReadFrom(buf)
		if err != nil || !bytes.Equal(buf[:n], payload) {
			t.Fatalf("upstream datagram: %v", err)
		}
		if _, err = peer.WriteTo(buf[:n], source); err != nil {
			t.Fatal(err)
		}
		n, _, err = relay.ReadFrom(buf)
		if err != nil || !bytes.Equal(buf[:n], payload) {
			t.Fatalf("downstream datagram: %v", err)
		}
	}
}

func newLocalTURNServer(t *testing.T, quota turn.QuotaHandler) (*turn.Server, string) {
	return newLocalTURNServerOn(t, "127.0.0.1", quota)
}

func newLocalTURNServerOn(t *testing.T, host string, quota turn.QuotaHandler) (*turn.Server, string) {
	t.Helper()
	conn, err := net.ListenPacket("udp4", net.JoinHostPort(host, "0"))
	if err != nil {
		t.Fatal(err)
	}
	return startLocalTURNServer(t, host, conn, quota)
}

func startLocalTURNServer(t *testing.T, host string, conn net.PacketConn, quota turn.QuotaHandler) (*turn.Server, string) {
	t.Helper()
	t.Cleanup(func() { _ = conn.Close() })
	addr := conn.LocalAddr().String()
	server, err := turn.NewServer(turn.ServerConfig{Realm: "transport.test", AuthHandler: func(a *turn.RequestAttributes) (string, []byte, bool) {
		return a.Username, turn.GenerateAuthKey(a.Username, a.Realm, "fixture-pass"), true
	}, QuotaHandler: quota, PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: conn, RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP(host), Address: host}}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	return server, addr
}

type dropFirstRelease struct {
	net.PacketConn
	dropped atomic.Bool
}

func (c *dropFirstRelease) ReadFrom(buf []byte) (int, net.Addr, error) {
	for {
		n, addr, err := c.PacketConn.ReadFrom(buf)
		if err == nil && !c.dropped.Load() && stun.IsMessage(buf[:n]) {
			message := &stun.Message{Raw: buf[:n]}
			if message.Decode() == nil && message.Type == stun.NewType(stun.MethodRefresh, stun.ClassRequest) {
				lifetime, err := message.Get(stun.AttrLifetime)
				if err == nil && len(lifetime) == 4 && binary.BigEndian.Uint32(lifetime) == 0 {
					c.dropped.Store(true)
					continue
				}
			}
		}
		return n, addr, err
	}
}

func TestCancelSessionReleasesTURNAllocation(t *testing.T) {
	serverConn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	networkLoss := &dropFirstRelease{PacketConn: serverConn}
	server, addr := startLocalTURNServer(t, "127.0.0.1", networkLoss, nil)
	peer, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = RunSession(ctx, &TurnParams{}, peer.LocalAddr().(*net.UDPAddr),
			&Dispatcher{}, "", false, nil, 0,
			&Credentials{TurnURLs: []string{"turn:" + addr + "?transport=udp"}, User: "fixture", Pass: "fixture-pass"},
			"", "", &Stats{})
	}()

	// The peer sees DTLS only after a real TURN allocation has been created.
	_ = peer.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := peer.ReadFromUDP(make([]byte, 2048)); err != nil {
		t.Fatalf("waiting for the relayed handshake: %v", err)
	}
	if got := server.AllocationCount(); got != 1 {
		t.Fatalf("allocations before cancellation: %d, want 1", got)
	}
	cancel()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("session did not stop after cancellation")
	}
	if !networkLoss.dropped.Load() {
		t.Fatal("fixture did not drop the first release packet")
	}
	deadline := time.After(time.Second)
	for server.AllocationCount() != 0 {
		select {
		case <-deadline:
			t.Fatal("TURN still holds the allocation after the session stopped")
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func TestCancelSessionWhileAllocating(t *testing.T) {
	for _, lateSuccess := range []bool{true, false} {
		name := "no response"
		if lateSuccess {
			name = "late success"
		}
		t.Run(name, func(t *testing.T) {
			requested := make(chan struct{})
			reply := make(chan struct{})
			notifyRequested := sync.OnceFunc(func() { close(requested) })
			unblockServer := sync.OnceFunc(func() { close(reply) })
			defer unblockServer()
			server, addr := newLocalTURNServer(t, func(_, _ string, _ net.Addr) bool {
				notifyRequested()
				<-reply
				return lateSuccess
			})
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			result := make(chan error, 1)
			go func() {
				_, err := RunSession(ctx, &TurnParams{}, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 9},
					&Dispatcher{}, "", false, nil, 0,
					&Credentials{TurnURLs: []string{"turn:" + addr}, User: "fixture", Pass: "fixture-pass"},
					"", "", &Stats{})
				result <- err
			}()
			select {
			case <-requested:
			case <-time.After(2 * time.Second):
				t.Fatal("server did not receive Allocate")
			}
			cancel()
			if lateSuccess {
				time.Sleep(150 * time.Millisecond)
				unblockServer()
			}
			select {
			case err := <-result:
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("canceled allocation returned %v", err)
				}
			case <-time.After(1500 * time.Millisecond):
				t.Fatal("canceled Allocate kept the session open")
			}
			if !lateSuccess {
				return
			}
			deadline := time.After(time.Second)
			for server.AllocationCount() != 0 {
				select {
				case <-deadline:
					t.Fatal("TURN still holds the allocation created after cancel")
				case <-time.After(10 * time.Millisecond):
				}
			}
		})
	}
}

func TestRunSessionHonorsQuotaWithoutBlockingIndependentServer(t *testing.T) {
	var rejected, accepted atomic.Int32
	_, limited := newLocalTURNServer(t, func(_, _ string, _ net.Addr) bool {
		rejected.Add(1)
		return false
	})
	_, available := newLocalTURNServerOn(t, "127.0.0.2", func(_, _ string, _ net.Addr) bool {
		accepted.Add(1)
		return true
	})
	savedGate := processAllocateGate
	processAllocateGate = newAllocateScheduler()
	t.Cleanup(func() { processAllocateGate = savedGate })
	startSession := func(addr, user string, timeout time.Duration) error {
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		_, err := RunSession(ctx, &TurnParams{}, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 9},
			&Dispatcher{}, "", false, nil, 0,
			&Credentials{TurnURLs: []string{"turn:" + addr + "?transport=udp"}, User: user, Pass: "fixture-pass"},
			"", "", &Stats{})
		return err
	}
	if err := startSession(limited, "first-user", 2*time.Second); !isTurnQuotaError(err) {
		t.Fatalf("expected TURN error 486 from the server, got %v", err)
	}
	if err := startSession(limited, "other-user", 250*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("another TURN username must honor the same server's cooldown, got %v", err)
	}
	if got := rejected.Load(); got != 1 {
		t.Fatalf("TURN received %d Allocate requests, want only the rejected one", got)
	}
	_ = startSession(available, "first-user", time.Second)
	if got := accepted.Load(); got != 1 {
		t.Fatalf("independent TURN server received %d Allocate requests during the cooldown, want 1", got)
	}
}

func TestRunSessionTriesAnotherGrantedTURNEndpoint(t *testing.T) {
	var rejected atomic.Int32
	_, limited := newLocalTURNServer(t, func(_, _ string, _ net.Addr) bool {
		rejected.Add(1)
		return false
	})
	availableServer, available := newLocalTURNServerOn(t, "127.0.0.2", nil)
	savedGate := processAllocateGate
	processAllocateGate = newAllocateScheduler()
	t.Cleanup(func() { processAllocateGate = savedGate })

	peer, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	for worker := 0; worker < 2; worker++ {
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			defer close(done)
			_, _ = RunSession(ctx, &TurnParams{}, peer.LocalAddr().(*net.UDPAddr),
				&Dispatcher{}, "", false, nil, 0,
				&Credentials{TurnURLs: []string{"turn:" + limited, "turn:" + available}, User: "fixture", Pass: "fixture-pass"},
				"", "", &Stats{})
		}()
		_ = peer.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _, readErr := peer.ReadFromUDP(make([]byte, 2048))
		got := availableServer.AllocationCount()
		cancel()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
			t.Fatal("session did not stop after cancellation")
		}
		if readErr != nil || got != 1 {
			t.Fatalf("worker %d did not reach the available endpoint: allocations=%d, DTLS=%v", worker, got, readErr)
		}
	}
	if got := rejected.Load(); got != 1 {
		t.Fatalf("paused TURN endpoint received %d requests, want only the first request", got)
	}
}
