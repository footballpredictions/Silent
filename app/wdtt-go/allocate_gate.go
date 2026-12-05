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

func waitTurnAllocate(ctx context.Context, account string) error {
	gap := allocateMinGap
	if hasVKUserAccessToken() {
		gap = allocateAccountGap
	}
	processAllocateGate.mu.Lock()
	processAllocateGate.gap = gap
	processAllocateGate.mu.Unlock()
	return processAllocateGate.Wait(ctx, account)
}

type allocateGate struct {
	slot       chan struct{}
	mu         sync.Mutex
	last       time.Time
	gap        time.Duration
	quotaUntil map[string]time.Time
}

func newAllocateGate() *allocateGate {
	return &allocateGate{
		slot:       make(chan struct{}, 1),
		gap:        allocateMinGap,
		quotaUntil: map[string]time.Time{},
	}
}

func shortTurnUser(user string) string {
	if len(user) <= 4 {
		return user
	}
	return user[:4]
}

func quotaKey(account string) string {
	if account == "" {
		return "*"
	}
	return account
}

func (g *allocateGate) pauseForQuota(account string, now time.Time, cooldown time.Duration) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	key := quotaKey(account)
	until := g.quotaUntil[key]
	first := !now.Before(until)
	if next := now.Add(cooldown); next.After(until) {
		g.quotaUntil[key] = next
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

func (g *allocateGate) Wait(ctx context.Context, account string) error {
	if g == nil {
		return nil
	}
	key := quotaKey(account)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		g.mu.Lock()
		quotaWait := g.quotaUntil[key].Sub(time.Now())
		g.mu.Unlock()
		if quotaWait > 0 {
			if err := sleepCtx(ctx, quotaWait); err != nil {
				return err
			}
			continue
		}

		select {
		case <-ctx.Done():
			return ctx.Err()
		case g.slot <- struct{}{}:
		}

		g.mu.Lock()
		now := time.Now()
		quotaWait = g.quotaUntil[key].Sub(now)
		gapWait := g.last.Add(g.gap).Sub(now)
		if quotaWait <= 0 && gapWait <= 0 {
			g.last = now
			g.mu.Unlock()
			<-g.slot
			return nil
		}
		g.mu.Unlock()
		<-g.slot
		if err := sleepCtx(ctx, max(quotaWait, gapWait)); err != nil {
			return err
		}
	}
}
