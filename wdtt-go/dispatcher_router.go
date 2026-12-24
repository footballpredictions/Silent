package main

import (
	"context"
	"net"
	"net/netip"
	"os"
	"time"
)

const (
	routerShortSize   = 144
	routerUrgentLimit = 4
	routerBatchTime   = 10 * time.Millisecond
)

// Only the main OpenWrt tunnel opts in. A single reader owns both cursors.
type routerDispatch struct {
	stats                                     *Stats
	udp                                       *net.UDPConn
	peer                                      netip.AddrPort
	spill                                     chan []byte
	shortSeq, batchSeq, batchCount, batchSlot int
	batchStart                                time.Time
}

func newRouterDispatch(stats *Stats, conn net.PacketConn) *routerDispatch {
	if os.Getenv("SV_WDTT_ROUTER") != "1" {
		return nil
	}
	r := &routerDispatch{stats: stats, spill: make(chan []byte, 512)}
	if udp, ok := conn.(*net.UDPConn); ok {
		r.udp = udp
		configureRouterReceiver(udp)
	}
	return r
}

func (d *Dispatcher) readPacket(buf []byte) (int, error) {
	if r := d.router; r != nil && r.udp != nil {
		n, peer, err := r.udp.ReadFromUDPAddrPort(buf)
		if err == nil && r.peer != peer {
			// Only the read loop updates the peer. Writers get an immutable
			// address, even when a new local WireGuard port takes over.
			var addr net.Addr = net.UDPAddrFromAddrPort(peer)
			d.clientAddr.Store(&addr)
			r.peer = peer
		}
		return n, err
	}
	n, addr, err := d.localConn.ReadFrom(buf)
	if err == nil {
		d.clientAddr.Store(&addr)
	}
	return n, err
}

func (r *routerDispatch) enqueue(workers []*WorkerSlot, pkt []byte) {
	n := len(workers)
	// A small WireGuard datagram can carry a TCP ACK. Its contents are opaque.
	if len(pkt) <= routerShortSize {
		start := pickWorkerIndex(r.shortSeq, n)
		r.shortSeq++
		for i := 0; i < n; i++ {
			select {
			case workers[(start+i)%n].urgent <- pkt:
				return
			default:
			}
		}
	}
	now := time.Now()
	if r.batchCount == 0 || now.Sub(r.batchStart) >= routerBatchTime {
		r.batchSlot = pickWorkerIndex(r.batchSeq, n)
		r.batchSeq++
		r.batchStart = now
		r.batchCount = 0
	}
	for i := 0; i < n; i++ {
		index := (r.batchSlot + i) % n
		select {
		case workers[index].SendCh <- pkt:
			if i != 0 {
				r.batchSlot = index
				r.batchCount = 0
				r.batchStart = now
			}
			r.batchCount++
			if r.batchCount >= chunkSize {
				r.batchCount = 0
			}
			return
		default:
		}
	}
	// Never stall the only UDP reader. Workers drain this bounded queue when
	// they have capacity. A full queue is reported separately from kernel loss.
	select {
	case r.spill <- pkt:
	default:
		r.stats.routerDrops.Add(1)
		putPktBuf(pkt)
	}
}

func (w *WorkerSlot) nextPacket(ctx context.Context) ([]byte, bool) {
	if w.urgent != nil && ctx.Err() == nil {
		if w.urgentRun < routerUrgentLimit {
			select {
			case pkt := <-w.urgent:
				w.urgentRun++
				return pkt, true
			default:
			}
		} else {
			select {
			case pkt, ok := <-w.SendCh:
				w.urgentRun = 0
				return pkt, ok
			case pkt := <-w.spill:
				w.urgentRun = 0
				return pkt, true
			default:
			}
		}
	}
	select {
	case <-ctx.Done():
		return nil, false
	case pkt, ok := <-w.SendCh:
		w.urgentRun = 0
		return pkt, ok
	case pkt := <-w.spill:
		w.urgentRun = 0
		return pkt, true
	case pkt := <-w.urgent:
		w.urgentRun++
		return pkt, true
	}
}
