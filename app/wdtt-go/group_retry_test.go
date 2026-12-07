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

func TestQuotaMovesWorkersToTheNextHash(t *testing.T) {
	paused := []string{"turn:203.0.113.10:3478"}
	fetched := map[int]int{}
	creds, index, ok := nextHashCredentials(4, 0, paused, func(index int) (*Credentials, error) {
		fetched[index]++
		switch index {
		case 1:
			return &Credentials{TurnURLs: paused}, nil
		case 2:
			return nil, fmt.Errorf("хеш временно недоступен")
		case 3:
			return &Credentials{TurnURLs: []string{"turn:198.51.100.8:3478"}}, nil
		default:
			return &Credentials{TurnURLs: paused}, nil
		}
	})
	if !ok || index != 3 || len(creds.TurnURLs) != 1 || creds.TurnURLs[0] != "turn:198.51.100.8:3478" {
		t.Fatalf("quota should leave the paused hash, got ok=%v index=%d creds=%v", ok, index, creds)
	}
	if fetched[0] != 0 || fetched[1] != 1 || fetched[2] != 1 || fetched[3] != 1 {
		t.Fatalf("tried the wrong hashes: %v", fetched)
	}
}

func TestQuotaStaysWhenEveryHashHasTheSameTurnServers(t *testing.T) {
	paused := []string{"turn:203.0.113.10:3478", "turn:203.0.113.11:3478"}
	_, _, ok := nextHashCredentials(4, 2, paused, func(int) (*Credentials, error) {
		return &Credentials{TurnURLs: []string{"turn:203.0.113.11:3478", "turn:203.0.113.10:3478"}}, nil
	})
	if ok {
		t.Fatal("identical TURN grants must not look like a new hash")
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
