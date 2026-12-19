package main

import (
	"context"
	"crypto/tls"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/pion/dtls/v3"
	"github.com/pion/dtls/v3/pkg/crypto/selfsign"
	"github.com/pion/stun/v3"
)

// TURN Allocate and Refresh succeed, while media replies disappear.
type iosSilentRelay struct{ net.PacketConn }

func (c iosSilentRelay) WriteTo(p []byte, addr net.Addr) (int, error) {
	msg := &stun.Message{Raw: p}
	if !stun.IsMessage(p) || msg.Decode() != nil || msg.Type.Class == stun.ClassIndication {
		return len(p), nil
	}
	return c.PacketConn.WriteTo(p, addr)
}

func TestIOSMainWorkerTriesAlternateAfterSilentDTLS(t *testing.T) {
	for _, fixture := range []struct {
		name, deviceID string
		alternate      bool
		wantReady      bool
	}{
		{"main", "main-fixture", true, true},
		{"temporary", "boot:pay:fixture", true, false},
		{"single-address", "main-fixture", false, false},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			socket, err := net.ListenPacket("udp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			_, silent := startLocalTURNServer(t, "127.0.0.1", iosSilentRelay{socket}, nil)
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
			ctx, cancel := context.WithCancel(t.Context())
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
			defer func() {
				cancel()
				_ = peer.Close()
				sessions.Wait()
			}()
			urls := []string{"turn:" + silent}
			if fixture.alternate {
				urls = append(urls, "turn:"+good)
			}
			stats := &Stats{turnLimit: newTurnCapacity(1)}
			dispatcher := &Dispatcher{}
			dispatcher.workers.Store(&[]*WorkerSlot{})
			result := make(chan error, 1)
			sessions.Go(func() {
				_, err := RunSession(ctx, &TurnParams{}, peer.Addr().(*net.UDPAddr), dispatcher, "9000", false, nil, 0,
					&Credentials{User: "fixture", Pass: "fixture-pass", TurnURLs: urls}, fixture.deviceID, "fixture-pass", stats)
				result <- err
			})

			budget := 13 * time.Second
			if !fixture.wantReady {
				budget = 10 * time.Second
			}
			timer := time.NewTimer(budget)
			defer timer.Stop()
			ticker := time.NewTicker(25 * time.Millisecond)
			defer ticker.Stop()
			ready := false
		wait:
			for {
				select {
				case err := <-result:
					t.Fatalf("worker stopped before the expected timeout: %v", err)
				case <-timer.C:
					break wait
				case <-ticker.C:
					if stats.activeConnections.Load() != 0 {
						ready = true
						break wait
					}
				}
			}
			if ready != fixture.wantReady {
				t.Fatalf("ready=%t, want %t, allocated=%d", ready, fixture.wantReady, stats.allocatedRelays.Load())
			}
			if ready && (goodServer.AllocationCount() != 1 || stats.allocatedRelays.Load() != 1) {
				t.Fatal("the worker must use the second relay and count only its live allocation")
			}
			cancel()
			select {
			case <-result:
			case <-time.After(5 * time.Second):
				t.Fatal("worker did not release its allocation on cancellation")
			}
			if stats.allocatedRelays.Load() != 0 || stats.activeConnections.Load() != 0 {
				t.Fatal("worker accounting did not return to zero")
			}
		})
	}
}
