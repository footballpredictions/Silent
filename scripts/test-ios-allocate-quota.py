"""The pinned iOS engine paused every worker that shared a TURN username."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
import sys


root = Path(__file__).resolve().parents[1]
spec = spec_from_file_location("allocate_quota", root / "scripts/adapt-ios-allocate-quota.py")
adapter = module_from_spec(spec)
spec.loader.exec_module(adapter)

session = """
	if err = waitTurnAllocate(ctx, creds.User); err != nil {
		return false, err
	}
	relay, err := tc.Allocate()
	if err != nil {
		if isTurnQuotaError(err) {
			if processAllocateGate.pauseForQuota(creds.User, time.Now(), allocateQuotaCooldown) {
				log.Printf("[TURN] Канал %s ограничен (486). Он повторит через 60 с, остальные продолжают", shortTurnUser(creds.User))
			}
		}
	}
"""
gate = """package main

import (
	"context"
	"sync"
	"time"
)

func quotaKey(account string) string {
	if account == "" {
		return "*"
	}
	return account
}
"""

adapted_session = adapter.adapt_session(session)
adapted_gate = adapter.adapt_gate(gate)
failures = []
if "waitTurnAllocate(ctx, remoteAddress)" not in adapted_session:
    failures.append("allocate wait still keys off the shared TURN username")
if "pauseForQuota(remoteAddress, time.Now(), allocateQuotaCooldown)" not in adapted_session:
    failures.append("486 pause still keys off the shared TURN username")
if "creds.User" in adapted_session:
    failures.append("username is still the 486 pause key")
if "quotaKey(remoteAddress)" not in adapted_session:
    failures.append("journal does not name the paused TURN server")
if "net.SplitHostPort" not in adapted_gate or '\n\t"net"\n' not in adapted_gate:
    failures.append("quota key does not use the TURN host")
if failures:
    raise SystemExit("\n".join(failures))

current = """
	relay, err := allocateTURN(ctx, remoteAddress, tc.Allocate)
"""
current_gate = """
func (s *allocateScheduler) forServer(host string) *allocateGate {
"""
if adapter.adapt_session(current) != current or adapter.adapt_gate(current_gate) != current_gate:
    raise SystemExit("per-server Android gate must stay unchanged")
