package main

import (
	"context"
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type Dispatcher struct{ adaptive atomic.Value }
type Stats struct {
	// No spare candidates in this scenario: a nil channel keeps every worker primary.
	turnSparesReady      chan struct{}
	groupsWithAlternates atomic.Int32
	readyGroups          atomic.Int32
}
type allocateGate struct{}
type udpEndpoint struct{ Host, Port string }
type accountGrantBroker struct{}
type accountGrantSet map[string]*accountGrantBroker
type turnCapacityWait struct{ room chan struct{} }

func (*turnCapacityWait) Error() string { return "TURN allocation target reached" }

func sameTURNURLSet(a, b []string) bool           { return len(a) == len(b) }
func nextHashCredentials(int, int, []string, func(int) (*Credentials, error)) (*Credentials, int, bool) {
	return nil, 0, false
}
func (*accountGrantBroker) differentFrom(context.Context, []string) (*Credentials, bool) {
	return nil, false
}

// The shared group asks the set for the broker of its own slot. The fallback is
// off in this scenario, so the set is empty and every group fetches by slot.
func (s accountGrantSet) forSlot(link string) *accountGrantBroker { return s[link] }

var errTurnCredentialsExpired = errors.New("expired TURN credentials")

// The account fallback is off in this scenario: every group fetches by slot.
var accountGrants accountGrantSet

const groupHandoffMs = 0
const workerStaggerMs = 0
const workersPerGroup = 9
const streamsPerCache = 10
const maxSpareTurnWorkersPerGroup = 0

// The shared group now asks for spare candidates and per-server endpoint lists.
// Neither changes the expiry scenario: the fixture keeps every worker primary
// and grants a single TURN address.
func spareTURNWorkersForGroup(int, int, int, int) int               { return 0 }
func turnUDPEndpoints(urls []string, _, _ string) ([]udpEndpoint, error) { return []udpEndpoint{{"127.0.0.1", "3478"}}, nil }
func sleepCtx(ctx context.Context, wait time.Duration) error        { return ctx.Err() }
func getVKAuthMode() string                                         { return "teams" }

func newAllocateGate() allocateGate                                   { return allocateGate{} }
func (allocateGate) Wait(ctx context.Context) error                   { return ctx.Err() }
func safeCloseChan(c chan struct{})                                   { close(c) }
func cloneStringSlice(s []string) []string                            { return append([]string(nil), s...) }
func selectUDPEndpoint([]string, int, string, string) (string, error) { return "udp", nil }
func isTurnQuotaError(error) bool                                     { return false }
func shouldRefreshTurnCreds(string) bool                              { return false }
func shouldStopWorker(string, int) bool                               { return false }
func sessionRetryDelay(error) time.Duration                           { return time.Millisecond }

func acquireGroupCredentials(ctx context.Context, _ int, acquire func(context.Context) (*Credentials, error), _ func()) (*Credentials, error) {
	return acquire(ctx)
}

type fixtureCredentials struct {
	Link        string
	ExpiresAt   time.Time
	ServerAddrs []string
}

type fixtureCache struct {
	mutex sync.RWMutex
	creds fixtureCredentials
}

var cached fixtureCache
var fetches atomic.Int32
var firstRound atomic.Int32
var expireOnce sync.Once
var allocation chan string
var refreshFailed chan struct{}
var woke chan struct{}
var failOnRefresh bool

func getStreamCache(int) *fixtureCache { return &cached }
func (c *fixtureCache) invalidate(int) {
	c.mutex.Lock()
	c.creds = fixtureCredentials{}
	c.mutex.Unlock()
}

// GetCreds hands the expiry over with the credentials, as the shared client does.
func GetCreds(_ context.Context, link string, _ int) (string, string, []string, time.Time, error) {
	sequence := fetches.Add(1)
	if sequence > 1 && failOnRefresh {
		if sequence == 2 {
			close(refreshFailed)
		}
		return "", "", nil, time.Time{}, errors.New("temporary upstream timeout")
	}
	addresses := []string{"turn:127.0.0.1:3478"}
	expires := time.Now().Add(time.Hour)
	cached.mutex.Lock()
	cached.creds = fixtureCredentials{Link: link, ExpiresAt: expires, ServerAddrs: addresses}
	cached.mutex.Unlock()
	if sequence == 1 {
		return "initial", "fixture", addresses, expires, nil
	}
	return "fresh", "fixture", addresses, expires, nil
}

func RunSession(ctx context.Context, _ *TurnParams, _ *net.UDPAddr, _ *Dispatcher, _ string,
	_ bool, _ chan<- string, _ int, credentials *Credentials, _, _ string, _ *Stats) (bool, error) {
	// Each worker successfully starts before the wall-clock jump. On wake the
	// old allocations close. The relay silently drops expired credentials.
	if firstRound.Add(1) <= 3 {
		if firstRound.Load() >= 3 {
			expireOnce.Do(func() {
				cached.mutex.Lock()
				cached.creds.ExpiresAt = time.Now().Add(-time.Minute)
				cached.mutex.Unlock()
				close(woke)
			})
		}
		<-woke
		return false, nil
	}
	select {
	case allocation <- credentials.User:
	case <-ctx.Done():
		return false, ctx.Err()
	}
	if credentials.User == "initial" {
		return false, errors.New("TURN Allocate: transaction timed out")
	}
	<-ctx.Done()
	return false, ctx.Err()
}

func startSleepingGroup(t *testing.T, failRefresh bool) context.Context {
	t.Helper()
	fetches.Store(0)
	firstRound.Store(0)
	expireOnce = sync.Once{}
	woke = make(chan struct{})
	allocation = make(chan string, 64)
	refreshFailed = make(chan struct{})
	failOnRefresh = failRefresh
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	var pause int32
	done := make(chan struct{})
	go func() {
		defer close(done)
		WorkerGroup(ctx, 1, 0, &TurnParams{Hashes: []string{"fixture"}}, nil, nil, "0",
			false, nil, []int{1, 2, 3}, &pause, "device", "fixture", &Stats{}, nil, nil)
	}()
	t.Cleanup(func() { cancel(); <-done })
	return ctx
}

func TestLongSleepReacquiresCredentialsBeforeAnyWorkerAllocates(t *testing.T) {
	ctx := startSleepingGroup(t, false)
	for range 3 {
		select {
		case user := <-allocation:
			if user != "fresh" {
				t.Fatalf("worker retried TURN with the discarded allocation credentials: %s", user)
			}
		case <-ctx.Done():
			t.Fatal("workers did not allocate after wake")
		}
	}
	if got := fetches.Load(); got != 2 {
		t.Fatalf("expected one initial fetch and one shared refresh, got %d", got)
	}
}

func TestExpiredCredentialsAreNotRetriedWhenRefreshFails(t *testing.T) {
	ctx := startSleepingGroup(t, true)
	select {
	case <-refreshFailed:
	case <-ctx.Done():
		t.Fatal("group did not attempt to refresh expired credentials")
	}
	select {
	case user := <-allocation:
		t.Fatalf("worker tried an allocation without a successful refresh: %s", user)
	case <-time.After(50 * time.Millisecond):
	}
	if got := fetches.Load(); got != 2 {
		t.Fatalf("workers bypassed the group refresh cooldown: %d requests", got)
	}
}
