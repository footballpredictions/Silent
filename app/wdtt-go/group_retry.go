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

func sameTURNURLSet(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	seen := make(map[string]int, len(left))
	for _, item := range left {
		seen[item]++
	}
	for _, item := range right {
		seen[item]--
		if seen[item] < 0 {
			return false
		}
	}
	return true
}

// nextHashCredentials moves a quota-blocked group to another hash.
// 27-per-hash is only the old client slider, not a VK quota, so a paused
// grant must not keep the workers on that hash's TURN servers.
func nextHashCredentials(hashCount, cursor int, paused []string, fetch func(int) (*Credentials, error)) (*Credentials, int, bool) {
	if hashCount < 2 || fetch == nil {
		return nil, cursor, false
	}
	for step := 1; step <= hashCount; step++ {
		index := (cursor + step) % hashCount
		creds, err := fetch(index)
		if err != nil || creds == nil || len(creds.TurnURLs) == 0 {
			continue
		}
		if sameTURNURLSet(creds.TurnURLs, paused) {
			continue
		}
		return creds, index, true
	}
	return nil, cursor, false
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
