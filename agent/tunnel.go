//go:build linux

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
)

func (a *Agent) interrupt() {
	a.mu.RLock()
	cancel := a.cancel
	a.mu.RUnlock()
	if cancel != nil {
		cancel()
	}
}
func (a *Agent) disconnect() error {
	// Tell the hive while the tunnel route still exists. A dead tunnel must not
	// walk public cells: they do not answer from this network.
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	a.mu.RLock()
	was := a.connected
	fp := a.cfg.Fingerprint
	a.mu.RUnlock()
	if was && a.tunnelReady() {
		note, noteCancel := context.WithTimeout(ctx, 2*time.Second)
		_, _ = a.callBases(note, []string{tunnelAPI}, "POST", "/api/vpn/disconnect", map[string]string{"device_fingerprint": fp})
		noteCancel()
	}
	netErr := a.network(ctx, "down")
	a.stopDNS()
	// Client DNS caches outlive a reconnect/server switch. Keep the addresses
	// for the current policy and restore them before redirecting LAN again.
	if a.stopTunnel != nil {
		a.stopTunnel()
		a.stopTunnel = nil
	}
	a.mu.Lock()
	a.connected = false
	a.bootstrapHeld = false
	a.upstream = nil
	a.cfg.Reconnect = false
	a.mu.Unlock()
	persistErr := a.persist()
	return errors.Join(netErr, persistErr)
}

func (a *Agent) connect(parent context.Context) (err error) {
	a.op.Lock()
	defer a.op.Unlock()
	if a.isConnected() {
		return nil
	}
	if updateBusy(a.path) {
		return fmt.Errorf("Дождитесь завершения обновления")
	}
	stage := "Проверка настроек сети"
	a.logMu.Lock()
	a.logLines = nil
	a.logMu.Unlock()
	a.panelLog("Начало подключения, Keenetic " + version)
	ctx, cancel := context.WithTimeout(parent, 180*time.Second)
	a.mu.Lock()
	a.cancel = cancel
	a.mu.Unlock()
	defer func() {
		cancel()
		a.mu.Lock()
		a.cancel = nil
		a.mu.Unlock()
		if err != nil {
			err = a.connectionFailure(stage, err)
			if cleanupErr := a.disconnect(); cleanupErr != nil {
				a.panelLog("Ошибка очистки сети — " + diagnosticReason(cleanupErr))
			}
		}
	}()
	if err = a.network(ctx, "check"); err != nil {
		return err
	}
	stage = "Очистка прежних правил"
	if err = a.network(ctx, "down"); err != nil {
		return err
	}
	stage = "Регистрация устройства"
	a.refreshPolicy(ctx)
	// One short public try. If the hive does not answer, the temporary tunnel
	// carries register. Do not walk every cell at 8s each.
	var raw json.RawMessage
	if cached, ok := a.readCachedConfig(); ok {
		raw = cached
		err = nil
	} else {
		probe, probeCancel := context.WithTimeout(ctx, 8*time.Second)
		_, err = a.call(probe, "GET", "/api/users/me", nil)
		var ae *apiError
		if errors.As(err, &ae) && ae.Code == 401 {
			probeCancel()
			if err = a.refresh(ctx); err != nil {
				return err
			}
			raw, err = a.call(ctx, "POST", "/api/vpn/device/register", a.deviceBody())
		} else if err == nil {
			raw, err = a.call(probe, "POST", "/api/vpn/device/register", a.deviceBody())
			probeCancel()
		} else {
			probeCancel()
			if ae != nil {
				return err
			}
		}
		if err != nil {
			if _, ok := err.(*apiError); ok {
				return err
			}
			stage = "Регистрация через временный канал"
			raw, err = a.registerViaBootstrap(ctx)
			if err != nil {
				return err
			}
		}
	}
	var cfg struct {
		Password string   `json:"wdtt_password"`
		Hashes   []string `json:"vk_hashes"`
		IP       string   `json:"server_ip"`
		Port     int      `json:"server_port"`
		ID       string   `json:"device_id"`
		Streams  int      `json:"stream_count"`
		DNS      string   `json:"wg_dns"`
		MTU      int      `json:"wg_mtu"`
	}
	stage = "Проверка настроек от сервера"
	if err = json.Unmarshal(raw, &cfg); err != nil {
		return err
	}
	if cfg.Password == "" || net.ParseIP(cfg.IP).To4() == nil || cfg.Port < 1 || cfg.Port > 65535 || cfg.ID == "" {
		return errors.New("Сервер вернул неполные настройки транспорта")
	}
	var stopBootstrap func()
	a.mu.Lock()
	a.cfg.DeviceID = cfg.ID
	if a.bootstrapHeld {
		stopBootstrap = a.stopTunnel
		a.stopTunnel = nil
		a.bootstrapHeld = false
	}
	a.mu.Unlock()
	if stopBootstrap != nil {
		stopBootstrap()
	}
	token, calls := a.storedAccount()
	hashes, mode, extra := accountPlan(token, calls, true)
	a.panelLog(fmt.Sprintf("основной канал workers=%d hashes=%d", mainWorkers, strings.Count(hashes, ",")+1))
	stage = "Запуск основного транспорта"
	wc, done, err := a.startTransport(ctx, net.JoinHostPort(cfg.IP, fmt.Sprint(cfg.Port)), hashes, cfg.Password, cfg.ID, mainWorkers, cfg.MTU, mode, extra)
	if err != nil {
		return err
	}
	stage = "Настройка основного туннеля"
	a.panelLog(fmt.Sprintf("MTU канала %d", wc.MTU))
	if err = a.bringWG(ctx, wc, done); err != nil {
		return err
	}
	a.panelLog("Туннель ответил")
	a.mu.RLock()
	preset, custom := a.cfg.DNSPreset, a.cfg.DNSCustom
	a.mu.RUnlock()
	dnsText := wc.DNS
	if dnsText == "" {
		dnsText = cfg.DNS
	}
	if dnsText == "" {
		dnsText = "1.1.1.1,1.0.0.1"
	}
	if preset == "custom" {
		dnsText = custom
	}
	stage = "Проверка адресов DNS"
	upstream, err := dnsAddresses(dnsText)
	if err != nil {
		return err
	}
	a.mu.Lock()
	a.upstream = upstream
	a.wgAddress = strings.Split(wc.Address, "/")[0]
	a.mu.Unlock()
	stage = "Запуск DNS на порту 15353"
	a.panelLog(stage)
	if err = a.startDNS(); err != nil {
		if strings.HasPrefix(err.Error(), "DNS UDP:") {
			stage = "Запуск DNS UDP на порту 15353"
		}
		if strings.HasPrefix(err.Error(), "DNS TCP:") {
			stage = "Запуск DNS TCP на порту 15353"
		}
		return err
	}
	stage = "Подтверждение сессии через API"
	a.panelLog(stage)
	if _, err = a.callBases(ctx, []string{tunnelAPI}, "POST", "/api/vpn/connect", map[string]string{"device_fingerprint": a.cfg.Fingerprint, "device_type": "pc"}); err != nil {
		return err
	}
	stage = "Применение правил LAN и DNS"
	a.panelLog(stage)
	if err = a.network(ctx, "up"); err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	a.mu.Lock()
	a.connected = true
	a.cfg.Reconnect = true
	a.mu.Unlock()
	stage = "Сохранение настроек подключения"
	a.panelLog(stage)
	if err = a.persist(); err != nil {
		return err
	}
	a.panelLog("Подключено")
	return nil
}

func (a *Agent) startTransport(ctx context.Context, peer, hashes, password, deviceID string, workers, recommendedMTU int, mode string, extraEnv []string) (wgConfig, <-chan error, error) {
	turnPath := filepath.Join(filepath.Dir(a.path), "wg-turn.conf")
	_ = os.Remove(turnPath)
	proc := exec.Command(filepath.Join(a.root, "spass"), spassArgsMode(peer, hashes, password, deviceID, workers, mode)...)
	proc.Dir = filepath.Dir(a.path)
	proc.Env = transportEnv(workers, extraEnv)
	diag := newTransportLog(workers, a.panelLog)
	proc.Stdout, proc.Stderr = diag, diag
	if err := proc.Start(); err != nil {
		return wgConfig{}, nil, err
	}
	done := make(chan error, 1)
	go func() {
		err := proc.Wait()
		diag.flushRetries()
		done <- err
	}()
	a.stopTunnel = func() {
		_ = proc.Process.Kill()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		_ = os.Remove(turnPath)
	}
	var wc wgConfig
	for {
		if text, e := os.ReadFile(turnPath); e == nil {
			wc, e = parseWG(string(text))
			if e == nil {
				wc.MTU = profileMTU(recommendedMTU, wc.MTU)
				return wc, done, nil
			}
		}
		select {
		case e := <-done:
			a.stopTunnel()
			a.stopTunnel = nil
			return wgConfig{}, nil, fmt.Errorf("Транспорт завершился до готовности: %v", e)
		case <-ctx.Done():
			a.stopTunnel()
			a.stopTunnel = nil
			return wgConfig{}, nil, ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func (a *Agent) bringWG(ctx context.Context, wc wgConfig, done <-chan error) error {
	a.client.CloseIdleConnections()
	native, err := tun.CreateTUN(iface, wc.MTU)
	if err != nil {
		return a.connectionFailure("Создание интерфейса TUN", err)
	}
	wg := device.NewDevice(native, conn.NewDefaultBind(), device.NewLogger(device.LogLevelSilent, ""))
	stopTransport := a.stopTunnel
	a.stopTunnel = func() { wg.Close(); stopTransport() }
	if err = wg.IpcSet(wc.IPC); err != nil {
		return a.connectionFailure("Применение настроек туннеля", err)
	}
	if err = wg.Up(); err != nil {
		return a.connectionFailure("Запуск интерфейса", err)
	}
	if err = a.network(ctx, "prepare", wc.Address, fmt.Sprint(wc.MTU)); err != nil {
		return a.connectionFailure("Настройка интерфейса и маршрутов", err)
	}
	for {
		state, e := wg.IpcGet()
		if e != nil {
			return e
		}
		if handshakeReady(state) {
			break
		}
		select {
		case e := <-done:
			return fmt.Errorf("Транспорт завершился: %v", e)
		case <-ctx.Done():
			return a.connectionFailure("Ожидание ответа туннеля", ctx.Err())
		case <-time.After(time.Second):
		}
	}
	if err = a.network(ctx, "ready"); err != nil {
		return a.connectionFailure("Проверка шлюза туннеля", fmt.Errorf("Шлюз туннеля недоступен: %w", err))
	}
	return nil
}

func (a *Agent) registerViaBootstrap(ctx context.Context) (raw json.RawMessage, err error) {
	a.mu.RLock()
	fp := a.cfg.Fingerprint
	a.mu.RUnlock()
	token, calls := a.storedAccount()
	hashes, mode, extra := accountPlan(token, calls, false)
	wc, done, err := a.startTransport(ctx, bootstrapPeer, hashes, bootstrapPassword, "boot:"+fp, bootstrapWorkers, 1280, mode, extra)
	if err != nil {
		return nil, err
	}
	defer func() {
		if a.stopTunnel != nil {
			a.stopTunnel()
			a.stopTunnel = nil
		}
		down, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_ = a.network(down, "down")
		cancel()
	}()
	if err = a.bringWG(ctx, wc, done); err != nil {
		return nil, err
	}
	return a.callBases(ctx, []string{tunnelAPI}, "POST", "/api/vpn/device/register", a.deviceBody())
}

func (a *Agent) watch(ctx context.Context) {
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if !a.isConnected() {
				failures = 0
				continue
			}
			if updateBusy(a.path) {
				continue
			}
			a.op.Lock()
			if !a.isConnected() {
				a.op.Unlock()
				continue
			}
			restore, cancel := context.WithTimeout(ctx, 15*time.Second)
			stage := "Восстановление правил сети"
			err := a.network(restore, "ensure")
			reset := filepath.Join("/opt/var/run/silent-keenetic", "sets-reset")
			if _, statErr := os.Stat(reset); err == nil && statErr == nil {
				err = a.restoreLearned(restore)
				if err == nil {
					_ = os.Remove(reset)
				}
			}
			cancel()
			if err == nil {
				probe, stop := context.WithTimeout(ctx, 8*time.Second)
				stage = "Проверка API через туннель"
				// Management may fall back to WAN; tunnel health must test the tunnel itself.
				_, err = a.callBases(probe, []string{tunnelAPI}, "GET", "/api/vpn/theme", nil)
				stop()
			}
			if err == nil {
				failures = 0
				refresh, stop := context.WithTimeout(ctx, 20*time.Second)
				a.refreshPolicy(refresh)
				stop()
				a.op.Unlock()
				continue
			}
			failures++
			a.panelLog(fmt.Sprintf("Ошибка проверки %d/3. %s — %s", failures, stage, diagnosticReason(err)))
			if failures < 3 {
				a.op.Unlock()
				continue
			}
			a.panelLog("Отключение после трёх неудачных проверок")
			a.interrupt()
			a.disconnect()
			a.op.Unlock()
			failures = 0
		}
	}
}

func (a *Agent) tunnelReady() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	return a.network(ctx, "api-ready") == nil
}

// raiseBootstrap starts the API-only channel and leaves it up for the login screen.
// The caller already holds a.op.
func (a *Agent) raiseBootstrap() {
	a.mu.RLock()
	connected, held, fp := a.connected, a.bootstrapHeld, a.cfg.Fingerprint
	a.mu.RUnlock()
	if connected || (held && a.apiPathReady()) {
		a.panelLog("временный канал уже включён")
		return
	}
	if held {
		a.stopBootstrap()
	}
	a.panelLog("включается временный канал")
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	token, calls := a.storedAccount()
	hashes, mode, extra := accountPlan(token, calls, false)
	wc, done, err := a.startTransport(ctx, bootstrapPeer, hashes, bootstrapPassword, "boot:"+fp, bootstrapWorkers, 1280, mode, extra)
	if err != nil {
		a.connectionFailure("Запуск временного канала", err)
		return
	}
	if err = a.bringWG(ctx, wc, done); err != nil {
		a.connectionFailure("Подключение временного канала", err)
		a.stopBootstrap()
		return
	}
	probe, stop := context.WithTimeout(ctx, 8*time.Second)
	err = a.probeBootstrapAPI(probe)
	stop()
	if err != nil {
		a.connectionFailure("Доступ к API входа через временный канал", err)
		a.stopBootstrap()
		return
	}
	a.mu.Lock()
	a.bootstrapStale = false
	a.bootstrapHeld = true
	a.mu.Unlock()
	a.panelLog("временный канал включён n=9")
}

// The caller holds a.op, and no main tunnel is active.
func (a *Agent) stopBootstrap() {
	a.mu.Lock()
	a.bootstrapHeld = false
	stop := a.stopTunnel
	a.stopTunnel = nil
	a.mu.Unlock()
	if stop != nil {
		stop()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = a.network(ctx, "down")
}

// raiseAccountChannel restarts the temporary channel after CALL IN changes the token.
func (a *Agent) raiseAccountChannel() {
	a.mu.RLock()
	busy := a.connected || a.connecting
	a.mu.RUnlock()
	if busy {
		return
	}
	a.op.Lock()
	defer a.op.Unlock()
	a.mu.RLock()
	busy = a.connected || a.connecting
	a.mu.RUnlock()
	if busy {
		return
	}
	a.stopBootstrap()
	a.raiseBootstrap()
}
