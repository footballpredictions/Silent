package main

import (
	"context"
	"errors"
	"log"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	workersPerGroup  = 9
	defaultCycleSecs = 36000
	// Пауза между волнами (по числу хешей). Внутри волны группы стартуют параллельно.
	waveHandoffDelay = 400 * time.Millisecond
)

// passCascade — эстафета следующей волне (при ошибке кредов — без блокировки).
func passCascade(signalReady chan<- struct{}, groupID int, success bool, delay time.Duration) {
	if signalReady == nil {
		return
	}
	go func() {
		time.Sleep(delay)
		close(signalReady)
		if success {
			log.Printf("[ГРУППА #%d] Успешный старт! Передача эстафеты следующей волне...", groupID)
		} else {
			log.Printf("[ГРУППА #%d] Эстафета следующей волне (группа пропущена)", groupID)
		}
	}()
}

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
	signalReady chan<- struct{},
	ramp *rampScheduler,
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

	hashCursor := hashIndex % len(tp.Hashes)
	hash := tp.Hashes[hashCursor]
	shortHash := hash
	if len(shortHash) > 8 {
		shortHash = shortHash[:8]
	}
	log.Printf("[ГРУППА #%d] Запрос кредов (хеш: %s...)", groupID, shortHash)

	credStreamID := groupID * 100
	var handoffOnce sync.Once
	handoff := func(success bool) {
		handoffOnce.Do(func() {
			if ramp != nil && groupID > ramp.bootGroups {
				ramp.passToNext(groupID-ramp.bootGroups-1, success)
			} else {
				delay := waveHandoffDelay
				if fastWorkerStart() {
					delay = 0
				}
				if !success {
					delay = time.Second
				}
				passCascade(signalReady, groupID, success, delay)
			}
		})
	}
	creds, err := acquireGroupCredentials(ctx, groupID, func(ctx context.Context) (*Credentials, error) {
		if broker := accountGrants.forSlot(hash); broker != nil {
			got, ok := broker.differentFrom(ctx, nil)
			if !ok || got == nil {
				return nil, errors.New("нет нового набора TURN")
			}
			got.CacheStreamID = credStreamID
			return got, nil
		}
		user, pass, urls, err := GetCreds(ctx, hash, credStreamID)
		if err != nil {
			return nil, err
		}
		return &Credentials{User: user, Pass: pass, TurnURLs: urls, CacheStreamID: credStreamID}, nil
	}, func() { handoff(false) })
	if err != nil {
		if ctx.Err() != nil {
			return
		}
		log.Printf("[ГРУППА #%d] Ошибка кредов: %v — пропуск группы (%d воркеров)", groupID, err, len(workerIDs))
		handoff(false)
		return
	}

	log.Printf("[ГРУППА #%d] Креды OK, TURN: %v, %d воркеров в группе", groupID, creds.TurnURLs, len(workerIDs))

	var configRequestInFlight int32
	var wg sync.WaitGroup
	var credsMu sync.RWMutex
	var refreshMu sync.Mutex
	var lastCredRefresh atomic.Int64
	var lastSlotRotate time.Time

	// Отказ 486 на всех адресах слота: сразу следующий хеш, не минута паузы.
	rotateQuotaHash := func(paused []string) (*Credentials, bool) {
		if broker := accountGrants.forSlot(hash); broker != nil {
			replacement, ok := broker.differentFrom(ctx, paused)
			if ok && replacement != nil && !sameTURNURLSet(replacement.TurnURLs, paused) && !grantFullyPaused(replacement.User, replacement.TurnURLs) {
				replacement.CacheStreamID = credStreamID
				return replacement, true
			}
		}
		if len(tp.Hashes) < 2 {
			return nil, false
		}
		for step := 1; step <= len(tp.Hashes); step++ {
			index := (hashCursor + step) % len(tp.Hashes)
			slot := tp.Hashes[index]
			if broker := accountGrants.forSlot(slot); broker != nil {
				replacement, ok := broker.differentFrom(ctx, paused)
				if ok && replacement != nil && !sameTURNURLSet(replacement.TurnURLs, paused) && !grantFullyPaused(replacement.User, replacement.TurnURLs) {
					hashCursor = index
					hash = slot
					replacement.CacheStreamID = credStreamID
					log.Printf("[ГРУППА #%d] Квота TURN, воркеры переходят на слот %s", groupID, slot)
					return replacement, true
				}
				continue
			}
			user, pass, urls, err := GetCreds(ctx, slot, credStreamID+index+1)
			if err != nil || len(urls) == 0 || sameTURNURLSet(urls, paused) || grantFullyPaused(user, urls) {
				continue
			}
			hashCursor = index
			hash = slot
			log.Printf("[ГРУППА #%d] Квота TURN, воркеры переходят на слот %s", groupID, slot)
			return &Credentials{User: user, Pass: pass, TurnURLs: urls, CacheStreamID: credStreamID}, true
		}
		return nil, false
	}

	refreshCreds := func(reason string) credRefresh {
		refreshMu.Lock()
		defer refreshMu.Unlock()

		now := time.Now().Unix()
		last := lastCredRefresh.Load()
		if last > 0 && now-last < 15 {
			log.Printf("[TURN] Креды уже обновлялись %d сек назад, ждём следующий retry (%s)", now-last, reason)
			return credRefreshThrottled
		}

		credsMu.RLock()
		prevUser := ""
		var prevURLs []string
		if creds != nil {
			prevUser = creds.User
			prevURLs = cloneStringSlice(creds.TurnURLs)
		}
		credsMu.RUnlock()

		getStreamCache(credStreamID).invalidate(credStreamID)
		if strings.Contains(strings.ToLower(reason), "квота") {
			if dropTeamsStoredAfterQuota(teamsSlotID(hash)) {
				log.Printf("[TURN] Квота на сохранённом наборе, берём нового гостя")
			}
		}
		u, p, urls, refreshErr := GetCreds(ctx, hash, credStreamID)
		if refreshErr != nil {
			log.Printf("[TURN] Не удалось обновить креды после %s: %v", reason, refreshErr)
			return credRefreshFailed
		}

		credsMu.Lock()
		creds = &Credentials{User: u, Pass: p, TurnURLs: urls, CacheStreamID: credStreamID}
		credsMu.Unlock()
		lastCredRefresh.Store(time.Now().Unix())
		log.Printf("[TURN] Креды обновлены после %s, TURN urls=%d", reason, len(urls))
		if u != prevUser || turnURLsChanged(prevURLs, urls) {
			return credRefreshChanged
		}
		return credRefreshSame
	}

	// Boot: эстафета волне (не каждой группе); post-boot — рамп.
	handoff(true)

	allocateTicker := newAllocateGate()

	for i, wid := range workerIDs {
		wg.Add(1)

		workerDelay := workerStartDelay(i)

		go func(wid int, delay time.Duration) {
			defer wg.Done()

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
				credsSnapshot := *creds
				credsSnapshot.TurnURLs = cloneStringSlice(creds.TurnURLs)
				credsMu.RUnlock()

				if waitErr := allocateTicker.Wait(ctx); waitErr != nil {
					return
				}

				configDelivered, sessErr := RunSession(ctx, tp, peer, d, localPort,
					getConf, cc, wid, &credsSnapshot, deviceID, password, stats, attempt)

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
					if errors.Is(sessErr, errDTLSRelayTimeout) {
						if attempt == 1 || attempt%5 == 0 {
							log.Printf("[ВОРКЕР #%d] [DTLS] Реле не ответило, пробуем запасной адрес", wid)
						}
						continue
					}
					isWrapHandshakeTimeout := strings.Contains(errStr, "WRAP_AUTH_TIMEOUT")
					if isQuota {
						wait := quotaRetryWait(sessErr)
						if wait > time.Second {
							credsMu.Lock()
							rotateNow := quotaRotateAllowed(lastSlotRotate, time.Now())
							if rotateNow {
								lastSlotRotate = time.Now()
							}
							pausedURLs := cloneStringSlice(creds.TurnURLs)
							credsMu.Unlock()
							if !rotateNow {
								select {
								case <-time.After(200 * time.Millisecond):
								case <-ctx.Done():
									return
								}
								continue
							}
							if replacement, ok := rotateQuotaHash(pausedURLs); ok {
								credsMu.Lock()
								creds = replacement
								credsMu.Unlock()
								log.Printf("[ВОРКЕР #%d] [TURN] Квота, следующий слот без ожидания", wid)
								select {
								case <-time.After(200 * time.Millisecond):
								case <-ctx.Done():
									return
								}
								continue
							}
							result := refreshCreds("TURN квота на всех адресах")
							credsMu.RLock()
							freshUser := creds.User
							freshURLs := cloneStringSlice(creds.TurnURLs)
							credsMu.RUnlock()
							userChanged := freshUser != credsSnapshot.User || turnURLsChanged(credsSnapshot.TurnURLs, freshURLs)
							cooldownLeft := 15*time.Second - time.Since(time.Unix(lastCredRefresh.Load(), 0))
							next, retryNow := nextQuotaWait(userChanged, result, wait, cooldownLeft)
							if retryNow {
								log.Printf("[ВОРКЕР #%d] [TURN] Новый набор после квоты", wid)
								continue
							}
							wait = next
							if result == credRefreshThrottled {
								if attempt == 1 || attempt%4 == 0 {
									log.Printf("[ВОРКЕР #%d] [TURN] Ждём следующий набор %s", wid, wait.Round(time.Second))
								}
							} else if attempt == 1 {
								log.Printf("[ВОРКЕР #%d] [TURN] Все серверы на паузе, повтор через %s", wid, wait.Round(time.Second))
							}
						} else if attempt == 1 {
							log.Printf("[ВОРКЕР #%d] [TURN] Квота, следующий сервер", wid)
						}
						select {
						case <-time.After(wait):
						case <-ctx.Done():
							return
						}
						continue
					} else if turnAllocAttrMissing {
						log.Printf("[ВОРКЕР #%d] [TURN] Allocate вернул неполный ответ, обновляем TURN-креды и повторяем (попытка %d): %s", wid, attempt, errStr)
						refreshCreds("TURN Allocate attribute-not-found")
					} else if turnCredRefreshNeeded {
						log.Printf("[ВОРКЕР #%d] [TURN] Ошибка allocation/кредов, обновляем TURN-креды и повторяем (попытка %d): %s", wid, attempt, errStr)
						refreshCreds("TURN allocation error")
					} else if isWrapHandshakeTimeout {
						if attempt == 1 || attempt%5 == 0 {
							log.Printf("[ВОРКЕР #%d] DTLS handshake — повтор %d", wid, attempt)
						}
					} else {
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
				if sessErr != nil && isTurnQuotaError(sessErr) {
					retryDelay = quotaRetryDelay(attempt, len(credsSnapshot.TurnURLs))
				}
				select {
				case <-time.After(retryDelay):
				case <-ctx.Done():
					return
				}
			}
		}(wid, workerDelay)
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
}
