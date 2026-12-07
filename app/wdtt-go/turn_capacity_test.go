package main

import (
	"context"
	"testing"
	"testing/synctest"
	"time"
)

func TestPrimaryTURNStartupUnblocksOnConfigOrTimeout(t *testing.T) {
	for _, configDelay := range []time.Duration{time.Second, 20 * time.Second} {
		synctest.Test(t, func(t *testing.T) {
			start := time.Now()
			configReady := make(chan struct{})
			timer := time.AfterFunc(configDelay, func() { close(configReady) })
			defer timer.Stop()
			if err := waitForPrimaryTURN(context.Background(), configReady); err != nil {
				t.Fatal(err)
			}
			if got, want := time.Since(start), min(configDelay, primaryTURNStartupBudget); got != want {
				t.Fatalf("next group started after %s, want %s", got, want)
			}
		})
	}
}

func TestSpareTURNPlanRespectsEachHashLimit(t *testing.T) {
	for _, tc := range []struct {
		groups int
		want   [4]int
	}{
		{8, [4]int{22, 22, 22, 22}},
		{11, [4]int{27, 27, 27, 22}},
		{12, [4]int{27, 27, 27, 27}},
	} {
		var got [4]int
		for group := range tc.groups {
			got[group%len(got)] += 9 + spareTURNWorkersForGroup(group, tc.groups, 9, len(got))
		}
		if got != tc.want {
			t.Fatalf("%d groups: TURN candidates per hash %v, want %v", tc.groups, got, tc.want)
		}
	}
}
