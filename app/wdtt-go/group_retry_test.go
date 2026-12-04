package main

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/pion/stun/v3"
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

func TestQuotaErrorDoesNotRefreshCredentials(t *testing.T) {
	response := &stun.TurnError{
		ErrorCodeAttr: stun.ErrorCodeAttribute{Code: stun.CodeAllocQuotaReached},
	}
	err := fmt.Errorf("TURN квота: %w", response)
	if !isTurnQuotaError(err) {
		t.Fatal("486 quota must be detected")
	}
	if shouldRefreshTurnCreds(strings.ToLower(err.Error())) {
		t.Fatal("quota must not invalidate TURN creds")
	}
}

func TestQuotaRequiresAnActualTURNRejection(t *testing.T) {
	if isTurnQuotaError(fmt.Errorf("dial udp [2001:db8::486]:3478: i/o timeout")) {
		t.Fatal("an address containing 486 must not trigger a quota pause")
	}
}
