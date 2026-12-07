package main

import (
	"log"
	"sync/atomic"
	"time"
)

// Stats — atomic.Int64/Int32: на arm32 (armeabi-v7a) int64 после int32 в struct даёт
// «unaligned 64-bit atomic operation» при atomic.AddInt64.
type Stats struct {
	turnLimit            *turnCapacity
	turnSparesReady      chan struct{}
	totalBytesUp         atomic.Int64
	totalBytesDown       atomic.Int64
	activeConnections    atomic.Int32
	allocatedRelays      atomic.Int32
	turnCooldownWaiters  atomic.Int32
	readyGroups          atomic.Int32
	groupsWithAlternates atomic.Int32
}

func NewStats() *Stats {
	return &Stats{}
}

func (s *Stats) AddUp(n int64)   { s.totalBytesUp.Add(n) }
func (s *Stats) AddDown(n int64) { s.totalBytesDown.Add(n) }
func (s *Stats) IncActive()      { s.activeConnections.Add(1) }
func (s *Stats) DecActive()      { s.activeConnections.Add(-1) }

func (s *Stats) RunLoop(shutdown <-chan struct{}, workers, groups int) {
	defer func() {
		if r := recover(); r != nil {
			writeCrashLog("stats.panic", r)
			log.Printf("[FATAL] panic in stats: %v", r)
		}
	}()
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	lastReport := time.Now()
	var lastProgressReport time.Time
	var lastActive int32

	for {
		select {
		case <-shutdown:
			return
		case now := <-ticker.C:
			active := s.activeConnections.Load()
			if active == lastActive && now.Sub(lastReport) < 10*time.Second {
				continue
			}
			lastActive, lastReport = active, now
			up := s.totalBytesUp.Load()
			down := s.totalBytesDown.Load()
			totalMB := float64(up+down) / (1024.0 * 1024.0)

			log.Printf("[СТАТИСТИКА] Активных: %d | Трафик: %.2f МБ", active, totalMB)
			if active < int32(workers) && now.Sub(lastProgressReport) >= 10*time.Second {
				lastProgressReport = now
				progress := processAllocateGate.progress(now)
				waiting := s.turnCooldownWaiters.Load()
				log.Printf("[TURN] Набор · параметры %d/%d групп (резерв у %d) · очередь %d (квота %d) · запросы %d · выделено %d · готово %d/%d · отказы 486 — %d",
					s.readyGroups.Load(), groups, s.groupsWithAlternates.Load(), progress.queued+waiting, progress.quotaQueued+waiting, progress.inFlight,
					s.allocatedRelays.Load(), active, workers, progress.rejected)
			}
		}
	}
}
