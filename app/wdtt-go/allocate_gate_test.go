package main

import (
	"context"
	"errors"
	"net"
	"testing"
	"testing/synctest"
	"time"

	"github.com/pion/stun/v3"
)

func acceptAllocation() (net.PacketConn, error) { return nil, nil }

func rejectAllocationForQuota() (net.PacketConn, error) {
	return nil, &stun.TurnError{ErrorCodeAttr: stun.ErrorCodeAttribute{Code: stun.CodeAllocQuotaReached}}
}

func TestQuotaPausesAllocatesAcrossWorkers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newAllocateGate(&allocatePacing{})
		start := time.Now()
		if allocateQuotaCooldown < time.Minute {
			t.Fatal("TURN 486 cooldown must be at least one minute")
		}
		if !g.pauseForQuota(start) || g.pauseForQuota(start.Add(time.Second)) {
			t.Fatal("only the first rejection should start a visible quota pause")
		}
		if _, err := g.allocate(context.Background(), 0, true, nil, acceptAllocation); err != nil {
			t.Fatal(err)
		}
		if elapsed := time.Since(start); elapsed != allocateQuotaCooldown+time.Second {
			t.Fatalf("the next allocation must honor the most recent rejection, waited %s", elapsed)
		}
	})
}

func TestQuotaRecoveryWaitIsBounded(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newAllocateGate(&allocatePacing{})
		g.pauseForQuota(time.Now())
		firstStarted := make(chan struct{})
		finishFirst := make(chan struct{})
		defer close(finishFirst)
		go func() {
			_, _ = g.allocate(context.Background(), 0, true, nil, func() (net.PacketConn, error) {
				close(firstStarted)
				<-finishFirst
				return nil, nil
			})
		}()
		<-firstStarted
		start := time.Now()
		if _, err := g.allocate(context.Background(), 0, true, nil, acceptAllocation); err != nil {
			t.Fatal(err)
		}
		if elapsed := time.Since(start); elapsed != allocateRecoveryWait {
			t.Fatalf("a slow first request must release the queue in %s, waited %s", allocateRecoveryWait, elapsed)
		}
	})
}

func TestRepeatedQuotaAtRecoveryPausesQueueAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newAllocateGate(&allocatePacing{})
		start := time.Now()
		for range 2 {
			if _, err := g.allocate(context.Background(), 0, true, nil, rejectAllocationForQuota); !isTurnQuotaError(err) {
				t.Fatalf("expected 486, got %v", err)
			}
		}
		if _, err := g.allocate(context.Background(), 0, true, nil, acceptAllocation); err != nil {
			t.Fatal(err)
		}
		if elapsed := time.Since(start); elapsed != 2*allocateQuotaCooldown {
			t.Fatalf("each rejection must renew the pause, waited %s", elapsed)
		}
	})
}

func TestQuotaRecoveryDrains72WaitingAllocations(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const workers = 72
		g := newAllocateGate(&allocatePacing{})
		start := time.Now()
		g.pauseForQuota(start)
		requestTimes := make(chan time.Time, workers)
		for range workers {
			go func() {
				_, _ = g.allocate(context.Background(), allocateMinGap, true, nil, func() (net.PacketConn, error) {
					requestTimes <- time.Now()
					return nil, nil
				})
			}()
		}
		for index := range workers {
			want := allocateQuotaCooldown + time.Duration(index)*allocateMinGap
			if elapsed := (<-requestTimes).Sub(start); elapsed != want {
				t.Fatalf("Allocate %d sent after %s, want %s", index+1, elapsed, want)
			}
		}
	})
}

func TestAllocateGateSpacesSecondCall(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newAllocateGate(&allocatePacing{})
		gap := 40 * time.Millisecond
		start := time.Now()
		for range 2 {
			if _, err := g.allocate(context.Background(), gap, true, nil, acceptAllocation); err != nil {
				t.Fatal(err)
			}
		}
		if elapsed := time.Since(start); elapsed != gap {
			t.Fatalf("second Allocate must wait the gap, elapsed %v", elapsed)
		}
	})
}

func TestAllocateTURNUsesProcessGate(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		savedGate := processAllocateGate
		processAllocateGate = newAllocateScheduler()
		defer func() { processAllocateGate = savedGate }()
		start := time.Now()
		for _, server := range []string{"127.0.0.1:3478", "127.0.0.2:3478"} {
			if _, err := allocateTURN(context.Background(), server, true, nil, acceptAllocation); err != nil {
				t.Fatal(err)
			}
		}
		if time.Since(start) < allocateMinGap {
			t.Fatal("process-wide Allocate gate must space new requests")
		}
	})
}

func TestAllocateGateCancel(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := newAllocateGate(&allocatePacing{})
		g.pauseForQuota(time.Now())
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
		defer cancel()
		_, err := g.allocate(ctx, 0, true, nil, func() (net.PacketConn, error) {
			t.Error("cancelled waiter must not send Allocate")
			return nil, nil
		})
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("cancelled wait must return its context error, got %v", err)
		}
	})
}

func TestAllocateProgressDistinguishesQuotaAndNetworkWait(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		scheduler := newAllocateScheduler()
		limited := scheduler.forServer("limited")
		reachable := scheduler.forServer("reachable")
		_, _ = limited.allocate(context.Background(), 0, true, nil, rejectAllocationForQuota)
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		go func() { _, _ = limited.allocate(ctx, 0, true, nil, acceptAllocation) }()
		go func() {
			_, _ = reachable.allocate(ctx, 0, true, nil, func() (net.PacketConn, error) {
				<-ctx.Done()
				return nil, ctx.Err()
			})
		}()
		synctest.Wait()
		want := allocateProgress{queued: 1, quotaQueued: 1, inFlight: 1, rejected: 1}
		if got := scheduler.progress(time.Now()); got != want {
			t.Fatalf("progress %+v, want %+v", got, want)
		}
		cancel()
		synctest.Wait()
		if got := scheduler.progress(time.Now()); got != (allocateProgress{rejected: 1}) {
			t.Fatalf("canceled workers still counted in progress: %+v", got)
		}
	})
}

func TestAllocateWithAlternateLeavesTheQueueOnQuota(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		gate := newAllocateGate(&allocatePacing{})
		gate.slot <- struct{}{}
		defer func() { <-gate.slot }()
		result := make(chan error, 1)
		go func() {
			_, err := gate.allocate(context.Background(), 0, false, nil, func() (net.PacketConn, error) {
				t.Error("an allocation was sent to the paused server")
				return nil, nil
			})
			result <- err
		}()
		synctest.Wait()
		now := time.Now()
		gate.pauseForQuota(now)
		synctest.Wait()
		select {
		case err := <-result:
			var paused *turnAllocationPause
			if !errors.As(err, &paused) || !paused.until.Equal(now.Add(allocateQuotaCooldown)) {
				t.Fatalf("unexpected pause details: %v", err)
			}
		default:
			t.Fatal("worker cannot try its alternate while queued on a paused server")
		}
	})
}
