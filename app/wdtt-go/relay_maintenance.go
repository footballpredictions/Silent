package main

import "time"

// Anchor periodic control traffic to the local process rather than to each
// worker's start time. Keep hosts independent and pace the packets of up to
// 63 workers over less than a second.
var relayMaintenanceEpoch = time.Now()

type relayMaintenanceTicker struct {
	*time.Timer
	interval time.Duration
	workerID int
}

func newRelayMaintenanceTicker(interval time.Duration, workerID int) *relayMaintenanceTicker {
	return &relayMaintenanceTicker{
		Timer:    time.NewTimer(relayMaintenanceDelay(time.Since(relayMaintenanceEpoch), interval, workerID)),
		interval: interval,
		workerID: workerID,
	}
}

// Advance once after receiving from C. Missed slots are skipped after sleep
// or a slow control transaction.
func (t *relayMaintenanceTicker) advance() {
	t.Reset(relayMaintenanceDelay(time.Since(relayMaintenanceEpoch), t.interval, t.workerID))
}

func relayMaintenanceDelay(elapsed, interval time.Duration, workerID int) time.Duration {
	phase := (time.Duration((workerID-1)%63) * 12 * time.Millisecond) % interval
	delay := phase - elapsed%interval
	if delay <= 0 {
		delay += interval
	}
	return delay
}
