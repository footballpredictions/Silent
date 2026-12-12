//go:build linux

package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

func (a *Agent) prepareStart() map[string]any {
	a.prepareMu.Lock()
	defer a.prepareMu.Unlock()
	if a.prepareRunning {
		return a.prepareView
	}
	a.mu.RLock()
	token := a.cfg.Token
	up := a.connected
	a.mu.RUnlock()
	if token == "" && !up {
		a.prepareView = prepareReport("done", false)
		return a.prepareView
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Second)
	a.prepareStop = cancel
	a.prepareRunning = true
	a.prepareView = prepareReport("running", false)
	go a.prepareWorker(ctx)
	return a.prepareView
}

func (a *Agent) prepareWorker(ctx context.Context) {
	a.op.Lock()
	err := a.prepareFetch(ctx)
	a.op.Unlock()
	a.prepareMu.Lock()
	if a.prepareStop != nil {
		a.prepareStop()
		a.prepareStop = nil
	}
	a.prepareRunning = false
	a.prepareView = prepareReport("done", err == nil)
	a.prepareMu.Unlock()
}

func (a *Agent) prepareStatus() map[string]any {
	a.prepareMu.Lock()
	defer a.prepareMu.Unlock()
	if a.prepareView == nil {
		return prepareReport("idle", false)
	}
	return a.prepareView
}

func (a *Agent) prepareCancel() map[string]any {
	a.prepareMu.Lock()
	stop := a.prepareStop
	a.prepareMu.Unlock()
	if stop != nil {
		stop()
	}
	return a.prepareStatus()
}

func (a *Agent) prepareFetch(ctx context.Context) error {
	var raw json.RawMessage
	var err error
	a.mu.RLock()
	connected, held := a.connected, a.bootstrapHeld
	a.mu.RUnlock()
	if (connected || held) && a.apiPathReady() {
		raw, err = a.callBases(ctx, []string{tunnelAPI}, "POST", "/api/vpn/device/register", a.deviceBody())
	} else {
		if held && !connected {
			a.stopBootstrap()
		}
		raw, err = a.registerViaBootstrap(ctx)
	}
	if err != nil {
		return err
	}
	return a.storeTransportConfig(raw)
}

func (a *Agent) configCachePath() string {
	return filepath.Join(filepath.Dir(a.path), "vpn-config.json")
}

func (a *Agent) storeTransportConfig(raw []byte) error {
	if !usableTransportConfig(raw) {
		return os.ErrInvalid
	}
	return os.WriteFile(a.configCachePath(), raw, 0o600)
}

func (a *Agent) readCachedConfig() (json.RawMessage, bool) {
	path := a.configCachePath()
	info, err := os.Stat(path)
	if err != nil || time.Since(info.ModTime()) > 15*time.Minute {
		return nil, false
	}
	raw, err := os.ReadFile(path)
	if err != nil || !usableTransportConfig(raw) {
		return nil, false
	}
	return raw, true
}
