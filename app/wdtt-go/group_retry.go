package main

import (
	"errors"
	"math/rand"
	"strings"
	"time"

	"github.com/pion/stun/v3"
)

func shouldStopWorker(errStrLower string, attempt int) bool {
	_ = attempt
	return strings.Contains(errStrLower, "error 29") ||
		strings.Contains(errStrLower, "cannot create socket")
}

func isTurnQuotaError(err error) bool {
	var response *stun.TurnError
	return errors.As(err, &response) && response.ErrorCodeAttr.Code == stun.CodeAllocQuotaReached
}

func shouldRefreshTurnCreds(errStrLower string) bool {
	if strings.Contains(errStrLower, "quota") ||
		strings.Contains(errStrLower, "486") ||
		strings.Contains(errStrLower, "квота") {
		return false
	}
	if strings.Contains(errStrLower, "turn allocate") &&
		strings.Contains(errStrLower, "attribute not found") {
		return true
	}
	return strings.Contains(errStrLower, "turn allocate auth") ||
		strings.Contains(errStrLower, "invalid credential") ||
		strings.Contains(errStrLower, "stale nonce") ||
		strings.Contains(errStrLower, "allocation mismatch") ||
		strings.Contains(errStrLower, "error 508")
}

func sessionRetryDelay(sessErr error) time.Duration {
	if sessErr == nil {
		return time.Duration(5+rand.Intn(11)) * time.Second
	}
	if strings.Contains(sessErr.Error(), "WRAP_AUTH_TIMEOUT") {
		return time.Duration(300+rand.Intn(700)) * time.Millisecond
	}
	return time.Duration(5+rand.Intn(11)) * time.Second
}
