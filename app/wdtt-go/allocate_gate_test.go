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
	if !g.pauseForQuota("hash-a", now, allocateQuotaCooldown) ||
		g.pauseForQuota("hash-a", now.Add(time.Second), allocateQuotaCooldown) {
		t.Fatal("only the first rejection should start a visible quota pause")
	}
	if !g.quotaUntil["hash-a"].Equal(now.Add(time.Second + allocateQuotaCooldown)) {
		t.Fatal("cooldown must honor the most recent rejection")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Millisecond)
	err := g.Wait(ctx, "hash-a")
	cancel()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("the limited account must wait out the quota pause, got %v", err)
	}
	if err := g.Wait(context.Background(), "hash-b"); err != nil {
		t.Fatalf("another account must keep allocating, got %v", err)
	}
	g.quotaUntil["hash-a"] = time.Now().Add(-time.Second)
	if err := g.Wait(context.Background(), "hash-a"); err != nil {
		t.Fatalf("Allocate must be allowed when the cooldown expires: %v", err)
	}
}

func TestQuotaPauseDoesNotHoldOtherAccounts(t *testing.T) {
	g := newAllocateGate()
	g.gap = 0
	g.pauseForQuota("hash-a", time.Now(), time.Second)
	started := make(chan struct{})
	go func() {
		close(started)
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		_ = g.Wait(ctx, "hash-a")
	}()
	<-started
	time.Sleep(30 * time.Millisecond)
	start := time.Now()
	if err := g.Wait(context.Background(), "hash-b"); err != nil {
		t.Fatal(err)
	}
	if elapsed := time.Since(start); elapsed > 200*time.Millisecond {
		t.Fatalf("another account waited %s behind the limited account", elapsed)
	}
}

func TestAllocateGateSpacesSecondCall(t *testing.T) {
	g := newAllocateGate()
	g.gap = 40 * time.Millisecond
	start := time.Now()
	if err := g.Wait(context.Background(), "hash-a"); err != nil {
		t.Fatal(err)
	}
	if err := g.Wait(context.Background(), "hash-a"); err != nil {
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
	if err := waitTurnAllocate(context.Background(), "hash-a"); err != nil {
		t.Fatal(err)
	}
	if err := waitTurnAllocate(context.Background(), "hash-a"); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < allocateMinGap {
		t.Fatal("process-wide Allocate gate must serialize workers")
	}
}

func TestAllocateGateCancel(t *testing.T) {
	g := newAllocateGate()
	g.gap = time.Second
	if err := g.Wait(context.Background(), "hash-a"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := g.Wait(ctx, "hash-a"); err == nil {
		t.Fatal("cancelled wait must return error")
	}
}
