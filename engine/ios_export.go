//go:build ios

package main

/*
#include <stdlib.h>
#include <os/proc.h>
typedef void (*packet_cb)(const unsigned char *data, int len);
typedef void (*journal_cb)(const char *message, int level);
static void call_journal(journal_cb cb, const char *message, int level) {
	if (cb != 0) cb(message, level);
}
static void call_output(packet_cb cb, const unsigned char *data, int len) {
	if (cb != 0 && data != 0 && len > 0) {
		cb(data, len);
	}
}
*/
import "C"

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"os"
	"runtime"
	"runtime/debug"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.zx2c4.com/wireguard/conn"
	"golang.zx2c4.com/wireguard/device"
	"golang.zx2c4.com/wireguard/tun"
)

// iOS Network Extension: libclient слушает 127.0.0.1, WireGuard шлёт сюда,
// пакеты utun ходят через wdtt_input / callback. Файл собирается только с -tags ios.

var iosEngineRevision = "development"

//export wdtt_engine_revision
func wdtt_engine_revision() *C.char { return C.CString(iosEngineRevision) }

var (
	engineLifeMu       sync.Mutex
	engineMu           sync.Mutex
	engineCancel       context.CancelFunc
	engineDone         <-chan struct{}
	engineExpand       chan struct{}
	engineDev          *device.Device
	engineAddress      string
	engineTUN          *flowTUN
	outputCb           C.packet_cb
	journalCb          C.journal_cb
	iosPause           int32
	engineError        string
	engineStartTimeout time.Duration
)

//export wdtt_set_start_timeout
func wdtt_set_start_timeout(seconds C.int) {
	engineMu.Lock()
	defer engineMu.Unlock()
	engineStartTimeout = time.Duration(max(0, min(30, int(seconds)))) * time.Second
}

//export wdtt_cancel_start
func wdtt_cancel_start() {
	engineMu.Lock()
	cancel := engineCancel
	engineMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

//export wdtt_network_event
func wdtt_network_event(interfaceChanged C.int) {
	if !iosPathEvents.notify(interfaceChanged != 0) {
		return
	}
	engineMu.Lock()
	dev := engineDev
	engineMu.Unlock()
	if dev == nil {
		return
	}
	go func() {
		engineLifeMu.Lock()
		defer engineLifeMu.Unlock()
		engineMu.Lock()
		current := engineDev == dev
		engineMu.Unlock()
		if !current {
			return
		}
		if err := dev.BindUpdate(); err != nil {
			writeIOSJournal("WireGuard: не удалось обновить UDP-сокет после смены сети", 2)
			return
		}
		dev.SendKeepalivesToPeersWithCurrentKeypair()
		writeIOSJournal("WireGuard: UDP-сокет обновлён · устройство и ключи сохранены", 1)
		// The server can expire transport keys while iOS is suspended. A new
		// socket or a TURN renewal does not invalidate the client's old key.
		// Re-negotiate only ephemeral WG state; keep identity, routes and TUN.
		status, err := dev.IpcGet()
		if err != nil {
			return
		}
		for _, line := range strings.Split(status, "\n") {
			value, ok := strings.CutPrefix(line, "public_key=")
			if !ok {
				continue
			}
			var key device.NoisePublicKey
			if key.FromHex(value) != nil {
				continue
			}
			peer := dev.LookupPeer(key)
			if peer == nil {
				continue
			}
			peer.ExpireCurrentKeypairs()
			if err := peer.SendHandshakeInitiation(false); err != nil {
				writeIOSJournal("WireGuard: не удалось запросить новое рукопожатие после сна", 2)
				continue
			}
			peer.SendKeepalive()
			writeIOSJournal("WireGuard: запрос свежего рукопожатия после сна", 0)
		}
	}()
}

func setEngineErr(msg string) {
	engineMu.Lock()
	engineError = msg
	engineMu.Unlock()
}

//export wdtt_engine_linked
func wdtt_engine_linked() C.int { return 1 }

//export wdtt_last_error
func wdtt_last_error() *C.char {
	engineMu.Lock()
	defer engineMu.Unlock()
	return C.CString(engineError)
}

//export wdtt_set_journal
func wdtt_set_journal(cb C.journal_cb) {
	engineMu.Lock()
	journalCb = cb
	engineMu.Unlock()
}

func writeIOSJournal(message string, level int) {
	engineMu.Lock()
	cb := journalCb
	engineMu.Unlock()
	if cb == nil || message == "" {
		return
	}
	value := C.CString(message)
	defer C.free(unsafe.Pointer(value))
	C.call_journal(cb, value, C.int(level))
}

type iosJournalWriter struct{}

func (iosJournalWriter) Write(p []byte) (int, error) {
	if len(p) <= 4096 {
		message, level := relayJournalEvent(string(p))
		writeIOSJournal(message, level)
	}
	return len(p), nil
}

//export wdtt_set_output
func wdtt_set_output(cb C.packet_cb) {
	engineMu.Lock()
	outputCb = cb
	engineMu.Unlock()
}

//export wdtt_input
func wdtt_input(data *C.uchar, n C.int) {
	if data == nil || n <= 0 || n > 65535 {
		return
	}
	buf := C.GoBytes(unsafe.Pointer(data), n)
	engineMu.Lock()
	t := engineTUN
	engineMu.Unlock()
	if t == nil {
		return
	}
	select {
	case <-t.closed:
		return
	case t.in <- buf:
	default:
	}
}

//export wdtt_set_russian_policy
func wdtt_set_russian_policy(raw *C.char) C.int {
	if raw == nil {
		return 1
	}
	var config russianConfig
	if json.Unmarshal([]byte(C.GoString(raw)), &config) != nil {
		return 1
	}
	engineMu.Lock()
	t := engineTUN
	engineMu.Unlock()
	if t == nil {
		return 1
	}
	t.routeMu.Lock()
	defer t.routeMu.Unlock()
	select {
	case <-t.closed:
		return 1
	default:
	}
	before := t.russian.epoch()
	t.russian.update(config)
	if before != t.russian.epoch() {
		clear(t.routes)
	}
	if config.Enabled && t.direct == nil {
		t.direct = newDirectStack(t.ctx, t.mtu, t.output)
	}
	return 0
}

//export wdtt_stop
func wdtt_stop() {
	engineLifeMu.Lock()
	defer engineLifeMu.Unlock()
	stopIOSEngine()
}

func stopIOSEngine() {
	engineMu.Lock()
	cancel := engineCancel
	done := engineDone
	dev := engineDev
	t := engineTUN
	engineCancel = nil
	engineDone = nil
	engineExpand = nil
	engineDev = nil
	engineAddress = ""
	engineTUN = nil
	engineMu.Unlock()
	if cancel != nil {
		cancel()
	}
	if done != nil {
		<-done
	}
	if dev != nil {
		dev.Close()
	}
	if t != nil {
		_ = t.Close()
	}
	log.SetOutput(io.Discard)
}

//export wdtt_set_vk_user_token
func wdtt_set_vk_user_token(token *C.char) {
	if token == nil {
		setVKUserAccessToken("")
		return
	}
	setVKUserAccessToken(C.GoString(token))
}

// wdtt_set_vk_auth_mode выбирает источник TURN-кредов: "teams" (гость VK
// Teams, основной путь) или "vk-account" (аккаунт VK, запасной). Пусто = teams.
//
//export wdtt_set_vk_auth_mode
func wdtt_set_vk_auth_mode(mode *C.char) {
	requested := strings.ToLower(strings.TrimSpace(C.GoString(mode)))
	switch requested {
	case vkAuthModeAccount:
		setVKAuthMode(vkAuthModeAccount)
	default:
		setVKAuthMode(vkAuthModeTeams)
	}
}

// wdtt_set_teams_cache задаёт каталог для кэша VK Teams-кредов (файл
// teams_creds.json, 0600). Пусто = кэш выключен.
//
//export wdtt_set_teams_cache
func wdtt_set_teams_cache(dir *C.char) {
	setTeamsStoreDir(C.GoString(dir))
}

//export wdtt_start
func wdtt_start(
	serverIP *C.char,
	serverPort C.int,
	hashesCSV *C.char,
	password *C.char,
	deviceID *C.char,
	workers C.int,
	mtu C.int,
	workDir *C.char,
) C.int {
	engineLifeMu.Lock()
	defer engineLifeMu.Unlock()
	stopIOSEngine()
	engineMu.Lock()
	startupTimeout := engineStartTimeout
	engineStartTimeout = 0
	engineMu.Unlock()
	log.SetOutput(iosJournalWriter{})
	setEngineErr("")
	runtime.GOMAXPROCS(min(4, runtime.NumCPU()))
	debug.SetGCPercent(100)
	debug.SetMemoryLimit(24 << 20)
	socketBufSize = 256 << 10

	ip := C.GoString(serverIP)
	pass := C.GoString(password)
	devID := C.GoString(deviceID)
	hashes := ParseHashes(C.GoString(hashesCSV))
	dir := C.GoString(workDir)
	port := int(serverPort)
	if ip == "" || port <= 0 || pass == "" || devID == "" || len(hashes) == 0 {
		setEngineErr("не хватает peer, пароля или хешей")
		return 2
	}
	setupGlobalResolver()
	setAndroidSysDNSServers("")
	SetActiveFingerprint("ios")
	_ = setCaptchaMode("auto")
	// Режим кредов задаёт приложение перед запуском (wdtt_set_vk_auth_mode):
	// teams — основной путь, vk-account — запасной через аккаунт VK.
	if getVKAuthMode() == "" {
		_ = setVKAuthMode(vkAuthModeTeams)
	}
	// Запасной режим (аккаунт VK): каждый звонок аккаунта выдаёт до 15 разных
	// наборов TURN-кредов, воркеры берут следующий набор при квоте 486. Звонков
	// сколько слотов, поэтому основной VPN набирает те же воркеры, что и на
	// VK Teams, а не четверть на одном звонке.
	if vkAccountGrantsEnabled() {
		accountGrants = newAccountGrantBrokers(hashes, fetchLiveAccountGrant)
	}
	// Путь виден в журнале одной строкой: Teams = основной, Звонок = запасной.
	path := "VK Teams"
	if vkAccountGrantsEnabled() {
		path = "ВК Звонок (аккаунт)"
	}
	writeIOSJournal(fmt.Sprintf("[VK] Путь: %s · слотов=%d", path, len(hashes)), 0)
	// Teams не пользуется токеном аккаунта. Строка «не передан» на этом пути
	// выглядела как ошибка, хотя канал поднимается без неё.
	if token := getVKUserAccessToken(); token != "" {
		writeIOSJournal(fmt.Sprintf("[VK] Токен аккаунта передан в туннель, символов=%d", len(token)), 0)
	} else if getVKAuthMode() == vkAuthModeAccount {
		writeIOSJournal("[VK] Токен аккаунта в туннель не передан", 2)
	}

	mode := "Основной"
	requested := int(workers)
	if strings.HasPrefix(devID, "boot:") {
		mode = "Временный"
		requested = min(requested, iosBootstrapWorkers)
	}
	requested = max(1, requested)
	target := min(requested, iosMaxWorkers, min(iosMaxHashes, len(hashes))*iosMaxWorkersPerHash)
	writeIOSJournal(fmt.Sprintf("[%s] %s: слотов=%d, стартовых воркеров=%d, цель=%d (в конфиге: %d)",
		mode, path, len(hashes), min(target, workersPerGroup), target, int(workers)), 0)
	writeIOSJournal(fmt.Sprintf("[КЛИЕНТ] %s %s/%s CPU=%d, параллельно=%d, DTLS=%d, обработчиков=%d",
		runtime.Version(), runtime.GOOS, runtime.GOARCH, runtime.NumCPU(), runtime.GOMAXPROCS(0), cap(handshakeSem), dispatcherWriteLoops), 0)
	if dir != "" {
		_ = os.MkdirAll(dir, 0o700)
		if os.Chdir(dir) == nil {
			_ = os.Remove("wdtt.log")
		}
	}

	wrapKey, err := deriveWrapKey(pass)
	if err != nil {
		setEngineErr(err.Error())
		return 3
	}
	writeIOSJournal("[WRAP] Ключ выведен из пароля, режим RTP AEAD активен", 1)

	peerAddr := net.JoinHostPort(ip, fmt.Sprint(port))
	peer, err := net.ResolveUDPAddr("udp", peerAddr)
	if err != nil {
		setEngineErr(err.Error())
		return 4
	}

	ctx, cancel := context.WithCancel(context.Background())
	engineMu.Lock()
	engineCancel = cancel
	engineMu.Unlock()
	var attempt int
	relay, configErr := tryIOSRelayHashes(ctx, hashes, func(ctx context.Context, hash string, budget time.Duration) (iosRelay, error) {
		if startupTimeout > 0 {
			budget = min(budget, startupTimeout)
		}
		attempt++
		writeIOSJournal(fmt.Sprintf("[РЕТРАНСЛЯТОР #%d] Запрос параметров VK · ожидание до %.0f с", attempt, budget.Seconds()), 0)
		startedAt := time.Now()
		groups := planIOSWorkerGroups(hashes, hash, target, workersPerGroup)
		result, err := startIOSRelay(ctx, peer, groups, wrapKey, devID, pass, budget)
		if err != nil && ctx.Err() == nil {
			writeIOSJournal(fmt.Sprintf("[РЕТРАНСЛЯТОР #%d] %s · %.1f с", attempt, err, time.Since(startedAt).Seconds()), 2)
		} else if err == nil {
			writeIOSJournal(fmt.Sprintf("[КОНФИГ] GETCONF принят · ретранслятор #%d · %.1f с", attempt, time.Since(startedAt).Seconds()), 1)
		}
		return result, err
	})
	if configErr != nil {
		cancel()
		setEngineErr(configErr.Error())
		if errors.Is(configErr, errIOSRelaySocket) {
			return 5
		}
		return 6
	}

	mtuN := int(mtu)
	if mtuN < 1200 {
		mtuN = 1200
	}
	flow := newFlowTUN(mtuN)
	logger := device.NewLogger(device.LogLevelError, "[wg] ")
	wgDev := device.NewDevice(flow, conn.NewStdNetBind(), logger)
	wgDev.DisableSomeRoamingForBrokenMobileSemantics()
	if err := wgDev.IpcSet(relay.config.uapi); err != nil {
		wgDev.Close()
		cancel()
		<-relay.done
		setEngineErr(err.Error())
		return 7
	}
	if err := wgDev.Up(); err != nil {
		wgDev.Close()
		cancel()
		<-relay.done
		setEngineErr(err.Error())
		return 8
	}

	engineMu.Lock()
	engineCancel = cancel
	engineDone = relay.done
	engineExpand = relay.expand
	engineDev = wgDev
	engineAddress = relay.config.address
	engineTUN = flow
	engineMu.Unlock()

	writeIOSJournal("WireGuard UP ✓ (GETCONF)", 1)
	return 0
}

var errIOSRelaySocket = errors.New("Не удалось открыть локальный сокет VPN")

type iosRelay struct {
	config relayWireGuardConfig
	done   <-chan struct{}
	expand chan struct{}
}

func startIOSRelay(parent context.Context, peer *net.UDPAddr, groups []iosWorkerGroup, wrapKey []byte, deviceID, password string, budget time.Duration) (iosRelay, error) {
	localConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		return iosRelay{}, errIOSRelaySocket
	}
	_ = localConn.SetReadBuffer(socketBufSize)
	_ = localConn.SetWriteBuffer(socketBufSize)
	localPort := fmt.Sprint(localConn.LocalAddr().(*net.UDPAddr).Port)
	ctx, cancel := context.WithCancel(parent)
	stopLocal := context.AfterFunc(ctx, func() { _ = localConn.Close() })
	configCh := make(chan string, 1)
	credentialFailure := make(chan error, 1)
	done := make(chan struct{})
	primaryDone := make(chan struct{})
	expand := make(chan struct{}, 1)
	go func() {
		defer close(done)
		defer stopLocal()
		defer cancel()
		defer localConn.Close()
		// The worker group reads these same credentials from cache. Fetch them
		// here so an early failure is distinguishable from GETCONF timing out.
		// The account fallback asks the broker of the group's own call, with the
		// account token: the anonymous path would be refused by VK.
		var probeErr error
		if broker := accountGrants.forSlot(groups[0].hash); broker != nil {
			if creds, ok := broker.differentFrom(ctx, nil); !ok || creds == nil {
				probeErr = errors.New("нет нового набора TURN")
			}
		} else if _, _, _, _, err := GetCreds(ctx, groups[0].hash, 100); err != nil {
			probeErr = err
		}
		if probeErr != nil {
			select {
			case credentialFailure <- iosCredentialError(probeErr):
			case <-ctx.Done():
			}
			return
		}
		stats := NewStats()
		// Общий лимит одновременных Allocate/живых выделений: группа с квотой
		// TURN не держит слот, её добирают воркеры на других серверах.
		if getVKAuthMode() == vkAuthModeTeams || vkAccountGrantsEnabled() {
			total := 0
			for _, group := range groups {
				total += group.size
			}
			stats.turnLimit = newTurnCapacity(total)
		}
		if getVKAuthMode() == vkAuthModeTeams {
			// Креды, на которых ни один воркер не поднялся, не переиспользуем.
			defer dropPendingTeamsStored()
		}
		disp := NewDispatcher(ctx, localConn, stats)
		defer disp.Shutdown()
		last := groups[len(groups)-1]
		go reportIOSWorkers(ctx, disp, stats, last.firstID+last.size-1)

		var pool sync.WaitGroup
		var launched int
		launch := func(index int, ready chan struct{}, done chan struct{}) {
			group := groups[index]
			launched += group.size
			pool.Go(func() {
				if done != nil {
					defer close(done)
				}
				runIOSWorkers(ctx, disp, stats, peer, group, wrapKey, deviceID, password, localPort, configCh, index+1, ready)
			})
		}
		// Only the first group reports that it finished: the relay waits on it
		// when GETCONF never arrives. Later groups are not waited for one by one.
		launch(0, nil, primaryDone)
		if len(groups) > 1 {
			select {
			case <-ctx.Done():
			case <-primaryDone:
			case <-expand:
				// Groups start together a short step apart; the memory
				// reserve is what bounds the ramp. The loop lives in
				// relay_start.go, where it is covered by a test.
				launchIOSWorkerGroups(ctx, len(groups), 1,
					func() int64 { return int64(C.os_proc_available_memory()) },
					func(index int) { launch(index, nil, nil) },
					func(index int) {
						writeIOSJournal(fmt.Sprintf("[КЛИЕНТ] Достигнут резерв памяти iOS · группы после %d не запускаются", index), 0)
					})
				writeIOSJournal(fmt.Sprintf("[КЛИЕНТ] Воркеров направлено в запуск: %d", launched), 0)
			}
		}
		pool.Wait()
	}()
	timer := time.NewTimer(budget)
	defer timer.Stop()
	select {
	case err = <-credentialFailure:
	case raw := <-configCh:
		config, parseErr := parseRelayWireGuardConfig(raw, localPort)
		if parseErr == nil && ctx.Err() == nil {
			return iosRelay{config: config, done: done, expand: expand}, nil
		}
		err = errors.New("Ретранслятор выдал некорректную конфигурацию VPN")
	case <-primaryDone:
		select {
		case raw := <-configCh:
			if config, parseErr := parseRelayWireGuardConfig(raw, localPort); parseErr == nil && ctx.Err() == nil {
				return iosRelay{config: config, done: done, expand: expand}, nil
			}
		default:
		}
		err = errors.New("Ретрансляторы завершились до получения конфигурации VPN")
	case <-done:
		select {
		case err = <-credentialFailure:
		default:
			err = errors.New("Ретрансляторы завершились до получения конфигурации VPN")
		}
	case <-timer.C:
		err = errIOSRelayConfigTimeout
	case <-parent.Done():
		err = parent.Err()
	}
	cancel()
	<-done
	return iosRelay{}, err
}

func reportIOSWorkers(ctx context.Context, disp *Dispatcher, stats *Stats, target int) {
	// Пока идёт набор, progress пишется часто: иначе между стартом и первым
	// отчётом в журнале тишина и непонятно, ждёт ли канал квоту TURN.
	const rampEvery = 2 * time.Second
	const steadyEvery = 10 * time.Second
	ticker := time.NewTicker(rampEvery)
	defer ticker.Stop()
	reports := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			const mb = 1024.0 * 1024.0
			up := float64(stats.totalBytesUp.Load()) / mb
			down := float64(stats.totalBytesDown.Load()) / mb
			active := len(*disp.workers.Load())
			if active < target {
				// То же, что строка «Набор» на Android: очередь, квота, выделено, готово.
				progress := processAllocateGate.progress(time.Now())
				writeIOSJournal(fmt.Sprintf(
					"[TURN] Набор · параметры %d групп · очередь %d (квота %d) · запросы %d · выделено %d · готово %d/%d · отказы 486 — %d",
					stats.readyGroups.Load(), progress.queued, progress.quotaQueued, progress.inFlight,
					stats.allocatedRelays.Load(), active, target, progress.rejected), 0)
				ticker.Reset(rampEvery)
				continue
			}
			// Набор закончен: дальше обычная статистика раз в 10 секунд.
			ticker.Reset(steadyEvery)
			writeIOSJournal(fmt.Sprintf("[СТАТИСТИКА] Активных: %d/%d | Трафик: %.2f МБ (↑ %.2f · ↓ %.2f)",
				active, target, up+down, up, down), 0)
			reports++
			if reports%6 == 0 {
				var memory runtime.MemStats
				runtime.ReadMemStats(&memory)
				writeIOSJournal(fmt.Sprintf("[РЕСУРСЫ] Go heap: %.1f МБ · GC CPU: %.1f%% · задач: %d",
					float64(memory.HeapAlloc)/mb, memory.GCCPUFraction*100, runtime.NumGoroutine()), 0)
			}
		}
	}
}

// describeIOSCredentialError names the step and the codes behind a refused
// credential request, so "the call is unavailable" can be told apart from
// "VK refused access". Only step names and numeric codes are reported: the
// text VK returns is not under our control and the journal can be copied.
func describeIOSCredentialError(err error) string {
	if err == nil {
		return ""
	}
	parts := make([]string, 0, 4)
	var failure *vkCallsFailure
	if errors.As(err, &failure) && failure != nil {
		if failure.Step != "" {
			parts = append(parts, failure.Step)
		}
		if failure.Kind != "" {
			parts = append(parts, string(failure.Kind))
		}
	}
	var callErr *CallUnavailableError
	if errors.As(err, &callErr) && callErr != nil && callErr.Code != 0 {
		parts = append(parts, fmt.Sprintf("код ВК %d", callErr.Code))
	}
	var apiErr *vkCallsVKAPIError
	if errors.As(err, &apiErr) && apiErr != nil && apiErr.Code != 0 {
		parts = append(parts, fmt.Sprintf("код VK %d", apiErr.Code))
	}
	var okErr *vkCallsOKAPIError
	if errors.As(err, &okErr) && okErr != nil && okErr.Code != 0 {
		parts = append(parts, fmt.Sprintf("код OK %d", okErr.Code))
	}
	return strings.Join(parts, " · ")
}

// iosCredentialError turns a refused credential request into the message the
// app shows. The journal gets the step and the code first, because the
// summary below is the same for several different causes.
func iosCredentialError(err error) error {
	if detail := describeIOSCredentialError(err); detail != "" {
		writeIOSJournal("[VK] Отказ получения параметров: "+detail, 2)
	} else {
		// No step and no code: a network or internal failure. The error text
		// can echo a VK response, so it stays out of the copyable journal.
		writeIOSJournal("[VK] Отказ получения параметров: сетевая или внутренняя ошибка", 2)
	}
	if _, unavailable := asCallUnavailableError(err); unavailable {
		return errors.New("VK не подтвердил доступность звонка для ретранслятора")
	}
	if vkCallsIsFlood(err) {
		return errors.New("VK ограничил частоту запросов к ретрансляторам")
	}
	return errors.New("Не удалось получить параметры ретранслятора VK")
}

func runIOSWorkers(
	ctx context.Context,
	disp *Dispatcher,
	stats *Stats,
	peer *net.UDPAddr,
	group iosWorkerGroup,
	wrapKey []byte,
	deviceID, password string,
	localPort string,
	configCh chan<- string,
	groupID int,
	ready chan struct{},
) {
	defer func() {
		if r := recover(); r != nil {
			writeIOSJournal("Группа ретрансляторов завершилась с внутренней ошибкой", 2)
		}
	}()
	tp := &TurnParams{Hashes: []string{group.hash}, WrapKey: wrapKey}
	ids := make([]int, group.size)
	for i := range ids {
		ids[i] = group.firstID + i
	}
	writeIOSJournal(fmt.Sprintf("[ГРУППА #%d] Запуск воркеров %d–%d", groupID, ids[0], ids[len(ids)-1]), 1)
	WorkerGroup(ctx, groupID, 0, tp, peer, disp, localPort,
		true, configCh, ids, &iosPause, deviceID, password, stats, nil, ready)
}

//export wdtt_expand_workers
func wdtt_expand_workers() {
	engineMu.Lock()
	expand := engineExpand
	engineExpand = nil
	engineMu.Unlock()
	if expand != nil {
		expand <- struct{}{}
	}
}

//export wdtt_assigned_address
func wdtt_assigned_address() *C.char {
	engineMu.Lock()
	defer engineMu.Unlock()
	return C.CString(engineAddress)
}

//export wdtt_has_handshake
func wdtt_has_handshake() C.int {
	engineMu.Lock()
	dev := engineDev
	engineMu.Unlock()
	if dev == nil {
		return 0
	}
	status, err := dev.IpcGet()
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(status, "\n") {
		if seconds, ok := strings.CutPrefix(line, "last_handshake_time_sec="); ok && seconds != "" && seconds != "0" {
			return 1
		}
	}
	return 0
}

type russianFlow struct {
	direct  bool
	expires time.Time
}

type flowTUN struct {
	routes      map[flow]russianFlow
	ctx         context.Context
	cancel      context.CancelFunc
	routeMu     sync.RWMutex
	russian     *russianRouter
	direct      *directStack
	mtu         int
	in          chan []byte
	dnsFallback chan []byte
	events      chan tun.Event
	closed      chan struct{}
	once        sync.Once
}

func newFlowTUN(mtu int) *flowTUN {
	ctx, cancel := context.WithCancel(context.Background())
	t := &flowTUN{
		mtu: mtu,
		ctx: ctx, cancel: cancel, russian: newRussianRouter(russianConfig{}),
		routes:      make(map[flow]russianFlow),
		in:          make(chan []byte, 128),
		dnsFallback: make(chan []byte, 32),
		events:      make(chan tun.Event, 2),
		closed:      make(chan struct{}),
	}
	t.events <- tun.EventUp
	return t
}

func (t *flowTUN) File() *os.File           { return nil }
func (t *flowTUN) MTU() (int, error)        { return t.mtu, nil }
func (t *flowTUN) Name() (string, error)    { return "silent", nil }
func (t *flowTUN) Events() <-chan tun.Event { return t.events }
func (t *flowTUN) BatchSize() int           { return 1 }

func (t *flowTUN) Read(bufs [][]byte, sizes []int, offset int) (int, error) {
	for {
		var pkt []byte
		select {
		case <-t.closed:
			return 0, os.ErrClosed
		case pkt = <-t.dnsFallback:
			// This original DNS query already failed on the physical network.
		case pkt = <-t.in:
			if t.russian.handleDNS(t.ctx, pkt, t.output, t.dnsFallback) {
				continue
			}
			if f, dst, ok := packetFlow(pkt); ok && t.russian.enabled() {
				remote, _ := netip.ParseAddrPort(f.Remote)
				if remote.Port() != 53 {
					t.routeMu.Lock()
					h := int(pkt[0]&15) * 4
					if f.Protocol == 6 && len(pkt) > h+13 && pkt[h+13]&0x12 == 2 {
						delete(t.routes, f)
					}
					route, exists := t.routes[f]
					direct := t.russian.direct(dst)
					if exists && time.Now().Before(route.expires) {
						direct = route.direct && !t.russian.mustVPN(dst)
					}
					if len(t.routes) >= 4096 {
						for key, old := range t.routes {
							if time.Now().After(old.expires) {
								delete(t.routes, key)
							}
						}
					}
					if len(t.routes) < 4096 {
						t.routes[f] = russianFlow{direct, time.Now().Add(5 * time.Minute)}
					}
					stack := t.direct
					t.routeMu.Unlock()
					if direct && stack != nil {
						stack.inject(pkt)
						continue
					}
				}
			}
		}
		if len(bufs) == 0 {
			return 0, nil
		}
		n := copy(bufs[0][offset:], pkt)
		if len(sizes) > 0 {
			sizes[0] = n
		}
		return 1, nil
	}
}

func (t *flowTUN) output(packet []byte) error {
	select {
	case <-t.closed:
		return os.ErrClosed
	default:
	}
	engineMu.Lock()
	cb := outputCb
	engineMu.Unlock()
	if cb != nil && len(packet) > 0 {
		C.call_output(cb, (*C.uchar)(unsafe.Pointer(&packet[0])), C.int(len(packet)))
	}
	return nil
}
func (t *flowTUN) Write(bufs [][]byte, offset int) (int, error) {
	for i, buf := range bufs {
		if offset >= len(buf) {
			continue
		}
		packet := buf[offset:]
		t.russian.observe(packet, true)
		if err := t.output(packet); err != nil {
			return i, err
		}
	}
	return len(bufs), nil
}

func (t *flowTUN) Close() error {
	t.once.Do(func() {
		t.cancel()
		close(t.closed)
		close(t.events)
	})
	return nil
}
