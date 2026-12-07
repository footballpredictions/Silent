package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultCycleSecs = 36000
)

// WorkerGroup:
// Запускает 9 потоков с одними кредами. Ротации нет — работает до смерти воркеров.
func WorkerGroup(
	ctx context.Context,
	groupID int,
	hashIndex int,
	tp *TurnParams,
	peer *net.UDPAddr,
	d *Dispatcher,
	localPort string,
	getConfig bool,
	configCh chan<- string,
	workerIDs []int,
	pauseFlag *int32,
	deviceID, password string,
	stats *Stats,
	waitReady <-chan struct{},
	signalReady chan struct{},
) {
	// Каскадный запуск: ждем свою очередь
	if waitReady != nil {
		log.Printf("[ГРУППА #%d] Ожидание сигнала от предыдущей группы...", groupID)
		select {
		case <-waitReady:
		case <-ctx.Done():
			return
		}
	}

	var configSent int32
	if !getConfig {
		configSent = 1
	}

	// Doze-mode пауза
	for atomic.LoadInt32(pauseFlag) != 0 {
		if ctx.Err() != nil {
			return
		}
		time.Sleep(1 * time.Second)
	}

	if len(tp.Hashes) == 0 {
		log.Printf("[ГРУППА #%d] Нет VK-хешей", groupID)
		if signalReady != nil {
			safeCloseChan(signalReady)
		}
		return
	}

	hashCursor := hashIndex % len(tp.Hashes)
	hash := tp.Hashes[hashCursor]
	shortHash := hash
	if len(shortHash) > 8 {
		shortHash = shortHash[:8]
	}
	log.Printf("[ГРУППА #%d] Запрос кредов (хеш: %s...)", groupID, shortHash)

	fetchHashCreds := func(ctx context.Context, index int) (*Credentials, error) {
		if len(tp.Hashes) == 0 {
			return nil, errors.New("нет VK-хешей")
		}
		index %= len(tp.Hashes)
		slot := tp.Hashes[index]
		streamID := groupID*1000 + index*streamsPerCache
		user, pass, urls, expiresAt, err := GetCreds(ctx, slot, streamID)
		if err != nil {
			return nil, err
		}
		return &Credentials{
			User: user, Pass: pass, TurnURLs: urls,
			CacheStreamID: streamID, Slot: slot, ExpiresAt: expiresAt,
		}, nil
	}
	fetchCreds := func(ctx context.Context) (*Credentials, error) {
		// Запасной режим (аккаунт VK): набор параметров выдаёт брокер —
		// один звонок аккаунта, до 15 разных наборов, без Teams-кэша.
		if accountGrants != nil {
			creds, ok := accountGrants.differentFrom(ctx, nil)
			if !ok || creds == nil {
				// Причина отказа идёт в текст ошибки: строка «Ошибка кредов»
				// показывается в журнале, а строки брокера — нет.
				err := errors.New("нет нового набора TURN")
				if cause := accountGrants.lastFailure(); cause != nil {
					err = fmt.Errorf("нет нового набора TURN: %w", cause)
				}
				return nil, err
			}
			return creds, nil
		}
		return fetchHashCreds(ctx, hashCursor)
	}
	var handoffOnce sync.Once
	handoff := func(success bool) {
		handoffOnce.Do(func() {
			if signalReady == nil {
				return
			}
			delay := time.Duration(groupHandoffMs) * time.Millisecond
			if !success {
				delay /= 2
			} else if signalReady == stats.turnSparesReady {
				delay = max(delay, time.Duration(workersPerGroup*workerStaggerMs)*time.Millisecond)
			}
			go func() {
				if sleepCtx(ctx, delay) != nil {
					return
				}
				safeCloseChan(signalReady)
				log.Printf("[ГРУППА #%d] Передача эстафеты следующей группе (креды=%t)", groupID, success)
			}()
		})
	}
	creds, err := acquireGroupCredentials(ctx, groupID, fetchCreds, func() { handoff(false) })
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		log.Printf("[ГРУППА #%d] Ошибка кредов: %v", groupID, err)
		handoff(false)
		return
	}

	log.Printf("[ГРУППА #%d] Креды OK, TURN: %v, %d воркеров", groupID, creds.TurnURLs, len(workerIDs))
	endpoints, err := turnUDPEndpoints(creds.TurnURLs, tp.Host, tp.Port)
	if err != nil {
		log.Printf("[ГРУППА #%d] %v", groupID, err)
		handoff(false)
		return
	}
	if len(endpoints) > 1 {
		stats.groupsWithAlternates.Add(1)
	}
	stats.readyGroups.Add(1)

	var configRequestInFlight int32
	var wg sync.WaitGroup
	var credsMu sync.RWMutex
	var refreshMu sync.Mutex
	var lastCredRefresh time.Time

	refreshCreds := func(reason string, expiredOnly bool) bool {
		refreshMu.Lock()
		defer refreshMu.Unlock()

		if ctx.Err() != nil {
			return false
		}
		if expiredOnly {
			credsMu.RLock()
			fresh := !creds.expired(time.Now())
			credsMu.RUnlock()
			if fresh {
				return true
			}
		}
		if time.Since(lastCredRefresh) < 15*time.Second {
			return false
		}
		defer func() { lastCredRefresh = time.Now() }()
		if !expiredOnly {
			credsMu.RLock()
			streamID := creds.CacheStreamID
			credsMu.RUnlock()
			getStreamCache(streamID).invalidate(streamID)
		}
		replacement, refreshErr := fetchCreds(ctx)
		if refreshErr != nil {
			log.Printf("[TURN] Не удалось обновить креды после %s: %v", reason, refreshErr)
			return false
		}

		credsMu.Lock()
		creds = replacement
		credsMu.Unlock()
		log.Printf("[TURN] Креды обновлены после %s, TURN urls=%d", reason, len(replacement.TurnURLs))
		return true
	}

	handoff(true)

	stagger := time.Duration(workerStaggerMs) * time.Millisecond
	for i, wid := range workerIDs {
		wg.Add(1)

		workerDelay := time.Duration(i) * stagger
		spare := i >= workersPerGroup

		go func(wid int, delay time.Duration, spare bool) {
			defer wg.Done()
			defer func() {
				if r := recover(); r != nil {
					log.Printf("[FATAL] panic worker #%d: %v", wid, r)
				}
			}()

			if spare && stats.turnSparesReady != nil {
				select {
				case <-ctx.Done():
					return
				case <-stats.turnSparesReady:
				}
				delay -= time.Duration(workersPerGroup) * stagger
			}
			if delay > 0 {
				select {
				case <-time.After(delay):
				case <-ctx.Done():
					return
				}
			}

			shouldGetConfig := getConfig
			attempt := 0

			for {
				if ctx.Err() != nil {
					return
				}

				getConf := false
				if shouldGetConfig && atomic.LoadInt32(&configSent) == 0 {
					getConf = atomic.CompareAndSwapInt32(&configRequestInFlight, 0, 1)
				}
				var cc chan<- string
				if getConf {
					cc = configCh
				}

				credsMu.RLock()
				if creds == nil {
					credsMu.RUnlock()
					return
				}
				credsSnapshot := *creds
				credsSnapshot.TurnURLs = cloneStringSlice(creds.TurnURLs)
				credsSnapshot.Renew = func() (*Credentials, bool) {
					refreshMu.Lock()
					defer refreshMu.Unlock()
					if ctx.Err() != nil {
						return nil, false
					}
					credsMu.RLock()
					sharedURLs := cloneStringSlice(creds.TurnURLs)
					shared := *creds
					credsMu.RUnlock()
					if !sameTURNURLSet(sharedURLs, credsSnapshot.TurnURLs) {
						shared.TurnURLs = sharedURLs
						shared.Renew = credsSnapshot.Renew
						return &shared, true
					}
					if accountGrants != nil {
						// Квота TURN: следующий набор параметров того же звонка аккаунта.
						replacement, ok := accountGrants.differentFrom(ctx, credsSnapshot.TurnURLs)
						if !ok || replacement == nil {
							return nil, false
						}
						replacement.Renew = credsSnapshot.Renew
						credsMu.Lock()
						creds = replacement
						credsMu.Unlock()
						log.Printf("[ГРУППА #%d] Квота TURN, следующий набор аккаунта, адресов %d", groupID, len(replacement.TurnURLs))
						return replacement, true
					}
					replacement, next, ok := nextHashCredentials(len(tp.Hashes), hashCursor, credsSnapshot.TurnURLs, func(index int) (*Credentials, error) {
						return fetchHashCreds(ctx, index)
					})
					if !ok || replacement == nil {
						return nil, false
					}
					hashCursor = next
					replacement.Renew = credsSnapshot.Renew
					credsMu.Lock()
					creds = replacement
					credsMu.Unlock()
					log.Printf("[ГРУППА #%d] Квота TURN, воркеры переходят на слот %s", groupID, tp.Hashes[next])
					return replacement, true
				}
				credsMu.RUnlock()

				configDelivered, sessErr := RunSession(ctx, tp, peer, d, localPort,
					getConf, cc, wid, &credsSnapshot, deviceID, password, stats)

				if getConf {
					if configDelivered {
						atomic.StoreInt32(&configSent, 1)
					} else {
						atomic.StoreInt32(&configRequestInFlight, 0)
					}
				}

				if sessErr != nil {
					if ctx.Err() != nil {
						return
					}
					if errors.Is(sessErr, errTurnCredentialsExpired) {
						if refreshCreds("истечения параметров TURN", true) {
							continue
						}
						if sleepCtx(ctx, sessionRetryDelay(nil)) != nil {
							return
						}
						continue
					}
					var capacityWait *turnCapacityWait
					if errors.As(sessErr, &capacityWait) {
						select {
						case <-ctx.Done():
							return
						case <-capacityWait.room:
							continue
						}
					}
					errStr := sessErr.Error()
					errStrLower := strings.ToLower(errStr)
					isQuota := isTurnQuotaError(sessErr)
					turnAllocAttrMissing := strings.Contains(errStrLower, "turn allocate") &&
						strings.Contains(errStrLower, "attribute not found")
					turnCredRefreshNeeded := !isQuota && shouldRefreshTurnCreds(errStrLower)

					if strings.Contains(errStrLower, "rate limit") ||
						strings.Contains(errStrLower, "flood control") ||
						strings.Contains(errStrLower, "ip mismatch") ||
						strings.Contains(errStrLower, "error 29") {
						errStr += " (ошибка со стороны ВК)"
					}

					if strings.Contains(errStr, "хеш мёртв") ||
						strings.Contains(errStr, "FATAL_AUTH") {
						log.Printf("[ВОРКЕР #%d] Фатальная ошибка: %s", wid, errStr)
						return
					}

					attempt++
					isWrapHandshakeTimeout := strings.Contains(errStr, "WRAP_AUTH_TIMEOUT")
					switch {
					case isQuota:
						// The refused TURN server stays paused. Try the next one
						// without waiting out its minute.
						if sleepCtx(ctx, 200*time.Millisecond) != nil {
							return
						}
						continue
					case turnAllocAttrMissing && !spare:
						log.Printf("[ВОРКЕР #%d] [TURN] Allocate вернул неполный ответ, обновляем TURN-креды и повторяем (попытка %d): %s", wid, attempt, errStr)
						refreshCreds("TURN Allocate attribute-not-found", false)
					case turnCredRefreshNeeded && !spare:
						log.Printf("[ВОРКЕР #%d] [TURN] Ошибка allocation/кредов, обновляем TURN-креды и повторяем (попытка %d): %s", wid, attempt, errStr)
						refreshCreds("TURN allocation error", false)
					case isWrapHandshakeTimeout:
						if attempt == 1 || attempt%5 == 0 {
							log.Printf("[ВОРКЕР #%d] DTLS handshake — повтор %d", wid, attempt)
						}
					default:
						log.Printf("[ВОРКЕР #%d] Ошибка (попытка %d): %s", wid, attempt, errStr)
					}

					if shouldStopWorker(errStrLower, attempt) {
						log.Printf("[ВОРКЕР #%d] Невосстановимая TURN/STUN ошибка, завершение: %s", wid, errStr)
						return
					}
				}

				if ctx.Err() != nil {
					return
				}

				retryDelay := sessionRetryDelay(sessErr)
				select {
				case <-time.After(retryDelay):
				case <-ctx.Done():
					return
				}
			}
		}(wid, workerDelay, spare)
	}

	wg.Wait()
	log.Printf("[ГРУППА #%d] Все воркеры группы завершились.", groupID)
}

// ParseHashes — парсит строку хешей
func ParseHashes(raw string) []string {
	var result []string
	seen := make(map[string]struct{})
	for _, h := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
	}) {
		h = normalizeVKJoinHash(h)
		if h != "" {
			if _, exists := seen[h]; exists {
				continue
			}
			seen[h] = struct{}{}
			result = append(result, h)
		}
	}
	return result
}

func normalizeVKJoinHash(input string) string {
	s := strings.Trim(strings.TrimSpace(input), "<>\"'")
	if s == "" {
		return ""
	}

	lower := strings.ToLower(s)
	if idx := strings.Index(lower, "/call/join/"); idx >= 0 {
		s = s[idx+len("/call/join/"):]
	} else if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return ""
	}

	if idx := strings.IndexAny(s, "?#/"); idx != -1 {
		s = s[:idx]
	}
	return strings.Trim(strings.TrimSpace(s), "/")
}

// TurnParams — конфигурация TURN
type TurnParams struct {
	Host    string
	Port    string
	Hashes  []string
	WrapKey []byte // Password-derived WRAP key (32 bytes), nil = disabled
}

// Credentials — учетные данные TURN
type Credentials struct {
	User          string
	Pass          string
	TurnURLs      []string
	CacheStreamID int
	ExpiresAt     time.Time
	Renew         func() (*Credentials, bool)
	// Slot — запись из -vk, по которой получены креды (в режиме teams — слот звонка).
	Slot string
}

func (c *Credentials) expired(now time.Time) bool {
	return !c.ExpiresAt.IsZero() && !now.Before(c.ExpiresAt.Round(0))
}
