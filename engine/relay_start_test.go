package main

import (
	"context"
	"errors"
	"reflect"
	"sync"
	"testing"
	"time"
)

func TestIOSMainRampUsesAndroidSizedGroups(t *testing.T) {
	groupSize, _, handshakeCap, writers, _, _ := platformLimits()
	groups := planIOSWorkerGroups([]string{"a", "b", "c", "d"}, "a", 72, groupSize)
	if len(groups) != 8 || groupSize != 9 {
		t.Fatalf("72 workers need 8 groups of 9, got %d groups of %d", len(groups), groupSize)
	}
	perHash := map[string]int{}
	for _, group := range groups {
		perHash[group.hash] += group.size
	}
	for _, hash := range []string{"a", "b", "c", "d"} {
		if perHash[hash] != 18 {
			t.Fatalf("hash %s has %d workers, want 18: %v", hash, perHash[hash], perHash)
		}
	}
	if handshakeCap < groupSize || writers < 4 {
		t.Fatalf("handshake=%d writers=%d constrain the worker ramp", handshakeCap, writers)
	}
	bootstrap := planIOSWorkerGroups([]string{"a"}, "a", 3, groupSize)
	if len(bootstrap) != 1 || bootstrap[0].size != 3 {
		t.Fatalf("bootstrap must stay at 3 workers: %+v", bootstrap)
	}
}

func TestIOSWorkerPlanRespectsGlobalAndPerHashLimits(t *testing.T) {
	groupSize, _, _, _, _, _ := platformLimits()
	for _, tc := range []struct {
		hashes     []string
		requested  int
		want       int
		wantHashes int
	}{
		{[]string{"a", "b", "c", "d"}, 72, 72, 4},
		{[]string{"a", "b", "c", "d"}, 108, 108, 4},
		{[]string{"a", "b"}, 63, 54, 2},
		{[]string{"a"}, 63, 27, 1},
		{[]string{"a"}, 3, 3, 1},
		{[]string{"a", "b"}, 7, 7, 1},
		// Six VK Teams slots, as on Android: 63 by default, all six used.
		{[]string{"a", "b", "c", "d", "e", "f"}, 63, 63, 6},
		{[]string{"a", "b", "c", "d", "e", "f"}, 108, 108, 6},
		{[]string{"a", "b", "c", "d", "e"}, 63, 63, 5},
		// The slot count is capped at six: the extra hashes are never planned.
		{[]string{"a", "b", "c", "d", "e", "f", "g", "h"}, 63, 63, 6},
		// A request above what the slots can carry is cut, and must not hang.
		{[]string{"a"}, 500, 27, 1},
		{[]string{"a", "b"}, 108, 54, 2},
	} {
		first := tc.hashes[len(tc.hashes)-1]
		groups := planIOSWorkerGroups(tc.hashes, first, tc.requested, groupSize)
		if len(groups) == 0 || groups[0].hash != first {
			t.Fatal("ramp must start with the relay that returned GETCONF")
		}
		total := 0
		counts := map[string]int{}
		for _, group := range groups {
			if group.size < 1 || group.size > groupSize || group.firstID != total+1 {
				t.Fatalf("invalid group layout: %+v", group)
			}
			total += group.size
			counts[group.hash] += group.size
			if counts[group.hash] > 27 {
				t.Fatalf("hash assigned over 27 workers: %v", counts)
			}
		}
		if total != tc.want || len(counts) != tc.wantHashes {
			t.Fatalf("got %d workers across %d hashes, want %d across %d", total, len(counts), tc.want, tc.wantHashes)
		}
	}
}

func TestIOSRelayUsesNextHashAfterEarlyFailure(t *testing.T) {
	var attempted []string
	got, err := tryIOSRelayHashes(context.Background(), []string{"dead", "working", "unused"}, func(_ context.Context, hash string, budget time.Duration) (string, error) {
		attempted = append(attempted, hash)
		if hash == "dead" {
			if budget >= 15*time.Second {
				t.Fatalf("first hash delayed failover by %s", budget)
			}
			return "", errors.New("workers exited before config")
		}
		if budget != 15*time.Second {
			t.Fatalf("reserve hash lost its full budget: %s", budget)
		}
		return "valid config", nil
	})
	if err != nil || got != "valid config" || !reflect.DeepEqual(attempted, []string{"dead", "working"}) {
		t.Fatalf("got %q %v, attempted %v", got, err, attempted)
	}
}

func TestIOSRelayKeepsSlowPrimaryAsLastResort(t *testing.T) {
	var tried []string
	got, err := tryIOSRelayHashes(context.Background(), []string{"slow", "dead"}, func(_ context.Context, hash string, budget time.Duration) (string, error) {
		tried = append(tried, hash)
		switch len(tried) {
		case 1:
			return "", errIOSRelayConfigTimeout
		case 2:
			return "", errors.New("reserve unavailable")
		default:
			if budget != 15*time.Second {
				t.Fatalf("slow relay fallback budget %s", budget)
			}
			return "valid config", nil
		}
	})
	if err != nil || got != "valid config" || !reflect.DeepEqual(tried, []string{"slow", "dead", "slow"}) {
		t.Fatalf("got %q %v, attempted %v", got, err, tried)
	}
}

func TestIOSRelayCanStartOnFourthHash(t *testing.T) {
	var elapsed time.Duration
	value, err := tryIOSRelayHashes(context.Background(), []string{"a", "b", "c", "d"}, func(_ context.Context, hash string, budget time.Duration) (string, error) {
		elapsed += budget
		if hash == "d" {
			return hash, nil
		}
		return "", errIOSRelayConfigTimeout
	})
	if err != nil || value != "d" || elapsed > 38*time.Second {
		t.Fatalf("got %q, %v, total budget %s", value, err, elapsed)
	}
}

func TestIOSRelayOneHashKeepsBootstrapBudget(t *testing.T) {
	_, err := tryIOSRelayHashes(context.Background(), []string{"only"}, func(_ context.Context, _ string, budget time.Duration) (string, error) {
		if budget != 30*time.Second {
			t.Fatalf("single relay startup budget changed to %s", budget)
		}
		return "valid config", nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestIOSRelayDoesNotRetryAfterCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	calls := 0
	_, err := tryIOSRelayHashes(ctx, []string{"first", "second"}, func(_ context.Context, _ string, _ time.Duration) (string, error) {
		calls++
		cancel()
		return "", errors.New("workers cancelled")
	})
	if calls != 1 || !errors.Is(err, context.Canceled) {
		t.Fatalf("got %d attempts, %v", calls, err)
	}
}

func TestIOSLaunchStartsGroupsTogetherWithoutWaitingForReadiness(t *testing.T) {
	groups := planIOSWorkerGroups([]string{"a", "b", "c", "d", "e", "f"}, "f", 63, 9)
	var started []int
	var mu sync.Mutex
	began := time.Now()
	left := launchIOSWorkerGroups(context.Background(), len(groups), 1,
		func() int64 { return 1 << 30 },
		func(index int) { mu.Lock(); started = append(started, index); mu.Unlock() },
		nil)
	elapsed := time.Since(began)
	if left != len(groups)-1 {
		t.Fatalf("started %d groups after the first, want %d", left, len(groups)-1)
	}
	if elapsed > time.Duration(len(groups))*iosGroupStep+300*time.Millisecond {
		t.Fatalf("launch took %v: a group was waited for instead of started", elapsed)
	}
	mu.Lock()
	defer mu.Unlock()
	for i, index := range started {
		if index != i+1 {
			t.Fatalf("groups out of order: %v", started)
		}
	}
}

func TestIOSLaunchStopsAtTheMemoryReserve(t *testing.T) {
	var started int
	stoppedAt := -1
	left := launchIOSWorkerGroups(context.Background(), 7, 1,
		func() int64 {
			if started >= 3 {
				return 1 << 20
			}
			return 1 << 30
		},
		func(int) { started++ },
		func(index int) { stoppedAt = index })
	if left != 3 || started != 3 {
		t.Fatalf("started %d groups, want 3 (memory floor)", left)
	}
	if stoppedAt != 4 {
		t.Fatalf("memory stop reported at group %d, want 4", stoppedAt)
	}
}

func TestIOSLaunchStopsOnCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	started := 0
	left := launchIOSWorkerGroups(ctx, 7, 1,
		func() int64 { return 1 << 30 },
		func(int) {
			started++
			if started == 2 {
				cancel()
			}
		}, nil)
	if left != 2 {
		t.Fatalf("started %d groups after cancel, want 2", left)
	}
}
