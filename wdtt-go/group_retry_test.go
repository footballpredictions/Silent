package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestShouldNotStopWorkerOnTurnRetransmit(t *testing.T) {
	err := "turn allocate: all retransmissions failed"
	if shouldStopWorker(err, 3) {
		t.Fatal("TURN retransmit must not kill the worker (hive ramp 55/63)")
	}
	if shouldStopWorker(err, 8) {
		t.Fatal("TURN retransmit still retryable after 8 attempts")
	}
}

func TestShouldStopWorkerOnStunDeath(t *testing.T) {
	if !shouldStopWorker("cannot create socket: error 29", 1) {
		t.Fatal("STUN death must stop the worker")
	}
}

func TestWrapAuthTimeoutRetriesFast(t *testing.T) {
	d := sessionRetryDelay(fmt.Errorf("WRAP_AUTH_TIMEOUT: DTLS handshake timeout (повтор)"))
	if d < 300*time.Millisecond || d > time.Second {
		t.Fatalf("WRAP retry want 300-1000ms, got %v", d)
	}
}

func TestOtherSessionErrorRetriesSeconds(t *testing.T) {
	d := sessionRetryDelay(fmt.Errorf("TURN Allocate: timeout"))
	if d < 5*time.Second || d > 16*time.Second {
		t.Fatalf("normal retry want 5-16s, got %v", d)
	}
}

func TestQuotaErrorWaitsHalfMinuteWithoutRefresh(t *testing.T) {
	err := fmt.Errorf("TURN квота: 486 Allocate Quota")
	if !isTurnQuotaError(err) {
		t.Fatal("486 quota must be detected")
	}
	if shouldRefreshTurnCreds(strings.ToLower(err.Error())) {
		t.Fatal("quota must not invalidate TURN creds")
	}
	d := sessionRetryDelay(err)
	if d < 30*time.Second || d > 61*time.Second {
		t.Fatalf("quota wait want 30-61s, got %v", d)
	}
}

func TestWorkerStartDelayStaggersHalfSecond(t *testing.T) {
	setVKUserAccessToken("")
	if workerStartDelay(0) != 0 {
		t.Fatal("first worker starts immediately")
	}
	if workerStartDelay(8) != 4*time.Second {
		t.Fatalf("last worker of group want 4s stagger, got %v", workerStartDelay(8))
	}
}

func TestAccountTokenStartsWorkersQuickly(t *testing.T) {
	setVKUserAccessToken("token")
	t.Cleanup(func() { setVKUserAccessToken("") })
	if workerStartDelay(4) != 400*time.Millisecond {
		t.Fatalf("fifth worker want 400ms, got %v", workerStartDelay(4))
	}
}

func TestFreshTurnLoginDoesNotWaitForTheOldPause(t *testing.T) {
	wait, retryNow := nextQuotaWait(true, credRefreshThrottled, 48*time.Second, 12*time.Second)
	if !retryNow || wait != 0 {
		t.Fatalf("a new TURN login must allocate now, got wait=%v retry=%v", wait, retryNow)
	}
	wait, retryNow = nextQuotaWait(false, credRefreshThrottled, 48*time.Second, 12*time.Second)
	if retryNow || wait != 12*time.Second {
		t.Fatalf("while the next grant is cooling down the worker must not sit out the old 48s pause, got %v", wait)
	}
	wait, retryNow = nextQuotaWait(false, credRefreshSame, 48*time.Second, 0)
	if retryNow || wait != 48*time.Second {
		t.Fatalf("the same paused login still waits out its own pause, got %v", wait)
	}
}

func TestTurnURLsChanged(t *testing.T) {
	if turnURLsChanged([]string{"a"}, []string{"a"}) {
		t.Fatal("same TURN list is not a new grant")
	}
	if !turnURLsChanged([]string{"a"}, []string{"b"}) {
		t.Fatal("a different TURN server must continue without the minute pause")
	}
}

func TestQuotaRotateGapLetsOneWorkerMoveTheSlot(t *testing.T) {
	now := time.Now()
	if !quotaRotateAllowed(time.Time{}, now) {
		t.Fatal("the first quota may move the group to the next slot")
	}
	if quotaRotateAllowed(now.Add(-time.Second), now) {
		t.Fatal("a second worker must not rotate the same group again inside 2s")
	}
	if !quotaRotateAllowed(now.Add(-quotaSlotRotateGap), now) {
		t.Fatal("after the gap the group may try the next slot")
	}
}

func TestQuotaRotatesToNextUrlImmediately(t *testing.T) {
	if quotaRetryDelay(1, 2) != 200*time.Millisecond {
		t.Fatal("first 486 must try the next TURN url at once")
	}
	d := quotaRetryDelay(2, 2)
	if d < 30*time.Second || d > 61*time.Second {
		t.Fatalf("after every url returned 486, want 30-61s, got %v", d)
	}
}
