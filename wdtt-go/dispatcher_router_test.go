package main

import (
	"context"
	"testing"
	"time"
)

func TestRouterReaderDrainsWhileWorkerIsBusy(t *testing.T) {
	t.Setenv("SV_WDTT_ROUTER", "1")
	conn := &dispatchFixtureConn{input: make(chan []byte, 301), closed: make(chan struct{})}
	stats := NewStats()
	d := NewDispatcher(context.Background(), conn, stats)
	defer d.Shutdown()
	slot := &WorkerSlot{ID: 1, SendCh: make(chan []byte, 1)}
	d.Register(slot)
	slot.SendCh <- make([]byte, 1400)
	for range 300 {
		conn.input <- make([]byte, 1200)
	}
	conn.input <- make([]byte, 96)
	deadline := time.Now().Add(time.Second)
	for len(slot.urgent) == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if len(slot.urgent) != 1 || len(slot.spill) != 300 || stats.routerDrops.Load() != 0 {
		t.Fatal("reader stalled or discarded packets during a short burst")
	}
	pkt, ok := slot.nextPacket(d.ctx)
	if !ok || len(pkt) != 96 {
		t.Fatal("the short packet was delayed behind bulk traffic")
	}
}

func TestRouterPriorityDoesNotStarveData(t *testing.T) {
	t.Setenv("SV_WDTT_ROUTER", "1")
	conn := &dispatchFixtureConn{input: make(chan []byte), closed: make(chan struct{})}
	d := NewDispatcher(context.Background(), conn, NewStats())
	defer d.Shutdown()
	slot := &WorkerSlot{ID: 1, SendCh: make(chan []byte, 1)}
	d.Register(slot)
	slot.SendCh <- make([]byte, 1400)
	for range routerUrgentLimit + 1 {
		slot.urgent <- make([]byte, 96)
	}
	for range routerUrgentLimit {
		if pkt, ok := slot.nextPacket(d.ctx); !ok || len(pkt) != 96 {
			t.Fatal("short datagram did not take priority")
		}
	}
	if pkt, ok := slot.nextPacket(d.ctx); !ok || len(pkt) != 1400 {
		t.Fatal("bulk packet starved behind short datagrams")
	}
}

func TestRouterUsesAll63WorkersAndCountsOnlyExcessPackets(t *testing.T) {
	t.Setenv("SV_WDTT_ROUTER", "1")
	conn := &dispatchFixtureConn{input: make(chan []byte), closed: make(chan struct{})}
	stats := NewStats()
	d := NewDispatcher(context.Background(), conn, stats)
	defer d.Shutdown()
	for id := range 63 {
		d.Register(&WorkerSlot{ID: id, SendCh: make(chan []byte, chunkSize)})
	}
	workers := *d.workers.Load()
	for range 63 * chunkSize {
		d.router.enqueue(workers, make([]byte, 1200))
	}
	for range 63 {
		d.router.enqueue(workers, make([]byte, 96))
	}
	for _, worker := range workers {
		if len(worker.SendCh) != chunkSize || len(worker.urgent) != 1 {
			t.Fatalf("unbalanced worker %d", worker.ID)
		}
	}
	for range cap(d.router.spill) + 1 {
		d.router.enqueue(workers, make([]byte, 1200))
	}
	if stats.routerDrops.Load() != 1 {
		t.Fatal("an overflowing router queue must account for its own losses")
	}
}
