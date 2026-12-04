package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestQuotaPausesAllocatesAcrossWorkers(t *testing.T) {
	g := newAllocateGate()
	g.gap = 0
	now := time.Now()
	if allocateQuotaCooldown < time.Minute {
		t.Fatal("TURN 486 cooldown must be at least one minute")
	}
	if !g.pauseForQuota(now, allocateQuotaCooldown) ||
		g.pauseForQuota(now.Add(time.Second), allocateQuotaCooldown) {
		t.Fatal("only the first rejection should start a visible quota pause")
	}
	if !g.quotaUntil.Equal(now.Add(time.Second + allocateQuotaCooldown)) {
		t.Fatal("cooldown must honor the most recent rejection")
	}
	for range 2 {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Millisecond)
		err := g.Wait(ctx)
		cancel()
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("other workers must also wait out the quota pause, got %v", err)
		}
	}
	g.quotaUntil = time.Now().Add(-time.Second)
	if err := g.Wait(context.Background()); err != nil {
		t.Fatalf("Allocate must be allowed when the cooldown expires: %v", err)
	}
}

func TestAllocateGateSpacesSecondCall(t *testing.T) {
	g := newAllocateGate()
	g.gap = 40 * time.Millisecond
	start := time.Now()
	if err := g.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := g.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	if elapsed < 40*time.Millisecond {
		t.Fatalf("second Allocate must wait the gap, elapsed %v", elapsed)
	}
}

func TestWaitTurnAllocateUsesProcessGate(t *testing.T) {
	processAllocateGate = newAllocateGate()
	start := time.Now()
	if err := waitTurnAllocate(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := waitTurnAllocate(context.Background()); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < allocateMinGap {
		t.Fatal("process-wide Allocate gate must serialize workers")
	}
}

func TestAllocateGateCancel(t *testing.T) {
	g := newAllocateGate()
	g.gap = time.Second
	if err := g.Wait(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := g.Wait(ctx); err == nil {
		t.Fatal("cancelled wait must return error")
	}
}
