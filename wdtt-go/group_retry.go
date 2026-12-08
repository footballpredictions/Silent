package main

import (
	"math/rand"
	"strings"
	"time"
)

const workerStagger = 500 * time.Millisecond

func workerStartDelay(index int) time.Duration {
	if index <= 0 {
		return 0
	}
	stagger := workerStagger
	if fastWorkerStart() {
		stagger = 100 * time.Millisecond
	}
	return time.Duration(index) * stagger
}

func fastWorkerStart() bool {
	if hasVKUserAccessToken() {
		return true
	}
	mode := getVKAuthMode()
	return mode == vkAuthModeTeams || mode == vkAuthModeAccount
}

// Слот меняет одна группа, не каждый воркер. Иначе 63 воркера пишут сотни строк квоты.
const quotaSlotRotateGap = 2 * time.Second

func quotaRotateAllowed(last time.Time, now time.Time) bool {
	if last.IsZero() {
		return true
	}
	return now.Sub(last) >= quotaSlotRotateGap
}

// Первый отказ 486 сразу берёт следующий TURN из того же набора.
// Минутная пауза остаётся, когда перебирать больше нечего.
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

func turnURLsChanged(prev, next []string) bool {
	if len(next) == 0 || len(prev) != len(next) {
		return len(next) > 0 && len(prev) != len(next)
	}
	for i := range prev {
		if prev[i] != next[i] {
			return true
		}
	}
	return false
}

type credRefresh int

const (
	credRefreshThrottled credRefresh = iota
	credRefreshSame
	credRefreshChanged
	credRefreshFailed
)

// Пауза 486 принадлежит логину, который её получил.
// Пока группа не может взять следующий набор, ждём только её короткий интервал, не минуту старого логина.
func nextQuotaWait(userChanged bool, refresh credRefresh, pause, cooldownLeft time.Duration) (time.Duration, bool) {
	if userChanged || refresh == credRefreshChanged {
		return 0, true
	}
	if refresh == credRefreshThrottled {
		if cooldownLeft < time.Second {
			cooldownLeft = time.Second
		}
		if cooldownLeft > 15*time.Second {
			cooldownLeft = 15 * time.Second
		}
		return cooldownLeft, false
	}
	if pause < time.Second {
		pause = time.Second
	}
	return pause, false
}

func quotaRetryDelay(attempt, urlCount int) time.Duration {
	if urlCount > 1 && attempt > 0 && attempt < urlCount {
		return 200 * time.Millisecond
	}
	return time.Duration(30+rand.Intn(31)) * time.Second
}

// shouldStopWorker — только смерть STUN/сокета. TURN retransmit на Улье
// во время рампа (55/63) нельзя считать фатальным: 3 таймаута Allocate
// из‑за потери UDP до нового IP раньше снимали всю последнюю группу.
func shouldStopWorker(errStrLower string, attempt int) bool {
	_ = attempt
	return strings.Contains(errStrLower, "error 29") ||
		strings.Contains(errStrLower, "cannot create socket")
}

func isTurnQuotaError(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "quota") ||
		strings.Contains(s, "486") ||
		strings.Contains(s, "квота")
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
	if isTurnQuotaError(sessErr) {
		return time.Duration(30+rand.Intn(31)) * time.Second
	}
	return time.Duration(5+rand.Intn(11)) * time.Second
}
