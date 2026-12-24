package main

import (
	"context"
	"net"
	"testing"
	"time"
)

func TestRouterReaderTracksLocalPeerChanges(t *testing.T) {
	t.Setenv("SV_WDTT_ROUTER", "1")
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	d := NewDispatcher(context.Background(), udp, NewStats())
	defer d.Shutdown()
	slot := &WorkerSlot{ID: 1, SendCh: make(chan []byte, 1)}
	d.Register(slot)
	for range 2 {
		peer, err := net.DialUDP("udp4", nil, udp.LocalAddr().(*net.UDPAddr))
		if err != nil {
			t.Fatal(err)
		}
		defer peer.Close()
		if err := peer.SetDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		if _, err := peer.Write([]byte{1, 2}); err != nil {
			t.Fatal(err)
		}
		select {
		case pkt := <-slot.urgent:
			d.ReturnCh <- pkt
		case <-time.After(time.Second):
			t.Fatal("router packet did not reach its priority queue")
		}
		buf := make([]byte, 8)
		if n, err := peer.Read(buf); err != nil || n != 2 || buf[0] != 1 || buf[1] != 2 {
			t.Fatalf("wrong reply to the local UDP peer: %d bytes, %v", n, err)
		}
	}
}
