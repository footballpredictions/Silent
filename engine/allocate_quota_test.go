package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func hasVKUserAccessToken() bool { return true }

func TestQuotaPauseStaysOnTheTurnServerThatRejected(t *testing.T) {
	now := time.Now()
	if !processAllocateGate.pauseForQuota("203.0.113.10:3478", now, time.Minute) {
		t.Fatal("the first 486 must pause that TURN server")
	}
	sameHost, cancelSame := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancelSame()
	if err := waitTurnAllocate(sameHost, "203.0.113.10:3479"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("another port on the paused TURN server must keep waiting, got %v", err)
	}
	other, cancelOther := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancelOther()
	if err := waitTurnAllocate(other, "198.51.100.8:3478"); err != nil {
		t.Fatalf("a different TURN server must keep allocating, got %v", err)
	}
}
