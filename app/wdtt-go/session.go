package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/cbeuw/connutil"
	"github.com/pion/dtls/v3"
	"github.com/pion/dtls/v3/pkg/crypto/selfsign"
	"github.com/pion/logging"
	"github.com/pion/turn/v5"
)

const (
	workerSendBuf       = 2048 // как PC 1.0.154 — Telegram/file bursts
	sessionReadTimeout  = 30 * time.Minute
	readBufSize         = 1600
	allocateCancelGrace = 750 * time.Millisecond
	relayReleaseGrace   = 650 * time.Millisecond
)

func socketBufSizeBytes() int {
	// TV-приставки arm32 (mt5867 и др.): 4 МБ × N сокетов → OOM / kill процесса.
	if runtime.GOOS == "android" && runtime.GOARCH == "arm" {
		return 512 * 1024
	}
	// Как PC Telegram latency: 8 МБ на телефон/arm64.
	return 8 * 1024 * 1024
}

var socketBufSize = socketBufSizeBytes()
var errTurnCredentialsExpired = errors.New("expired TURN credentials")

const (
	keepaliveByte       = 0xFF
	keepaliveInterval   = 15 * time.Second
	accessCheckInterval = 30 * time.Second
)

// Параллельный старт воркеров — лимит одновременных DTLS handshake (ёмкость в platform_init.go).

// NullLoggerFactory подавляет логи pion
type NullLoggerFactory struct{}

func (n *NullLoggerFactory) NewLogger(_ string) logging.LeveledLogger { return &NullLogger{} }

type NullLogger struct{}

func (n *NullLogger) Trace(_ string)                    {}
func (n *NullLogger) Tracef(_ string, _ ...interface{}) {}
func (n *NullLogger) Debug(_ string)                    {}
func (n *NullLogger) Debugf(_ string, _ ...interface{}) {}
func (n *NullLogger) Info(_ string)                     {}
func (n *NullLogger) Infof(_ string, _ ...interface{})  {}
func (n *NullLogger) Warn(_ string)                     {}
func (n *NullLogger) Warnf(_ string, _ ...interface{})  {}
func (n *NullLogger) Error(_ string)                    {}
func (n *NullLogger) Errorf(_ string, _ ...interface{}) {}

// Pion reports failed TURN renewals through its logger. The worker must
// leave the dispatcher and release the allocation so its slot can be reused.
type turnRenewalLogger struct {
	NullLogger
	closeSession func()
}

func (l *turnRenewalLogger) NewLogger(_ string) logging.LeveledLogger { return l }

func (l *turnRenewalLogger) Warnf(format string, _ ...interface{}) {
	switch format {
	case "Failed to refresh allocation: %s", "Failed to refresh permissions: %s":
		l.closeSession()
	}
}

// connectedUDPConn — обёртка для connected UDP socket → PacketConn
type connectedUDPConn struct{ *net.UDPConn }

func (c *connectedUDPConn) WriteTo(p []byte, _ net.Addr) (int, error) { return c.Write(p) }

const (
	dtlsHandshakeTimeout = 30 * time.Second
	dtlsAlternateTimeout = 8 * time.Second
)

var errDTLSRelayTimeout = errors.New("DTLS relay handshake timed out")

func RunSession(
	ctx context.Context,
	tp *TurnParams,
	peer *net.UDPAddr,
	d *Dispatcher,
	localPort string,
	config *configRequest,
	sessionID int,
	creds *Credentials,
	deviceID, password string,
	stats *Stats,
) (bool, error) {
	if len(creds.TurnURLs) == 0 {
		return false, fmt.Errorf("нет TURN URL в учетных данных")
	}
	endpoints, err := orderedTurnUDPEndpoints(creds.TurnURLs, sessionID, tp.Host, tp.Port)
	if err != nil {
		return false, err
	}
	mainTunnel := !strings.HasPrefix(deviceID, "boot:")
	run := func(endpoint udpEndpoint, waitQuota bool) (bool, error) {
		handshakeTimeout := dtlsHandshakeTimeout
		if mainTunnel && len(endpoints) > 1 {
			handshakeTimeout = dtlsAlternateTimeout
		}
		return runSessionOnTurnEndpoint(ctx, tp, peer, d, localPort, config,
			sessionID, creds, deviceID, password, stats, endpoint, waitQuota, handshakeTimeout)
	}
	renew := func(current []udpEndpoint) ([]udpEndpoint, bool) {
		if creds == nil || creds.Renew == nil {
			return nil, false
		}
		next, ok := creds.Renew()
		if !ok || next == nil || len(next.TurnURLs) == 0 {
			return nil, false
		}
		parsed, err := turnUDPEndpoints(next.TurnURLs, tp.Host, tp.Port)
		if err != nil || len(parsed) == 0 || sameTURNEndpoints(parsed, current) {
			return nil, false
		}
		*creds = *next
		endpoints = parsed
		return parsed, true
	}
	return runOnGrantedTURNEndpoints(ctx, endpoints, func() bool { return creds.expired(time.Now()) }, renew, run)
}

func sameTURNEndpoints(left, right []udpEndpoint) bool {
	if len(left) != len(right) {
		return false
	}
	seen := make(map[udpEndpoint]int, len(left))
	for _, endpoint := range left {
		seen[endpoint]++
	}
	for _, endpoint := range right {
		seen[endpoint]--
		if seen[endpoint] < 0 {
			return false
		}
	}
	return true
}

func runOnGrantedTURNEndpoints(ctx context.Context, endpoints []udpEndpoint, expired func() bool, renew func([]udpEndpoint) ([]udpEndpoint, bool), run func(udpEndpoint, bool) (bool, error)) (bool, error) {
	for ctx.Err() == nil {
		var blocked error
		var handshakeFailure error
		for _, endpoint := range endpoints {
			if err := ctx.Err(); err != nil {
				return false, err
			}
			delivered, err := run(endpoint, false)
			if errors.Is(err, errDTLSRelayTimeout) {
				handshakeFailure = err
				continue
			}
			var paused *turnAllocationPause
			if !errors.As(err, &paused) {
				return delivered, err
			}
			blocked = err
		}
		if handshakeFailure != nil {
			return false, handshakeFailure
		}
		if renew != nil {
			if next, ok := renew(endpoints); ok {
				endpoints = next
				continue
			}
		}
		// This grant's servers refused. Skip them now; the per-server gate
		// still blocks a second Allocate until the minute cooldown ends.
		// Набор, который истечёт раньше конца паузы, ждать бессмысленно —
		// группе нужен новый, иначе воркер займёт слот и уйдёт в ожидание впустую.
		if expired != nil && expired() {
			return false, errTurnCredentialsExpired
		}
		return false, blocked
	}
	return false, ctx.Err()
}

func runSessionOnTurnEndpoint(
	ctx context.Context,
	tp *TurnParams,
	peer *net.UDPAddr,
	d *Dispatcher,
	localPort string,
	config *configRequest,
	sessionID int,
	creds *Credentials,
	deviceID, password string,
	stats *Stats,
	endpoint udpEndpoint,
	waitQuota bool,
	handshakeTimeout time.Duration,
) (configDelivered bool, err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[FATAL] panic RunSession #%d: %v", sessionID, r)
			err = fmt.Errorf("session panic: %v", r)
		}
	}()

	var reserved bool
	sessCtx, sessCancel := context.WithCancel(ctx)
	defer sessCancel()
	defer func() {
		if reserved {
			stats.turnLimit.release()
		}
	}()
	turnConn, err := dialUDPTURN(ctx, endpoint)
	if err != nil {
		return false, err
	}
	closeTransport := sync.OnceFunc(func() { _ = turnConn.Close() })
	defer closeTransport()
	turnAddr := net.JoinHostPort(endpoint.Host, endpoint.Port)
	remoteAddress := turnAddr
	if remote, ok := turnConn.(interface{ RemoteAddr() net.Addr }); ok && remote.RemoteAddr() != nil {
		remoteAddress = remote.RemoteAddr().String()
	}
	log.Printf("[СЕССИЯ #%d] TURN UDP (%s)", sessionID, remoteAddress)

	// RequestedAddressFamily
	var addrFamily turn.RequestedAddressFamily
	if peer.IP.To4() != nil {
		addrFamily = turn.RequestedAddressFamilyIPv4
	} else {
		addrFamily = turn.RequestedAddressFamilyIPv6
	}

	// TURN Client (pion/turn/v5) — mobileNet: без netlink (HarmonyOS / Android 11+)
	tc, err := turn.NewClient(&turn.ClientConfig{
		STUNServerAddr:         turnAddr,
		TURNServerAddr:         turnAddr,
		Conn:                   turnConn,
		Username:               creds.User,
		Password:               creds.Pass,
		RequestedAddressFamily: addrFamily,
		LoggerFactory: &turnRenewalLogger{closeSession: sync.OnceFunc(func() {
			if sessCtx.Err() == nil {
				log.Printf("[ВОРКЕР #%d] TURN: продление канала не подтверждено, выполняем переподключение", sessionID)
				sessCancel()
			}
		})},
		Net: mobileNet{},
	})
	if err != nil {
		return false, fmt.Errorf("TURN клиент: %w", err)
	}
	defer tc.Close()

	if err = tc.Listen(); err != nil {
		return false, fmt.Errorf("TURN Listen: %w", err)
	}

	relay, err := allocateTURN(ctx, remoteAddress, waitQuota, func() time.Time {
		return creds.ExpiresAt
	}, func() (net.PacketConn, error) {
		if stats.turnLimit != nil {
			if err := stats.turnLimit.reserve(); err != nil {
				return nil, err
			}
			reserved = true
		}
		// A request already sent to TURN can succeed after cancellation. Keep
		// the socket briefly so we can receive the result and release it.
		finished := make(chan struct{})
		stopAbort := context.AfterFunc(ctx, func() {
			timer := time.NewTimer(allocateCancelGrace)
			defer timer.Stop()
			select {
			case <-finished:
			case <-timer.C:
				closeTransport()
				tc.Close()
			}
		})
		defer close(finished)
		defer stopAbort()
		return tc.Allocate()
	})
	if err != nil {
		if errors.Is(err, errTurnCredentialsExpired) {
			return false, err
		}
		if isTurnQuotaError(err) {
			return false, fmt.Errorf("TURN квота: %w", err)
		}
		if ctx.Err() != nil {
			return false, ctx.Err()
		}
		if isAuthError(err) {
			// В режиме teams сохранённый набор слота бракуем сразу: следующий
			// GetCreds зарегистрирует нового гостя, а не возьмёт тот же из диска.
			if getVKAuthMode() == vkAuthModeTeams {
				dropTeamsCredsOnAuthError(creds.Slot)
				log.Printf("[СЕССИЯ #%d] TURN отклонил Teams-креды (слот %q), запрашиваем новые", sessionID, creds.Slot)
			} else {
				handleAuthError(creds.CacheStreamID)
			}
		}
		return false, fmt.Errorf("TURN Allocate: %w", err)
	}
	stats.allocatedRelays.Add(1)
	if getVKAuthMode() == vkAuthModeTeams {
		teamsMarkReady(teamsSlotID(creds.Slot))
	}
	closeRelay := sync.OnceFunc(func() {
		if relay.Close() == nil {
			// Pion sends the zero-lifetime Refresh asynchronously. Leave its
			// socket and transaction timer alive for retransmissions.
			time.Sleep(relayReleaseGrace)
		}
		stats.allocatedRelays.Add(-1)
	})
	defer closeRelay()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	// Closing the relay sends TURN Refresh(LIFETIME=0) over the live socket.
	stopAllocatedTransport := context.AfterFunc(sessCtx, func() {
		closeRelay()
		tc.Close()
		closeTransport()
	})
	defer stopAllocatedTransport()

	// Reset error count on successful allocation
	getStreamCache(creds.CacheStreamID).errorCount.Store(0)

	log.Printf("[СЕССИЯ #%d] Relay: %s", sessionID, relay.LocalAddr())

	// Pipe для DTLS ↔ TURN relay
	pipeA, pipeB := connutil.AsyncPacketPipe()
	closePipe := sync.OnceFunc(func() {
		_ = pipeA.Close()
		_ = pipeB.Close()
	})
	defer closePipe()
	stopPipe := context.AfterFunc(sessCtx, closePipe)
	defer stopPipe()
	defer sessCancel()

	// Keepalive goroutine (TURN binding request)
	var quality *relayQuality
	if d.adaptive.Load() != nil {
		quality = &relayQuality{}
	}
	var sessionWg sync.WaitGroup
	sessionWg.Add(1)
	go func() {
		defer sessionWg.Done()
		// DTLS keepalive and application data also refresh the UDP NAT
		// mapping. Keep periodic STUN, but align it with DTLS on the
		// normal path. The opt-in quality sampler retains its cadence.
		bindingInterval := 30 * time.Second
		if quality != nil {
			bindingInterval = 10 * time.Second
		}
		t := newRelayMaintenanceTicker(bindingInterval, sessionID)
		defer t.Stop()
		for {
			select {
			case <-sessCtx.Done():
				return
			case <-t.C:
				t.advance()
				if quality == nil {
					tc.SendBindingRequest()
				} else {
					started := time.Now()
					_, probeErr := tc.SendBindingRequest()
					quality.observe(time.Since(started), probeErr, time.Now())
				}
			}
		}
	}()

	// Relay ↔ Pipe proxy (with RTP obfuscation)
	var relayWg sync.WaitGroup
	relayWg.Add(2)

	useWrap := len(tp.WrapKey) == wrapKeyLen

	// Initialize obfs config per session
	var obfsCfg *ObfsConfig
	var obfsWriteState *ObfsState
	if useWrap {
		obfsCfg = NewObfsConfig()
		obfsWriteState = NewObfsState()
	}

	// relay → pipeA (UNWRAP: strip RTP header + decrypt)
	go func() {
		defer relayWg.Done()
		defer sessCancel()
		// Max incoming: RTP header (12) + AEAD tag (16) + padding.
		readBufLen := readBufSize + 80
		buf := make([]byte, readBufLen)
		plain := make([]byte, readBufSize)
		for {
			n, _, readErr := relay.ReadFrom(buf)
			if readErr != nil {
				return
			}
			payload := buf[:n]
			if useWrap {
				if !obfsIsRTPPacket(payload) {
					log.Printf("[СЕССИЯ #%d] OBFS unwrap: unexpected packet (n=%d)", sessionID, n)
					continue
				}
				m, wrapErr := obfsUnwrapPacket(tp.WrapKey, payload, plain)
				if wrapErr != nil {
					log.Printf("[СЕССИЯ #%d] OBFS unwrap: %v (n=%d)", sessionID, wrapErr, n)
					continue
				}
				payload = plain[:m]
			}
			if _, writeErr := pipeA.WriteTo(payload, peer); writeErr != nil {
				return
			}
		}
	}()

	// pipeA → relay (WRAP: add RTP header + encrypt)
	go func() {
		defer relayWg.Done()
		defer sessCancel()
		b := make([]byte, readBufSize)
		for {
			n, _, readErr := pipeA.ReadFrom(b)
			if readErr != nil {
				return
			}
			out := b[:n]
			if useWrap {
				if obfsCfg != nil && obfsWriteState != nil {
					wrapped, wrapErr := obfsWrapPacket(tp.WrapKey, out, obfsCfg, obfsWriteState)
					if wrapErr != nil {
						log.Printf("[СЕССИЯ #%d] OBFS wrap: %v", sessionID, wrapErr)
						return
					}
					out = wrapped
				}
			}
			if _, writeErr := relay.WriteTo(out, peer); writeErr != nil {
				return
			}
		}
	}()

	// DTLS с поддержкой Connection ID (без SNI)
	cert, err := selfsign.GenerateSelfSigned()
	if err != nil {
		return false, fmt.Errorf("генерация сертификата: %w", err)
	}

	// Acquire handshake semaphore
	select {
	case handshakeSem <- struct{}{}:
	case <-sessCtx.Done():
		return false, sessCtx.Err()
	}

	dtlsCfg := &dtls.Config{
		Certificates:          []tls.Certificate{cert},
		InsecureSkipVerify:    true,
		ExtendedMasterSecret:  dtls.RequireExtendedMasterSecret,
		CipherSuites:          []dtls.CipherSuiteID{dtls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256},
		ConnectionIDGenerator: dtls.OnlySendCIDGenerator(),
		// No ServerName (SNI) — less detectable by DPI
	}

	dtlsConn, err := dtls.Client(pipeB, peer, dtlsCfg)
	if err != nil {
		<-handshakeSem
		return false, fmt.Errorf("DTLS клиент: %w", err)
	}
	defer dtlsConn.Close()

	hctx, hcancel := context.WithTimeout(sessCtx, handshakeTimeout)
	log.Printf("[ВОРКЕР #%d] [DTLS] Рукопожатие (Handshake)...", sessionID)
	err = dtlsConn.HandshakeContext(hctx)
	handshakeTimedOut := errors.Is(hctx.Err(), context.DeadlineExceeded)
	hcancel()
	<-handshakeSem // RELEASE SEMAPHORE IMMEDIATELY AFTER HANDSHAKE

	if err != nil {
		if handshakeTimeout == dtlsAlternateTimeout && handshakeTimedOut && sessCtx.Err() == nil {
			log.Printf("[ВОРКЕР #%d] [DTLS] Реле не ответило, пробуем запасной адрес", sessionID)
			return false, fmt.Errorf("WRAP_AUTH_TIMEOUT: %w", errDTLSRelayTimeout)
		}
		if useWrap {
			errStr := strings.ToLower(err.Error())
			if strings.Contains(errStr, "deadline") || strings.Contains(errStr, "timeout") {
				return false, fmt.Errorf("WRAP_AUTH_TIMEOUT: DTLS handshake timeout (повтор)")
			}
		}
		return false, fmt.Errorf("DTLS хендшейк: %w", err)
	}
	log.Printf("[ВОРКЕР #%d] [DTLS] Соединение установлено ✓", sessionID)

	var getConfig bool
	if config != nil {
		getConfig, configDelivered, err = config.fetch(sessCtx, dtlsConn, localPort, deviceID, password, sessionID)
		if err != nil {
			return false, err
		}
	}

	// Регистрация в диспетчере
	slot := &WorkerSlot{
		ID:      sessionID,
		SendCh:  make(chan []byte, workerSendBuf),
		quality: quality,
	}
	d.Register(slot)
	stats.IncActive()
	defer func() {
		d.Unregister(slot)
		stats.DecActive()
	}()
	log.Printf("[ВОРКЕР #%d] [READY] Туннель готов к работе ✓", sessionID)

	// Proxy DTLS ↔ Dispatcher
	var proxyWg sync.WaitGroup
	proxyWg.Add(3) // +1 for keepalive goroutine

	// DTLS Keepalive + periodic GETCONF (LTE: HTTP overlay cannot revoke access)
	go func() {
		defer proxyWg.Done()
		defer sessCancel()
		t := newRelayMaintenanceTicker(keepaliveInterval, sessionID)
		defer t.Stop()
		ping := []byte{keepaliveByte}
		access := newRelayMaintenanceTicker(accessCheckInterval, sessionID)
		defer access.Stop()
		if !getConfig || deviceID == "" {
			access.Stop()
		}
		for {
			select {
			case <-sessCtx.Done():
				return
			case <-t.C:
				t.advance()
				_ = dtlsConn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if _, err := dtlsConn.Write(ping); err != nil {
					return
				}
			case <-access.C:
				if !getConfig || deviceID == "" {
					continue
				}
				access.advance()
				log.Printf("[ВОРКЕР #%d] GETCONF access-check", sessionID)
				_ = dtlsConn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if _, err := dtlsConn.Write(getconfPayload(localPort, deviceID, password)); err != nil {
					return
				}
			}
		}
	}()

	// Writer: dispatcher → DTLS
	go func() {
		defer proxyWg.Done()
		defer sessCancel()
		for {
			select {
			case <-sessCtx.Done():
				return
			case pkt, ok := <-slot.SendCh:
				if !ok {
					return
				}
				_ = dtlsConn.SetWriteDeadline(time.Now().Add(sessionReadTimeout))
				_, writeErr := dtlsConn.Write(pkt)
				putPktBuf(pkt)
				if writeErr != nil {
					log.Printf("[ВОРКЕР #%d] Ошибка Writer: %v", sessionID, writeErr)
					return
				}
			}
		}
	}()

	// Reader: DTLS → dispatcher
	go func() {
		defer proxyWg.Done()
		defer sessCancel()
		for {
			pkt := getPktBuf(2048)
			_ = dtlsConn.SetReadDeadline(time.Now().Add(sessionReadTimeout))
			n, readErr := dtlsConn.Read(pkt)
			if readErr != nil {
				putPktBuf(pkt)
				if sessCtx.Err() != nil {
					return
				}
				if ne, ok := readErr.(net.Error); ok && ne.Timeout() {
					continue
				}
				log.Printf("[ВОРКЕР #%d] Ошибка Reader: %v", sessionID, readErr)
				return
			}

			kind, ctrlErr := ClassifyControlPayload(pkt[:n])
			if kind != "data" {
				// Ответ на первый GETCONF может прийти уже после передачи
				// очереди следующей сессии. Принимаем его только один раз.
				if getConfig && config.bootstrap {
					switch kind {
					case "config":
						config.deliver(string(pkt[:n]), sessionID)
					case "denied":
						config.done.Store(true)
					}
				}
				putPktBuf(pkt)
				if kind == "denied" {
					log.Printf("[ВОРКЕР #%d] %v", sessionID, ctrlErr)
					sessCancel()
					return
				}
				continue
			}

			pkt = pkt[:n]
			select {
			case d.ReturnCh <- pkt:
			case <-sessCtx.Done():
				putPktBuf(pkt)
				return
			}
		}
	}()

	proxyWg.Wait()
	sessCancel()
	relayWg.Wait()
	sessionWg.Wait()
	log.Printf("[СЕССИЯ #%d] Завершена", sessionID)
	return configDelivered, nil
}
