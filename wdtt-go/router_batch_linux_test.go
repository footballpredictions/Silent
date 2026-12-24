package main

import (
	"bytes"
	"context"
	"errors"
	"net"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/ipv4"
	"golang.org/x/sys/unix"
)

func TestRouterBatchSendsQueuedDatagramsInOrder(t *testing.T) {
	rx := listenBatchUDP(t)
	tx := listenBatchUDP(t)
	d, finish := batchTestDispatcher(t, tx, rx.LocalAddr())
	defer finish()
	for i := range 33 {
		d.ReturnCh <- []byte{byte(i)}
	}
	started := make(chan int, 1)
	socket := ipv4.NewPacketConn(tx)
	d.wg.Add(1)
	go d.writeRouterLoop(func(messages []ipv4.Message, flags int) (int, error) {
		select {
		case started <- len(messages):
		default:
		}
		return socket.WriteBatch(messages, flags)
	})
	for i := range 33 {
		readBatchByte(t, rx, byte(i))
	}
	select {
	case size := <-started:
		if size != 16 {
			t.Fatalf("first batch has %d datagrams", size)
		}
	default:
		t.Fatal("queued datagrams were sent individually")
	}
	d.ReturnCh <- []byte{33}
	readBatchByte(t, rx, 33)
}

func TestRouterBatchRetriesOnlyUnsentDatagrams(t *testing.T) {
	rx := listenBatchUDP(t)
	tx := listenBatchUDP(t)
	d, finish := batchTestDispatcher(t, tx, rx.LocalAddr())
	defer finish()
	socket := ipv4.NewPacketConn(tx)
	packets := [][]byte{{1}, {2}, {3}, {4}}
	messages := make([]ipv4.Message, len(packets))
	for i := range messages {
		messages[i].Buffers = make([][]byte, 1)
	}
	batchAvailable := d.sendRouterBatch(packets, messages, rx.LocalAddr(), func(m []ipv4.Message, flags int) (int, error) {
		n, err := socket.WriteBatch(m[:2], flags)
		if err != nil || n != 2 {
			t.Fatalf("fixture write: %d, %v", n, err)
		}
		return n, unix.ENOSYS
	})
	if batchAvailable {
		t.Fatal("unsupported batch writes remained enabled")
	}
	for _, packet := range packets {
		readBatchByte(t, rx, packet[0])
	}
	if atomic.LoadInt64(&d.stats.TotalBytesDown) != int64(len(packets)) {
		t.Fatal("bytes were counted twice or lost")
	}
	if err := rx.SetReadDeadline(time.Now().Add(20 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if _, err := rx.Read(make([]byte, 8)); !errors.Is(err, context.DeadlineExceeded) {
		if timeout, ok := err.(net.Error); !ok || !timeout.Timeout() {
			t.Fatalf("expected no duplicate packet: %v", err)
		}
	}
}

func listenBatchUDP(t *testing.T) *net.UDPConn {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func batchTestDispatcher(t *testing.T, tx *net.UDPConn, peer net.Addr) (*Dispatcher, func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	d := &Dispatcher{ctx: ctx, localConn: tx, ReturnCh: make(chan []byte, 64), stats: NewStats()}
	d.clientAddr.Store(&peer)
	return d, func() {
		cancel()
		_ = tx.Close()
		d.wg.Wait()
	}
}

func readBatchByte(t *testing.T, rx *net.UDPConn, want byte) {
	t.Helper()
	if err := rx.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 8)
	if n, err := rx.Read(buf); err != nil || n != 1 || buf[0] != want {
		t.Fatalf("wanted datagram %d, got %v (%d bytes): %v", want, buf, n, err)
	}
}

func TestRouterUsesDesktopWriters(t *testing.T) {
	t.Setenv("SV_WDTT_ROUTER", "1")
	t.Setenv("SV_WDTT_ROUTER_WRITERS", "8")
	tx := listenBatchUDP(t)
	rx := listenBatchUDP(t)
	d := NewDispatcher(context.Background(), tx, NewStats())
	defer d.Shutdown()
	if d.router == nil {
		t.Fatal("missing router mode")
	}
	until := time.Now().Add(time.Second)
	for {
		buf := make([]byte, 65536)
		stack := buf[:runtime.Stack(buf, true)]
		writers := bytes.Count(stack, []byte("(*Dispatcher).writeLoop("))
		if writers == 8 && !bytes.Contains(stack, []byte("(*Dispatcher).writeRouterLoop(")) {
			break
		}
		if time.Now().After(until) {
			t.Fatalf("got %d desktop writers, want 8", writers)
		}
		time.Sleep(time.Millisecond)
	}
	peer := rx.LocalAddr()
	d.clientAddr.Store(&peer)
	for i := range 128 {
		d.ReturnCh <- []byte{byte(i)}
	}
	rx.SetReadDeadline(time.Now().Add(time.Second))
	var seen [128]bool
	for range seen {
		buf := make([]byte, 4)
		n, _, err := rx.ReadFrom(buf)
		if err != nil || n != 1 || buf[0] >= 128 || seen[buf[0]] {
			t.Fatalf("bad datagram: %v %v", buf, err)
		}
		seen[buf[0]] = true
	}
}
