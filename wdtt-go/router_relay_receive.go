package main

import (
	"context"
	"errors"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

// routerRelayReceive reads TURN datagrams into the DTLS read path. Writes and
// their buffering still use the packet pipe.
type routerRelayReceive struct {
	net.PacketConn
	relay     net.PacketConn
	session   context.Context
	peer      net.Addr
	sessionID int
	key       []byte
	wire      [readBufSize + 80]byte
	closed    atomic.Bool
	deadline  sync.Mutex
}

func (c *routerRelayReceive) ReadFrom(dst []byte) (int, net.Addr, error) {
	for {
		if c.closed.Load() {
			return 0, nil, net.ErrClosed
		}
		if err := c.session.Err(); err != nil {
			return 0, nil, err
		}
		if len(c.key) != wrapKeyLen {
			n, _, err := c.relay.ReadFrom(dst[:min(len(dst), len(c.wire))])
			return n, c.peer, err
		}
		n, _, err := c.relay.ReadFrom(c.wire[:])
		if err != nil {
			return 0, nil, err
		}
		if n, ok := unwrapRelayPacket(c.sessionID, c.key, c.wire[:n], dst[:min(len(dst), readBufSize)]); ok {
			return n, c.peer, nil
		}
	}
}

func unwrapRelayPacket(sessionID int, key, wire, dst []byte) (int, bool) {
	if !obfsIsRTPPacket(wire) {
		log.Printf("[СЕССИЯ #%d] OBFS unwrap: unexpected packet (n=%d)", sessionID, len(wire))
		return 0, false
	}
	n, err := obfsUnwrapPacket(key, wire, dst)
	if err != nil {
		log.Printf("[СЕССИЯ #%d] OBFS unwrap: %v (n=%d)", sessionID, err, len(wire))
		return 0, false
	}
	return n, true
}

func (c *routerRelayReceive) SetReadDeadline(t time.Time) error {
	c.deadline.Lock()
	defer c.deadline.Unlock()
	if c.closed.Load() {
		return net.ErrClosed
	}
	if c.session.Err() != nil {
		t = time.Now()
	}
	return c.relay.SetReadDeadline(t)
}

func (c *routerRelayReceive) SetDeadline(t time.Time) error {
	return errors.Join(c.SetReadDeadline(t), c.SetWriteDeadline(t))
}

func (c *routerRelayReceive) Close() error {
	c.deadline.Lock()
	c.closed.Store(true)
	_ = c.relay.SetReadDeadline(time.Now())
	c.deadline.Unlock()
	return c.PacketConn.Close()
}
