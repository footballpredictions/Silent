package main

import (
	"context"
	"log"
	"net"
	"sync"
	"sync/atomic"
	"time"
)

const allocateMinGap = 100 * time.Millisecond
const allocateRecoveryWait = 2 * time.Second

// RFC 8656 §7.4 recommends waiting at least a minute after TURN error 486.
const allocateQuotaCooldown = time.Minute

var processAllocateGate = newAllocateScheduler()

func allocateTURN(ctx context.Context, server string, waitQuota bool, expiresAt func() time.Time, request func() (net.PacketConn, error)) (net.PacketConn, error) {
	host, _, err := net.SplitHostPort(server)
	if err != nil {
		host = server
	}
	return processAllocateGate.forServer(host).allocate(ctx, allocateMinGap, waitQuota, expiresAt, request)
}

type turnAllocationPause struct {
	until time.Time
	cause error
}

func (e *turnAllocationPause) Error() string {
	if e.cause != nil {
		return e.cause.Error()
	}
	return "TURN allocation cooldown"
}

func (e *turnAllocationPause) Unwrap() error { return e.cause }

type allocateScheduler struct {
	mu     sync.Mutex
	gates  map[string]*allocateGate
	pacing allocatePacing
}

func newAllocateScheduler() *allocateScheduler {
	return &allocateScheduler{gates: make(map[string]*allocateGate)}
}

func (s *allocateScheduler) forServer(host string) *allocateGate {
	s.mu.Lock()
	defer s.mu.Unlock()
	if gate := s.gates[host]; gate != nil {
		return gate
	}
	gate := newAllocateGate(&s.pacing)
	s.gates[host] = gate
	return gate
}

type allocateProgress struct {
	queued, quotaQueued, inFlight, rejected int32
}

func (s *allocateScheduler) progress(now time.Time) allocateProgress {
	s.mu.Lock()
	defer s.mu.Unlock()
	var progress allocateProgress
	for _, gate := range s.gates {
		queued := gate.queued.Load()
		progress.queued += queued
		progress.inFlight += gate.inFlight.Load()
		progress.rejected += gate.rejected.Load()
		gate.mu.Lock()
		if now.Before(gate.quotaUntil) {
			progress.quotaQueued += queued
		}
		gate.mu.Unlock()
	}
	return progress
}

type allocatePacing struct {
	mu   sync.Mutex
	last time.Time
}

func (p *allocatePacing) reserve(now time.Time, gap time.Duration) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	wait := p.last.Add(gap).Sub(now)
	if wait <= 0 {
		p.last = now
	}
	return wait
}

type allocateGate struct {
	slot       chan struct{}
	mu         sync.Mutex
	pacing     *allocatePacing
	quotaUntil time.Time
	quotaWake  chan struct{}
	queued     atomic.Int32
	inFlight   atomic.Int32
	rejected   atomic.Int32
}

func newAllocateGate(pacing *allocatePacing) *allocateGate {
	return &allocateGate{slot: make(chan struct{}, 1), pacing: pacing, quotaWake: make(chan struct{})}
}

func (g *allocateGate) quota() (time.Time, <-chan struct{}) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.quotaUntil, g.quotaWake
}

func (g *allocateGate) pauseForQuota(now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	first := !now.Before(g.quotaUntil)
	if next := now.Add(allocateQuotaCooldown); next.After(g.quotaUntil) {
		g.quotaUntil = next
	}
	if first {
		close(g.quotaWake)
		g.quotaWake = make(chan struct{})
	}
	return first
}

func sleepCtx(ctx context.Context, wait time.Duration) error {
	if wait <= 0 {
		return nil
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (g *allocateGate) allocate(ctx context.Context, gap time.Duration, waitQuota bool, expiresAt func() time.Time, request func() (net.PacketConn, error)) (net.PacketConn, error) {
	// expiresAt — срок набора TURN-параметров (нулевое время = не учитывается).
	expired := func(wait time.Duration) bool {
		if expiresAt == nil {
			return false
		}
		deadline := expiresAt().Round(0)
		return !deadline.IsZero() && !time.Now().Add(wait).Before(deadline)
	}
	g.queued.Add(1)
	leaveQueue := sync.OnceFunc(func() { g.queued.Add(-1) })
	defer leaveQueue()
	var quotaWake <-chan struct{}
	if !waitQuota {
		until, wake := g.quota()
		wait := time.Until(until)
		if wait > 0 {
			// Набор истечёт раньше конца паузы 486: ждать на нём бессмысленно,
			// группе нужен новый, а не этот же после минуты.
			if expired(wait) {
				return nil, errTurnCredentialsExpired
			}
			return nil, &turnAllocationPause{until: until}
		}
		quotaWake = wake
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-quotaWake:
		until, _ := g.quota()
		return nil, &turnAllocationPause{until: until}
	case g.slot <- struct{}{}:
	}
	release := sync.OnceFunc(func() { <-g.slot })
	defer release()

	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		g.mu.Lock()
		now := time.Now()
		wait := g.quotaUntil.Sub(now)
		if wait > 0 && !waitQuota {
			until := g.quotaUntil
			g.mu.Unlock()
			if expired(wait) {
				return nil, errTurnCredentialsExpired
			}
			return nil, &turnAllocationPause{until: until}
		}
		if wait <= 0 {
			wait = g.pacing.reserve(now, gap)
		}
		if wait > 0 {
			g.mu.Unlock()
			if err := sleepCtx(ctx, wait); err != nil {
				return nil, err
			}
			continue
		}
		recovering := !g.quotaUntil.IsZero()
		g.quotaUntil = time.Time{}
		g.mu.Unlock()

		leaveQueue()
		g.inFlight.Add(1)
		defer g.inFlight.Add(-1)
		// Give the first request after a pause time to report another 486.
		// A slow response must not hold up the rest of the queue.
		if recovering {
			timer := time.AfterFunc(allocateRecoveryWait, release)
			defer timer.Stop()
		} else {
			release()
		}
		relay, err := request()
		if isTurnQuotaError(err) {
			g.rejected.Add(1)
			if g.pauseForQuota(time.Now()) {
				log.Println("[TURN] Сервер ограничил новые каналы (486). Повтор на этом TURN-сервере не раньше чем через 60 с")
			}
			if !waitQuota {
				until, _ := g.quota()
				return nil, &turnAllocationPause{until: until, cause: err}
			}
		} else if recovering && err == nil {
			log.Printf("[TURN] Allocate после паузы успешен, набор каналов продолжен")
		}
		return relay, err
	}
}
