package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/pion/dtls/v3"
	"github.com/pion/dtls/v3/pkg/crypto/selfsign"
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

// Verify that the Android relay path can complete all 72 real Allocate and
// DTLS handshakes when its TURN server grants that capacity.
func TestFullWorkerTargetWithLocalTURN(t *testing.T) {
	const target = 72
	server, endpoint := newLocalTURNServer(t, nil)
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
	defer peer.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var peerSessions sync.WaitGroup
	peerSessions.Go(func() {
		for {
			conn, acceptErr := peer.Accept()
			if acceptErr != nil {
				return
			}
			peerSessions.Go(func() {
				defer conn.Close()
				if conn.(*dtls.Conn).HandshakeContext(ctx) == nil {
					<-ctx.Done()
				}
			})
		}
	})
	savedGate := processAllocateGate
	processAllocateGate = newAllocateScheduler()
	defer func() { processAllocateGate = savedGate }()

	stats := &Stats{turnLimit: newTurnCapacity(target)}
	dispatcher := &Dispatcher{}
	slots := []*WorkerSlot{}
	dispatcher.workers.Store(&slots)
	credentials := &Credentials{User: "fixture", Pass: "fixture-pass", TurnURLs: []string{"turn:" + endpoint}}
	var workers sync.WaitGroup
	defer func() {
		cancel()
		workers.Wait()
		_ = peer.Close()
		peerSessions.Wait()
	}()
	failed := make(chan error, target)
	for id := 1; id <= target; id++ {
		workers.Go(func() {
			_, runErr := RunSession(ctx, &TurnParams{}, peer.Addr().(*net.UDPAddr), dispatcher, "",
				nil, id, credentials, "", "", stats)
			if ctx.Err() == nil {
				failed <- runErr
			}
		})
	}
	tick := time.NewTicker(25 * time.Millisecond)
	defer tick.Stop()
	for stats.activeConnections.Load() < target {
		select {
		case runErr := <-failed:
			t.Fatalf("worker exited during startup: %v", runErr)
		case <-ctx.Done():
			t.Fatalf("ready %d/%d, allocated %d", stats.activeConnections.Load(), target, server.AllocationCount())
		case <-tick.C:
		}
	}
	if allocations := server.AllocationCount(); allocations != target {
		t.Fatalf("TURN allocations %d, want %d", allocations, target)
	}
	t.Logf("registered %d/%d DTLS channels with %d live allocations", stats.activeConnections.Load(), target, server.AllocationCount())
}

func TestMainWorkerUsesAlternateAfterSilentDTLS(t *testing.T) {
	socket, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, silent := startLocalTURNServer(t, "127.0.0.1", silentRelay{socket}, nil)
	goodServer, good := newLocalTURNServer(t, nil)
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
	defer peer.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 13*time.Second)
	var sessions sync.WaitGroup
	sessions.Go(func() {
		for {
			conn, err := peer.Accept()
			if err != nil {
				return
			}
			sessions.Go(func() {
				defer conn.Close()
				if conn.(*dtls.Conn).HandshakeContext(ctx) == nil {
					<-ctx.Done()
				}
			})
		}
	})
	stats := &Stats{turnLimit: newTurnCapacity(1)}
	dispatcher := &Dispatcher{}
	dispatcher.workers.Store(&[]*WorkerSlot{})
	result := make(chan error, 1)
	sessions.Go(func() {
		_, err := RunSession(ctx, &TurnParams{}, peer.Addr().(*net.UDPAddr), dispatcher, "9000", nil, 0,
			&Credentials{User: "fixture", Pass: "fixture-pass", TurnURLs: []string{"turn:" + silent, "turn:" + good}},
			"main-fixture", "fixture-pass", stats)
		result <- err
	})
	defer func() {
		cancel()
		_ = peer.Close()
		sessions.Wait()
	}()
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for stats.activeConnections.Load() == 0 {
		select {
		case err := <-result:
			t.Fatalf("worker exited before reaching the alternate relay: %v", err)
		case <-ctx.Done():
			t.Fatalf("allocated=%d active=%d: silent first TURN relay blocked the worker", stats.allocatedRelays.Load(), stats.activeConnections.Load())
		case <-ticker.C:
		}
	}
	if goodServer.AllocationCount() != 1 {
		t.Fatal("the worker must be active through the second relay")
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
	return startLocalTURNServerWithLifetime(t, host, conn, quota, 0)
}

func startLocalTURNServerWithLifetime(t *testing.T, host string, conn net.PacketConn, quota turn.QuotaHandler, lifetime time.Duration) (*turn.Server, string) {
	t.Helper()
	t.Cleanup(func() { _ = conn.Close() })
	addr := conn.LocalAddr().String()
	server, err := turn.NewServer(turn.ServerConfig{Realm: "transport.test", AllocationLifetime: lifetime, AuthHandler: func(a *turn.RequestAttributes) (string, []byte, bool) {
		return a.Username, turn.GenerateAuthKey(a.Username, a.Realm, "fixture-pass"), true
	}, QuotaHandler: quota, PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: conn, RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP(host), Address: host}}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = server.Close() })
	return server, addr
}

type unconfirmedTURNRenewal struct {
	net.PacketConn
	seen atomic.Bool
}

func (c *unconfirmedTURNRenewal) WriteTo(buf []byte, addr net.Addr) (int, error) {
	if !stun.IsMessage(buf) {
		return c.PacketConn.WriteTo(buf, addr)
	}
	reply := &stun.Message{Raw: buf}
	if reply.Decode() != nil || reply.Type != stun.NewType(stun.MethodRefresh, stun.ClassSuccessResponse) {
		return c.PacketConn.WriteTo(buf, addr)
	}
	value, err := reply.Get(stun.AttrLifetime)
	if err != nil || len(value) != 4 || binary.BigEndian.Uint32(value) == 0 {
		return c.PacketConn.WriteTo(buf, addr)
	}
	key := stun.MessageIntegrity(turn.GenerateAuthKey("fixture", "transport.test", "fixture-pass"))
	incomplete := stun.MustBuild(stun.NewTransactionIDSetter(reply.TransactionID), reply.Type, key, stun.Fingerprint)
	c.seen.Store(true)
	return c.PacketConn.WriteTo(incomplete.Raw, addr)
}

func TestUnconfirmedTURNRenewalReleasesWorker(t *testing.T) {
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	unconfirmed := &unconfirmedTURNRenewal{PacketConn: conn}
	server, addr := startLocalTURNServerWithLifetime(t, "127.0.0.1", unconfirmed, nil, 4*time.Second)
	peer, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	stats := &Stats{turnLimit: newTurnCapacity(1)}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = RunSession(ctx, &TurnParams{}, peer.LocalAddr().(*net.UDPAddr),
			&Dispatcher{}, "", nil, 0,
			&Credentials{TurnURLs: []string{"turn:" + addr}, User: "fixture", Pass: "fixture-pass"},
			"", "", stats)
	}()
	defer func() { cancel(); <-done }()
	select {
	case <-done:
	case <-time.After(3500 * time.Millisecond):
		t.Fatalf("TURN renewal failed (%t), but the worker kept the allocation", unconfirmed.seen.Load())
	}
	if !unconfirmed.seen.Load() || server.AllocationCount() != 0 {
		t.Fatal("failed renewal did not release the TURN allocation")
	}
	if err := stats.turnLimit.reserve(); err != nil {
		t.Fatalf("replacement worker cannot take the released slot: %v", err)
	}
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
			&Dispatcher{}, "", nil, 0,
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

func TestTURNParametersExpiringInQueueAreNotSent(t *testing.T) {
	var allocations atomic.Int32
	_, endpoint := newLocalTURNServer(t, func(_, _ string, _ net.Addr) bool {
		allocations.Add(1)
		return false
	})
	savedGate := processAllocateGate
	processAllocateGate = newAllocateScheduler()
	defer func() { processAllocateGate = savedGate }()

	now := time.Now()
	processAllocateGate.forServer("127.0.0.1").pauseForQuota(now.Add(-allocateQuotaCooldown + 250*time.Millisecond))
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, err := RunSession(ctx, &TurnParams{}, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 4321},
		&Dispatcher{}, "", nil, 0,
		&Credentials{User: "fixture", Pass: "fixture-pass", TurnURLs: []string{"turn:" + endpoint}, ExpiresAt: now.Add(100 * time.Millisecond)},
		"", "", &Stats{})
	if count := allocations.Load(); count != 0 || !errors.Is(err, errTurnCredentialsExpired) {
		t.Fatalf("retry after expiry sent %d Allocate requests, returned %v", count, err)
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
					&Dispatcher{}, "", nil, 0,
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
			&Dispatcher{}, "", nil, 0,
			&Credentials{TurnURLs: []string{"turn:" + addr + "?transport=udp"}, User: user, Pass: "fixture-pass"},
			"", "", &Stats{})
		return err
	}
	if err := startSession(limited, "first-user", 2*time.Second); !isTurnQuotaError(err) {
		t.Fatalf("expected TURN error 486 from the server, got %v", err)
	}
	secondStarted := time.Now()
	err := startSession(limited, "other-user", 250*time.Millisecond)
	var paused *turnAllocationPause
	if !errors.As(err, &paused) {
		t.Fatalf("another TURN username must skip the paused server, got %v", err)
	}
	if time.Since(secondStarted) > 200*time.Millisecond {
		t.Fatalf("paused TURN server held the next attempt for %s", time.Since(secondStarted))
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
				&Dispatcher{}, "", nil, 0,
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

func TestSpareTURNWorkerFillsTargetWithoutExceedingIt(t *testing.T) {
	var limitedRequests, availableRequests atomic.Int32
	limitedServer, limited := newLocalTURNServer(t, func(_, _ string, _ net.Addr) bool {
		return limitedRequests.Add(1) == 1
	})
	availableServer, available := newLocalTURNServerOn(t, "127.0.0.2", func(_, _ string, _ net.Addr) bool {
		availableRequests.Add(1)
		return true
	})
	savedGate := processAllocateGate
	processAllocateGate = newAllocateScheduler()
	t.Cleanup(func() { processAllocateGate = savedGate })

	peer, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	ctx, stopAll := context.WithCancel(context.Background())
	var workers sync.WaitGroup
	defer func() { stopAll(); workers.Wait() }()
	stats := &Stats{turnLimit: newTurnCapacity(4)}
	run := func(ctx context.Context, addr string) error {
		_, err := RunSession(ctx, &TurnParams{}, peer.LocalAddr().(*net.UDPAddr),
			&Dispatcher{}, "", nil, 0,
			&Credentials{TurnURLs: []string{"turn:" + addr}, User: "fixture", Pass: "fixture-pass"},
			"", "", stats)
		return err
	}
	start := func(addr string) context.CancelFunc {
		workerCtx, cancel := context.WithCancel(ctx)
		workers.Add(1)
		go func() {
			defer workers.Done()
			_ = run(workerCtx, addr)
		}()
		return cancel
	}

	start(limited)
	start(limited)
	start(available)
	releaseAvailable := start(available)
	start(available) // The spare fills the slot left by the limited group.
	deadline := time.After(3 * time.Second)
	for limitedServer.AllocationCount() != 1 || availableServer.AllocationCount() != 3 {
		select {
		case <-deadline:
			t.Fatalf("ready allocations: limited %d, available %d", limitedServer.AllocationCount(), availableServer.AllocationCount())
		case <-time.After(10 * time.Millisecond):
		}
	}

	fullCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var full *turnCapacityWait
	if err := run(fullCtx, available); !errors.As(err, &full) {
		t.Fatalf("full target returned %v", err)
	}
	if got := availableRequests.Load(); got != 3 {
		t.Fatalf("excess allocation request: got %d requests, want 3", got)
	}
	releaseAvailable()
	select {
	case <-full.room:
	case <-time.After(1500 * time.Millisecond):
		t.Fatal("workers were not woken after a TURN allocation was released")
	}
	if got := availableServer.AllocationCount(); got != 2 {
		t.Fatalf("capacity released before its TURN allocation: got %d live", got)
	}
}

func TestWaitForAvailableTURNEndpointRechecksAfterAnotherRejection(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		start := time.Now()
		first := udpEndpoint{"first", "3478"}
		second := udpEndpoint{"second", "3478"}
		firstUntil := start.Add(time.Second)
		secondUntil := start.Add(2 * time.Second)
		attempt := func(endpoint udpEndpoint, waitQuota bool) (bool, error) {
			until := secondUntil
			if endpoint == first {
				until = firstUntil
				if !time.Now().Before(firstUntil) {
					// The first probe was refused again while other workers waited.
					firstUntil = start.Add(time.Minute)
					until = firstUntil
				}
			}
			if waitQuota {
				return false, sleepCtx(ctx, time.Minute)
			}
			if time.Now().Before(until) {
				return false, &turnAllocationPause{until: until}
			}
			return true, nil
		}
		ready, err := runOnGrantedTURNEndpoints(ctx, []udpEndpoint{first, second}, nil, nil, attempt)
		var paused *turnAllocationPause
		if ready || !errors.As(err, &paused) || time.Since(start) != 0 {
			t.Fatalf("paused TURN servers should be skipped immediately, ready=%v err=%v elapsed=%s", ready, err, time.Since(start))
		}
	})
}

func TestPausedTURNGrantTriesTheNextParameterSetImmediately(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		start := time.Now()
		paused := udpEndpoint{"paused", "3478"}
		fresh := udpEndpoint{"fresh", "3478"}
		renewed := false
		attempt := func(endpoint udpEndpoint, waitQuota bool) (bool, error) {
			if waitQuota {
				t.Fatal("a paused TURN server must not hold the queue")
			}
			if endpoint == fresh {
				return true, nil
			}
			return false, &turnAllocationPause{until: start.Add(time.Minute)}
		}
		renew := func(current []udpEndpoint) ([]udpEndpoint, bool) {
			if renewed || sameTURNEndpoints(current, []udpEndpoint{fresh}) {
				return nil, false
			}
			renewed = true
			return []udpEndpoint{fresh}, true
		}
		ready, err := runOnGrantedTURNEndpoints(ctx, []udpEndpoint{paused}, nil, renew, attempt)
		if err != nil || !ready || !renewed || time.Since(start) != 0 {
			t.Fatalf("next parameter set should run without the quota wait, ready=%v err=%v renewed=%v elapsed=%s", ready, err, renewed, time.Since(start))
		}
	})
}
