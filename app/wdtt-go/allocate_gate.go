package main

import (
	"context"
	"sync"
	"time"
)

const allocateMinGap = 100 * time.Millisecond
const allocateAccountGap = 160 * time.Millisecond

// RFC 8656 §7.4 recommends waiting at least a minute after TURN error 486.
const allocateQuotaCooldown = time.Minute

var processAllocateGate = newAllocateGate()

func waitTurnAllocate(ctx context.Context) error {
	gap := allocateMinGap
	if hasVKUserAccessToken() {
		gap = allocateAccountGap
	}
	processAllocateGate.mu.Lock()
	processAllocateGate.gap = gap
	processAllocateGate.mu.Unlock()
	return processAllocateGate.Wait(ctx)
}

type allocateGate struct {
	slot       chan struct{}
	mu         sync.Mutex
	last       time.Time
	gap        time.Duration
	quotaUntil time.Time
}

func newAllocateGate() *allocateGate {
	return &allocateGate{slot: make(chan struct{}, 1), gap: allocateMinGap}
}

func (g *allocateGate) pauseForQuota(now time.Time, cooldown time.Duration) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	first := !now.Before(g.quotaUntil)
	if until := now.Add(cooldown); until.After(g.quotaUntil) {
		g.quotaUntil = until
	}
	return first
}

func (g *allocateGate) Wait(ctx context.Context) error {
	if g == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case g.slot <- struct{}{}:
	}
	defer func() { <-g.slot }()

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		g.mu.Lock()
		now := time.Now()
		wait := max(g.last.Add(g.gap).Sub(now), g.quotaUntil.Sub(now))
		if wait <= 0 {
			g.last = now
			g.mu.Unlock()
			return nil
		}
		g.mu.Unlock()

		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}
