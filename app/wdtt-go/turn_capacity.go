package main

import (
	"context"
	"sync"
	"time"
)

const maxTurnWorkersPerHash = 27
const maxSpareTurnWorkersPerGroup = 2
const primaryTURNStartupBudget = 8 * time.Second

func waitForPrimaryTURN(ctx context.Context, configReady <-chan struct{}) error {
	timer := time.NewTimer(primaryTURNStartupBudget)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-configReady:
		return ctx.Err()
	case <-timer.C:
		return ctx.Err()
	}
}

func spareTURNWorkersForGroup(groupIndex, groups, workersInGroup, hashes int) int {
	hashIndex := groupIndex % hashes
	groupsOnHash := (groups - hashIndex + hashes - 1) / hashes
	earlierSpares := groupIndex / hashes * maxSpareTurnWorkersPerGroup
	return min(maxSpareTurnWorkersPerGroup, max(0, maxTurnWorkersPerHash-groupsOnHash*workersInGroup-earlierSpares))
}

// Each sent Allocate and each live relay occupies one slot. Workers waiting
// for a server cooldown don't occupy slots, so another granted group can help.
type turnCapacity struct {
	mu        sync.Mutex
	available int
	room      chan struct{}
}

func newTurnCapacity(slots int) *turnCapacity {
	return &turnCapacity{available: slots, room: make(chan struct{})}
}

type turnCapacityWait struct {
	room <-chan struct{}
}

func (*turnCapacityWait) Error() string { return "TURN allocation target reached" }

func (c *turnCapacity) reserve() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.available == 0 {
		return &turnCapacityWait{room: c.room}
	}
	c.available--
	return nil
}

func (c *turnCapacity) release() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.available == 0 {
		close(c.room)
		c.room = make(chan struct{})
	}
	c.available++
}
