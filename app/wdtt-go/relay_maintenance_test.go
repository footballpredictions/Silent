package main

import (
	"testing"
	"time"
)

func TestRelayMaintenanceKeepsStaggeredWorkersWithinOneRadioWindow(t *testing.T) {
	dtlsPhases := make(map[int]time.Duration)
	for _, interval := range []time.Duration{15 * time.Second, 30 * time.Second} {
		workersByPhase := make(map[time.Duration]int)
		for worker := 1; worker <= 63; worker++ {
			start := time.Duration(worker) * 225 * time.Millisecond
			delay := relayMaintenanceDelay(start, interval, worker)
			if delay <= 0 || delay > interval {
				t.Fatalf("worker %d interval %v: next send is %v away", worker, interval, delay)
			}
			first := start + delay
			phase := first % interval
			if phase >= 750*time.Millisecond {
				t.Errorf("worker %d interval %v: send outside the radio window at phase %v", worker, interval, phase)
			}
			if other, exists := workersByPhase[phase]; exists {
				t.Errorf("worker %d interval %v: send overlaps worker %d", worker, interval, other)
			}
			workersByPhase[phase] = worker
			if interval == 15*time.Second {
				dtlsPhases[worker] = phase
			} else if phase != dtlsPhases[worker] {
				t.Errorf("worker %d STUN and DTLS phases do not align", worker)
			}
			if next := relayMaintenanceDelay(first, interval, worker); next != interval {
				t.Errorf("worker %d interval %v: next period is %v", worker, interval, next)
			}
			afterSleep := first + 2*time.Minute + 3*time.Second
			delay = relayMaintenanceDelay(afterSleep, interval, worker)
			if (afterSleep+delay)%interval != phase || delay <= 0 || delay > interval {
				t.Errorf("worker %d interval %v: late send did not return to phase %v", worker, interval, phase)
			}
		}
	}
}
