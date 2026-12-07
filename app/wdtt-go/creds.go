package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net"
	neturl "net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	fhttp "github.com/bogdanfinn/fhttp"
	tlsclient "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"
	"github.com/google/uuid"
)

// в”Ђв”Ђв”Ђ VK Credential Sets (2 stable app_id with rotating fallback) в”Ђв”Ђв”Ђ

type VKCredentials struct {
	ClientID     string
	ClientSecret string
}

var vkCredentialsList = []VKCredentials{
	{ClientID: "6287487", ClientSecret: "MuAxFaKDYDOICzGnEOhp"},
	{ClientID: "8202606", ClientSecret: "lMRsTiMCyPnp5vfoldmn"},
}

// CallUnavailableError вЂ” РЅРµСЂРµС‚СЂР°РёРјР°СЏ РѕС€РёР±РєР° СЃР°РјРѕРіРѕ Р·РІРѕРЅРєР°/СЃСЃС‹Р»РєРё (Р·Р°РІРµСЂС€С‘РЅ, СѓРґР°Р»С‘РЅ, Р±РёС‚С‹Р№ join).
// РљР°РїС‡Р° Рё СЃРјРµРЅР° client_id СЌС‚Рѕ РЅРµ С‡РёРЅСЏС‚. Upstream: amurcanov/proxy-turn-vk-android@d95b65b
type CallUnavailableError struct {
	Code    int
	Message string
}

func (e *CallUnavailableError) Error() string {
	if e == nil {
		return "VK call is unavailable"
	}
	if e.Message != "" {
		return fmt.Sprintf("VK returns error: %s (error_code=%d)", e.Message, e.Code)
	}
	return fmt.Sprintf("VK call is unavailable (error_code=%d)", e.Code)
}

func asCallUnavailableError(err error) (*CallUnavailableError, bool) {
	var callErr *CallUnavailableError
	if errors.As(err, &callErr) {
		return callErr, true
	}
	return nil, false
}

func fatalCallError(resp map[string]interface{}) *CallUnavailableError {
	errObj, ok := resp["error"].(map[string]interface{})
	if !ok {
		return nil
	}

	code := vkErrorCode(errObj["error_code"])
	msg, _ := errObj["error_msg"].(string)
	switch {
	case code == 951, code == 954:
		// VKCalls messages.*: call not found / invalid join link.
	case code >= 950 && code <= 959:
		// Adjacent VKCalls call-domain block (same family as 951/954).
	case code >= 9000 && code <= 9999:
		// Legacy calls.getAnonymousToken call-domain errors.
	default:
		low := strings.ToLower(msg)
		if strings.Contains(low, "call not found") ||
			strings.Contains(low, "invalid join link") ||
			strings.Contains(low, "join link is not valid") ||
			strings.Contains(low, "conversation not found") {
			break
		}
		return nil
	}

	return &CallUnavailableError{Code: code, Message: msg}
}

// vkCallsShouldRetry — сеть/decode/flood и протухший OK anonym token.
func vkCallsShouldRetry(err error) bool {
	var failure *vkCallsFailure
	if errors.As(err, &failure) {
		switch failure.Kind {
		case vkCallsFailureNetwork, vkCallsFailureDecode, vkCallsFailureFlood:
			return true
		case vkCallsFailureOKCDN:
			return vkCallsIsStaleAnonToken(failure.Err)
		case vkCallsFailureVKAPI:
			return vkCallsIsInternalServerError(failure.Err)
		default:
			return false
		}
	}
	return vkCallsIsStaleAnonToken(err)
}

// vkCallsShouldEscalateCaptcha — хост не должен уходить в n=9 из‑за outdated token.
func vkCallsShouldEscalateCaptcha(err error) bool {
	if err == nil {
		return false
	}
	if vkCallsIsStaleAnonToken(err) || vkCallsIsFlood(err) || vkCallsIsInternalServerError(err) {
		return false
	}
	if _, ok := asCallUnavailableError(err); ok {
		return false
	}
	return true
}

// vkCallsShouldFallbackToLegacy вЂ” РІ СЂРµР¶РёРјРµ vkcalls РќРРљРћР“Р”Рђ РЅРµ СѓС…РѕРґРёРј РІ legacy+РєР°РїС‡Сѓ
// РІРЅСѓС‚СЂРё С‚РѕРіРѕ Р¶Рµ РїСЂРѕС†РµСЃСЃР° (n=63 в†’ С€С‚РѕСЂРј РєР°РїС‡Рё). РҐРѕСЃС‚ РїРµСЂРµР·Р°РїСѓСЃРєР°РµС‚ СЃ n=9 (auto/manual).
func vkCallsShouldFallbackToLegacy(err error) bool {
	return false
}

// VK code 10 is a temporary API-side failure, not a captcha or a dead call.
func vkCallsIsInternalServerError(err error) bool {
	var apiErr *vkCallsVKAPIError
	return errors.As(err, &apiErr) && apiErr.Code == 10
}

func vkCallsIsFlood(err error) bool {
	var failure *vkCallsFailure
	return errors.As(err, &failure) && failure.Kind == vkCallsFailureFlood
}

func vkErrorCode(raw interface{}) int {
	switch v := raw.(type) {
	case float64:
		return int(v)
	case int:
		return v
	case string:
		n, _ := strconv.Atoi(v)
		return n
	default:
		return 0
	}
}

// Full list of known credentials to match against when setting active client IDs
var knownVKCredentials = map[string]VKCredentials{
	"6287487": {ClientID: "6287487", ClientSecret: "MuAxFaKDYDOICzGnEOhp"},
	"8202606": {ClientID: "8202606", ClientSecret: "lMRsTiMCyPnp5vfoldmn"},
}

func SetActiveClientIds(ids string) {
	if ids == "" {
		return
	}
	var newCreds []VKCredentials
	for _, id := range strings.Split(ids, ",") {
		id = strings.TrimSpace(id)
		if cred, ok := knownVKCredentials[id]; ok {
			newCreds = append(newCreds, cred)
		}
	}
	if len(newCreds) > 0 {
		vkCredentialsList = newCreds
	}
}

func GetActiveClientIdsString() string {
	var ids []string
	for _, cred := range vkCredentialsList {
		ids = append(ids, cred.ClientID)
	}
	return strings.Join(ids, ", ")
}

const vkCredentialAttemptLimit = 4

// в”Ђв”Ђв”Ђ Credential Caching в”Ђв”Ђв”Ђ

type TurnCredentials struct {
	Username    string
	Password    string
	ServerAddrs []string
	ExpiresAt   time.Time
	Link        string
}

type StreamCredentialsCache struct {
	creds         TurnCredentials
	mutex         sync.RWMutex
	errorCount    atomic.Int32
	lastErrorTime atomic.Int64
}

const (
	credentialLifetime = 10 * time.Minute
	cacheSafetyMargin  = 60 * time.Second
	maxCacheErrors     = 3
	errorWindow        = 10 * time.Second
)

var streamsPerCache = 10

func getCacheID(streamID int) int {
	return streamID / streamsPerCache
}

var credentialsStore = struct {
	mu     sync.RWMutex
	caches map[int]*StreamCredentialsCache
}{
	caches: make(map[int]*StreamCredentialsCache),
}

func getStreamCache(streamID int) *StreamCredentialsCache {
	cacheID := getCacheID(streamID)

	credentialsStore.mu.RLock()
	cache, exists := credentialsStore.caches[cacheID]
	credentialsStore.mu.RUnlock()

	if exists {
		return cache
	}

	credentialsStore.mu.Lock()
	defer credentialsStore.mu.Unlock()

	if cache, exists = credentialsStore.caches[cacheID]; exists {
		return cache
	}

	cache = &StreamCredentialsCache{}
	credentialsStore.caches[cacheID] = cache
	return cache
}

func (c *StreamCredentialsCache) invalidate(streamID int) {
	c.mutex.Lock()
	c.creds = TurnCredentials{}
	c.mutex.Unlock()

	c.errorCount.Store(0)
	c.lastErrorTime.Store(0)

	log.Printf("[STREAM %d] [VK Auth] Credentials cache invalidated", streamID)
}

func cloneStringSlice(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func isAuthError(err error) bool {
	if err == nil {
		return false
	}
	errStr := err.Error()
	return strings.Contains(errStr, "401") ||
		strings.Contains(errStr, "Unauthorized") ||
		strings.Contains(errStr, "authentication") ||
		strings.Contains(errStr, "invalid credential") ||
		strings.Contains(errStr, "stale nonce")
}

func handleAuthError(streamID int) bool {
	cache := getStreamCache(streamID)
	cacheID := getCacheID(streamID)

	now := time.Now().Unix()

	if now-cache.lastErrorTime.Load() > int64(errorWindow.Seconds()) {
		cache.errorCount.Store(0)
	}

	count := cache.errorCount.Add(1)
	cache.lastErrorTime.Store(now)

	log.Printf("[STREAM %d] Auth error (cache=%d, count=%d/%d)", streamID, cacheID, count, maxCacheErrors)

	if count >= maxCacheErrors {
		log.Printf("[VK Auth] Multiple auth errors detected (%d), invalidating cache %d", count, cacheID)
		cache.invalidate(streamID)
		return true
	}
	return false
}

// в”Ђв”Ђв”Ђ Captcha lockout в”Ђв”Ђв”Ђ

var globalCaptchaLockout atomic.Int64

const (
	captchaAutoWebViewTimeout     = 50 * time.Second
	captchaManualWebViewTimeout   = 90 * time.Second
	captchaSelectedWebViewTimeout = 120 * time.Second
)

// в”Ђв”Ђв”Ђ Random delay в”Ђв”Ђв”Ђ

func vkDelayRandom(minMs, maxMs int) {
	ms := minMs + rand.Intn(maxMs-minMs+1)
	time.Sleep(time.Duration(ms) * time.Millisecond)
}

// в”Ђв”Ђв”Ђ Cached credential fetcher в”Ђв”Ђв”Ђ

func getVkCredsCached(ctx context.Context, link string, streamID int) (string, string, []string, error) {
	cache := getStreamCache(streamID)
	cacheID := getCacheID(streamID)

	cache.mutex.RLock()
	if cache.creds.Link == link && time.Now().Before(cache.creds.ExpiresAt) && len(cache.creds.ServerAddrs) > 0 {
		expires := time.Until(cache.creds.ExpiresAt)
		u, p := cache.creds.Username, cache.creds.Password
		addr := cache.creds.ServerAddrs[streamID%len(cache.creds.ServerAddrs)]
		addrs := cloneStringSlice(cache.creds.ServerAddrs)
		cache.mutex.RUnlock()
		log.Printf("[STREAM %d] [VK Auth] Using cached credentials (cache=%d, expires in %v, selected=%s, urls=%d)", streamID, cacheID, expires.Truncate(time.Second), addr, len(addrs))
		return u, p, addrs, nil
	}
	cache.mutex.RUnlock()

	cache.mutex.Lock()
	defer cache.mutex.Unlock()

	// Double-check inside lock
	if cache.creds.Link == link && time.Now().Before(cache.creds.ExpiresAt) && len(cache.creds.ServerAddrs) > 0 {
		return cache.creds.Username, cache.creds.Password, cloneStringSlice(cache.creds.ServerAddrs), nil
	}

	user, pass, addrs, err := fetchVkCredsSerialized(ctx, link, streamID)
	if err != nil {
		return "", "", nil, err
	}

	cache.creds = TurnCredentials{
		Username:    user,
		Password:    pass,
		ServerAddrs: addrs,
		ExpiresAt:   time.Now().Add(credentialLifetime - cacheSafetyMargin),
		Link:        link,
	}
	return user, pass, cloneStringSlice(addrs), nil
}

// в”Ђв”Ђв”Ђ Serialized (throttled) fetcher в”Ђв”Ђв”Ђ

var (
	vkRequestMu           sync.Mutex
	globalLastVkFetchTime time.Time
	globalVkFloodUntil    atomic.Int64
)

func noteVkFloodCooldown() {
	// Р”РѕР»СЊС€Рµ РґРµСЂР¶РёРј РїР°СѓР·Сѓ: РїР°СЂР°Р»Р»РµР»СЊРЅС‹Рµ С…РµС€Рё/СЂРµС‚СЂР°Рё РёРЅР°С‡Рµ СЃРЅРѕРІР° Р»РѕРІСЏС‚ error_code=9.
	until := time.Now().Add(8*time.Second + time.Duration(rand.Intn(4000))*time.Millisecond).UnixNano()
	for {
		old := globalVkFloodUntil.Load()
		if until <= old {
			return
		}
		if globalVkFloodUntil.CompareAndSwap(old, until) {
			return
		}
	}
}

func waitVkFloodCooldown(ctx context.Context, streamID int) error {
	until := time.Unix(0, globalVkFloodUntil.Load())
	if wait := time.Until(until); wait > 0 {
		log.Printf("[STREAM %d] [VK Auth] Flood cooldown: waiting %v...", streamID, wait.Truncate(time.Millisecond))
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	return nil
}

func fetchVkCredsSerialized(ctx context.Context, link string, streamID int) (string, string, []string, error) {
	vkRequestMu.Lock()
	defer vkRequestMu.Unlock()

	if err := waitVkFloodCooldown(ctx, streamID); err != nil {
		return "", "", nil, err
	}

	// Throttle: 4-7 seconds between requests (VK Flood control РЅР° getCallPreview).
	minInterval := 4*time.Second + time.Duration(rand.Intn(3000))*time.Millisecond
	elapsed := time.Since(globalLastVkFetchTime)

	if !globalLastVkFetchTime.IsZero() && elapsed < minInterval {
		wait := minInterval - elapsed
		log.Printf("[STREAM %d] [VK Auth] Throttling: waiting %v to prevent rate limit...", streamID, wait.Truncate(time.Millisecond))
		select {
		case <-ctx.Done():
			return "", "", nil, ctx.Err()
		case <-time.After(wait):
		}
	}

	defer func() {
		globalLastVkFetchTime = time.Now()
	}()

	return fetchVkCreds(ctx, link, streamID)
}

// в”Ђв”Ђв”Ђ Main credential fetcher (rotates through stable credential sets) в”Ђв”Ђв”Ђ

func fetchVkCreds(ctx context.Context, link string, streamID int) (string, string, []string, error) {
	if time.Now().Unix() < globalCaptchaLockout.Load() {
		return "", "", nil, fmt.Errorf("CAPTCHA_WAIT_REQUIRED: global lockout active")
	}

	if getVKAuthMode() == "vkcalls" {
		var lastVKCallsErr error
		// До 5 попыток: сеть/flood/outdated token. Captcha/call — сразу стоп, без legacy.
		for attempt := 1; attempt <= 5; attempt++ {
			if err := waitVkFloodCooldown(ctx, streamID); err != nil {
				return "", "", nil, err
			}
			user, pass, addrs, err := getVKCredsViaVKCallsPath(ctx, link, streamID)
			if err == nil {
				log.Printf("[STREAM %d] [VK Auth] Success via VK Calls path (attempt %d)", streamID, attempt)
				return user, pass, addrs, nil
			}
			lastVKCallsErr = err
			if callErr, ok := asCallUnavailableError(err); ok {
				log.Printf("[STREAM %d] [VK Auth] VK Calls non-retryable call error — no legacy/captcha: %v", streamID, callErr)
				return "", "", nil, callErr
			}
			if vkCallsIsFlood(err) {
				noteVkFloodCooldown()
				log.Printf("[STREAM %d] [VK Auth] VK Calls flood control — no legacy/captcha (%s)", streamID, describeVKCallsFailure(err))
			}
			log.Printf("[STREAM %d] [VK Auth] VK Calls attempt %d/5 failed (%s)", streamID, attempt, describeVKCallsFailure(err))
			if ctx.Err() != nil {
				return "", "", nil, ctx.Err()
			}
			if !vkCallsShouldRetry(err) {
				break
			}
			if attempt < 5 {
				wait := time.Duration(350+rand.Intn(400)) * time.Millisecond
				if vkCallsIsFlood(err) {
					wait = 3*time.Second + time.Duration(rand.Intn(3000))*time.Millisecond
				} else if vkCallsIsStaleAnonToken(err) {
					wait = 800*time.Millisecond + time.Duration(rand.Intn(700))*time.Millisecond
				}
				select {
				case <-ctx.Done():
					return "", "", nil, ctx.Err()
				case <-time.After(wait):
				}
			}
		}
		if vkCallsShouldEscalateCaptcha(lastVKCallsErr) {
			log.Printf("[STREAM %d] [VK Auth] LEGACY_ESCALATE_CAPTCHA — host should switch to legacy captcha (%s)", streamID, describeVKCallsFailure(lastVKCallsErr))
			return "", "", nil, lastVKCallsErr
		}
		log.Printf("[STREAM %d] [VK Auth] VK Calls exhausted without captcha (%s)", streamID, describeVKCallsFailure(lastVKCallsErr))
		return "", "", nil, lastVKCallsErr
	} else {
		log.Printf("[STREAM %d] [VK Auth] Legacy mode selected, skipping VK Calls path", streamID)
	}

	var lastErr error
	jar := tlsclient.NewCookieJar()

	for attempt := 0; attempt < vkCredentialAttemptLimit; attempt++ {
		creds := vkCredentialsList[attempt%len(vkCredentialsList)]
		log.Printf("[STREAM %d] [VK Auth] Trying credentials: client_id=%s (attempt %d/%d)", streamID, creds.ClientID, attempt+1, vkCredentialAttemptLimit)

		user, pass, addrs, err := getTokenChain(ctx, link, streamID, creds, jar)

		if err == nil {
			log.Printf("[STREAM %d] [VK Auth] Success with client_id=%s", streamID, creds.ClientID)
			return user, pass, addrs, nil
		}

		lastErr = err
		log.Printf("[STREAM %d] [VK Auth] Failed with client_id=%s: %v", streamID, creds.ClientID, err)

		if callErr, ok := asCallUnavailableError(err); ok {
			return "", "", nil, callErr
		}

		if strings.Contains(err.Error(), "CAPTCHA_WAIT_REQUIRED") || strings.Contains(err.Error(), "FATAL_CAPTCHA") {
			return "", "", nil, err
		}

		if strings.Contains(err.Error(), "error_code:29") || strings.Contains(err.Error(), "error_code: 29") || strings.Contains(err.Error(), "Rate limit") {
			log.Printf("[STREAM %d] [VK Auth] Rate limit detected, trying next credentials...", streamID)
		}

		if attempt%len(vkCredentialsList) == len(vkCredentialsList)-1 && attempt+1 < vkCredentialAttemptLimit {
			wait := time.Duration(900+rand.Intn(900)) * time.Millisecond
			log.Printf("[STREAM %d] [VK Auth] Both VK credentials failed, retrying stable pair after %v...", streamID, wait)
			select {
			case <-ctx.Done():
				return "", "", nil, ctx.Err()
			case <-time.After(wait):
			}
		}
	}

	return "", "", nil, fmt.Errorf("all VK credentials failed: %w", lastErr)
}

// в”Ђв”Ђв”Ђ Token chain: anon_token в†’ getCallPreview в†’ getAnonymousToken в†’ OK session в†’ joinConversation в†’ TURN creds в”Ђв”Ђв”Ђ

func getTokenChain(ctx context.Context, link string, streamID int, creds VKCredentials, jar tlsclient.CookieJar) (string, string, []string, error) {
	profile := getRandomProfile()

	client, err := tlsclient.NewHttpClient(tlsclient.NewNoopLogger(),
		tlsclient.WithTimeoutSeconds(20),
		tlsclient.WithClientProfile(profiles.Chrome_146),
		tlsclient.WithCookieJar(jar),
		tlsclient.WithDialer(newVkDirectDialer()),
	)
	if err != nil {
		return "", "", nil, fmt.Errorf("failed to initialize tls_client: %w", err)
	}

	name := generateName()
	escapedName := neturl.QueryEscape(name)

	log.Printf("[STREAM %d] [VK Auth] Identity - Name: %s | UA: %s", streamID, name, profile.UserAgent)

	doRequest := func(data string, url string) (resp map[string]interface{}, err error) {
		parsedURL, err := neturl.Parse(url)
		if err != nil {
			return nil, fmt.Errorf("parse request URL: %w", err)
		}
		domain := parsedURL.Hostname()

		req, err := fhttp.NewRequestWithContext(ctx, "POST", url, bytes.NewBuffer([]byte(data)))
		if err != nil {
			return nil, err
		}

		req.Host = domain
		applyBrowserProfileFhttp(req, profile)
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Accept", "*/*")
		req.Header.Set("Origin", "https://vk.ru")
		req.Header.Set("Referer", "https://vk.ru/")
		req.Header.Set("Sec-Fetch-Site", "same-site")
		req.Header.Set("Sec-Fetch-Mode", "cors")
		req.Header.Set("Sec-Fetch-Dest", "empty")
		req.Header.Set("Priority", "u=1, i")

		httpResp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer func() {
			if closeErr := httpResp.Body.Close(); closeErr != nil {
				log.Printf("close response body: %s", closeErr)
			}
		}()

		body, err := io.ReadAll(httpResp.Body)
		if err != nil {
			return nil, err
		}

		err = json.Unmarshal(body, &resp)
		if err != nil {
			return nil, err
		}
		return resp, nil
	}

	// Step 1: get_anonym_token
	data := fmt.Sprintf("client_id=%s&token_type=messages&client_secret=%s&version=1&app_id=%s", creds.ClientID, creds.ClientSecret, creds.ClientID)
	resp, err := doRequest(data, "https://login.vk.ru/?act=get_anonym_token")
	if err != nil {
		return "", "", nil, err
	}
	dataMap, ok := resp["data"].(map[string]interface{})
	if !ok {
		return "", "", nil, fmt.Errorf("unexpected anon token response: %v", resp)
	}
	token1, ok := dataMap["access_token"].(string)
	if !ok {
		return "", "", nil, fmt.Errorf("missing access_token in response: %v", resp)
	}

	vkDelayRandom(100, 150)

	// Step 2: getCallPreview (mimics real VK client behavior)
	data = fmt.Sprintf("vk_join_link=https://vk.ru/call/join/%s&fields=photo_200&access_token=%s", link, token1)
	resp, err = doRequest(data, "https://api.vk.ru/method/calls.getCallPreview?v=5.275&client_id="+creds.ClientID)
	if err != nil {
		log.Printf("[STREAM %d] [VK Auth] Warning: getCallPreview failed: %v", streamID, err)
	} else if callErr := fatalCallError(resp); callErr != nil {
		log.Printf("[STREAM %d] [VK Auth] getCallPreview returned non-retryable call error: %v", streamID, callErr)
		return "", "", nil, callErr
	}

	vkDelayRandom(200, 400)

	// Step 3: getAnonymousToken (with captcha handling)
	data = fmt.Sprintf("vk_join_link=https://vk.ru/call/join/%s&name=%s&access_token=%s", link, escapedName, token1)
	urlAddr := fmt.Sprintf("https://api.vk.ru/method/calls.getAnonymousToken?v=5.275&client_id=%s", creds.ClientID)

	var token2 string
	var savedProfile *SavedProfile
	savedProfile, _ = LoadProfileFromDisk()

	for attempt := 0; ; attempt++ {
		resp, err = doRequest(data, urlAddr)
		if err != nil {
			return "", "", nil, err
		}

		if errObj, hasErr := resp["error"].(map[string]interface{}); hasErr {
			if callErr := fatalCallError(resp); callErr != nil {
				log.Printf("[STREAM %d] [VK Auth] getAnonymousToken returned non-retryable call error: %v", streamID, callErr)
				return "", "", nil, callErr
			}

			captchaErr := parseVkCaptchaError(errObj)
			if captchaErr != nil && captchaErr.RedirectURI != "" && captchaErr.SessionToken != "" {
				if attempt >= 3 {
					log.Printf("[STREAM %d] [Captcha] Max attempts reached", streamID)
					globalCaptchaLockout.Store(time.Now().Add(60 * time.Second).Unix())
					return "", "", nil, fmt.Errorf("CAPTCHA_WAIT_REQUIRED")
				}

				successToken, solveErr := solveCaptchaBySelectedMode(ctx, streamID, attempt+1, captchaErr, client, profile, savedProfile, token1)
				if solveErr != nil {
					log.Printf("[STREAM %d] [Captcha] Solve failed: %v", streamID, solveErr)
					globalCaptchaLockout.Store(time.Now().Add(60 * time.Second).Unix())
					return "", "", nil, fmt.Errorf("CAPTCHA_WAIT_REQUIRED")
				}

				captchaAttempt := captchaErr.CaptchaAttempt
				if captchaAttempt == "0" || captchaAttempt == "" {
					captchaAttempt = "1"
				}

				data = fmt.Sprintf("vk_join_link=https://vk.ru/call/join/%s&name=%s&captcha_key=&captcha_sid=%s&is_sound_captcha=0&success_token=%s&captcha_ts=%s&captcha_attempt=%s&access_token=%s",
					link, escapedName, captchaErr.CaptchaSid, neturl.QueryEscape(successToken), captchaErr.CaptchaTs, captchaAttempt, token1)
				continue
			}
			return "", "", nil, fmt.Errorf("VK API error: %v", errObj)
		}

		respMap, okLoop := resp["response"].(map[string]interface{})
		if !okLoop {
			return "", "", nil, fmt.Errorf("unexpected getAnonymousToken response: %v", resp)
		}
		token2, okLoop = respMap["token"].(string)
		if !okLoop {
			return "", "", nil, fmt.Errorf("missing token in response: %v", resp)
		}
		break
	}

	vkDelayRandom(100, 150)

	// Step 4: OK.ru anonymLogin
	sessionData := fmt.Sprintf(`{"version":2,"device_id":"%s","client_version":1.1,"client_type":"SDK_JS"}`, uuid.New())
	data = fmt.Sprintf("session_data=%s&method=auth.anonymLogin&format=JSON&application_key=CGMMEJLGDIHBABABA", neturl.QueryEscape(sessionData))
	resp, err = doRequest(data, "https://calls.okcdn.ru/fb.do")
	if err != nil {
		return "", "", nil, err
	}
	token3, ok := resp["session_key"].(string)
	if !ok {
		return "", "", nil, fmt.Errorf("missing session_key in response: %v", resp)
	}

	vkDelayRandom(100, 150)

	// Step 5: joinConversationByLink в†’ TURN creds
	data = fmt.Sprintf("joinLink=%s&isVideo=false&protocolVersion=5&capabilities=2F7F&anonymToken=%s&method=vchat.joinConversationByLink&format=JSON&application_key=CGMMEJLGDIHBABABA&session_key=%s", link, token2, token3)
	resp, err = doRequest(data, "https://calls.okcdn.ru/fb.do")
	if err != nil {
		return "", "", nil, err
	}

	tsRaw, ok := resp["turn_server"].(map[string]interface{})
	if !ok {
		return "", "", nil, fmt.Errorf("missing turn_server in response: %v", resp)
	}
	user, ok := tsRaw["username"].(string)
	if !ok {
		return "", "", nil, fmt.Errorf("missing username in turn_server")
	}
	pass, ok := tsRaw["credential"].(string)
	if !ok {
		return "", "", nil, fmt.Errorf("missing credential in turn_server")
	}
	urlsRaw, ok := tsRaw["urls"].([]interface{})
	if !ok || len(urlsRaw) == 0 {
		return "", "", nil, fmt.Errorf("missing or empty urls in turn_server")
	}

	log.Printf("[STREAM %d] [VK Auth] TURN urls (%d total):", streamID, len(urlsRaw))
	for i, u := range urlsRaw {
		log.Printf("[STREAM %d] [VK Auth]   [%d] %v", streamID, i, u)
	}

	var addresses []string
	for _, u := range urlsRaw {
		urlStr, ok := u.(string)
		if !ok {
			continue
		}
		address, err := validatedTURNURL(urlStr)
		if err != nil {
			continue
		}
		addresses = append(addresses, address)
	}

	if len(addresses) == 0 {
		return "", "", nil, fmt.Errorf("no valid TURN addresses found")
	}

	return user, pass, addresses, nil
}

func solveCaptchaBySelectedMode(
	ctx context.Context,
	streamID int,
	attempt int,
	captchaErr *VkCaptchaError,
	client tlsclient.HttpClient,
	profile Profile,
	savedProfile *SavedProfile,
	anonToken string,
) (string, error) {
	switch getCaptchaMode() {
	case "manual":
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] MANUAL: СЂСѓС‡РЅРѕР№ WebView (attempt %d)", streamID, attempt)
		return requestWebViewCaptcha(streamID, captchaErr, "manual", captchaManualWebViewTimeout)
	case "wv":
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] WBV: СЂРµР¶РёРј РёР· РЅР°СЃС‚СЂРѕРµРє Android (attempt %d)", streamID, attempt)
		return requestWebViewCaptcha(streamID, captchaErr, "selected", captchaSelectedWebViewTimeout)
	case "rjs-only":
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] RJS-ONLY: Go v2 Р±РµР· WebView (attempt %d)", streamID, attempt)
		return solveVkCaptchaV2Attempts(ctx, captchaErr, client, profile, savedProfile, anonToken, 4)
	case "rjs":
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] RJS: Go v2 РІС‹Р±СЂР°РЅ РІ РЅР°СЃС‚СЂРѕР№РєР°С… (attempt %d)", streamID, attempt)
		token, solveErr := solveVkCaptchaV2Attempts(ctx, captchaErr, client, profile, savedProfile, anonToken, 2)
		if solveErr == nil {
			return token, nil
		}
		if ctx.Err() != nil {
			return "", solveErr
		}
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] RJS: РѕС€РёР±РєР°, fallback РЅР° WBV Auto: %v", streamID, solveErr)
		return requestWebViewCaptcha(streamID, captchaErr, "auto", captchaAutoWebViewTimeout)
	}

	// AUTO: СЃСЂР°Р·Сѓ WBV Auto вЂ” Go v2 СЃР¶РёРіР°РµС‚ session_token РґРѕ С‚РѕРіРѕ, РєР°Рє WebView СѓСЃРїРµРІР°РµС‚.
	log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: WBV Auto (timeout %s, attempt %d)", streamID, captchaAutoWebViewTimeout, attempt)

	token, solveErr := requestWebViewCaptcha(streamID, captchaErr, "auto", captchaAutoWebViewTimeout)
	if solveErr == nil {
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: WBV Auto СЂРµС€РёР» РєР°РїС‡Сѓ", streamID)
		return token, nil
	}
	if ctx.Err() != nil {
		return "", solveErr
	}
	lastErr := solveErr
	if isWebViewCaptchaTimeout(solveErr) {
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: WBV Auto timeout", streamID)
	} else {
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: WBV Auto РѕС€РёР±РєР°: %v", streamID, solveErr)
	}

	log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: Р°РІС‚Рѕ РЅРµ РїСЂРѕС€Р»Рѕ, РѕС‚РєСЂС‹РІР°РµРј СЂСѓС‡РЅРѕР№ WebView", streamID)
	token, solveErr = requestWebViewCaptcha(streamID, captchaErr, "manual", captchaManualWebViewTimeout)
	if solveErr == nil {
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] AUTO: СЂСѓС‡РЅРѕР№ WebView СЂРµС€РёР» РєР°РїС‡Сѓ", streamID)
		return token, nil
	}
	if lastErr != nil {
		return "", fmt.Errorf("automatic captcha chain failed: %w; manual fallback failed: %v", lastErr, solveErr)
	}
	return "", solveErr
}

func requestWebViewCaptcha(streamID int, captchaErr *VkCaptchaError, mode string, timeout time.Duration) (string, error) {
	if CaptchaResultChan == nil || captchaErr == nil || captchaErr.RedirectURI == "" || captchaErr.SessionToken == "" {
		return "", fmt.Errorf("webview captcha data is incomplete")
	}
	mode = strings.ToLower(strings.TrimSpace(mode))
	if mode != "manual" && mode != "selected" {
		mode = "auto"
	}
	if timeout <= 0 {
		timeout = captchaAutoWebViewTimeout
	}

	drainCaptchaResult()
	fmt.Printf("CAPTCHA_SOLVE|%s|%s|%s\n", mode, captchaErr.RedirectURI, captchaErr.SessionToken)

	waitCtx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	select {
	case result := <-CaptchaResultChan:
		result = strings.TrimSpace(result)
		if result == "" {
			return "", fmt.Errorf("webview captcha returned empty result")
		}
		lowerResult := strings.ToLower(result)
		if lowerResult == "error:timeout" {
			return "", fmt.Errorf("webview captcha timed out")
		}
		if strings.HasPrefix(lowerResult, "error:") {
			return "", fmt.Errorf("webview captcha failed: %s", result)
		}
		log.Printf("[STREAM %d] [РљРђРџР§Рђ] WBV: %s solve succeeded", streamID, mode)
		return result, nil
	case <-waitCtx.Done():
		return "", fmt.Errorf("webview captcha timed out")
	}
}

func isWebViewCaptchaTimeout(err error) bool {
	return err != nil && strings.Contains(strings.ToLower(err.Error()), "timed out")
}

// ─── GetCreds returns TURN credentials for a given stream ───

// GetCreds возвращает креды вместе с их сроком: он приходит из того же
// источника, что и сам набор, и не читается отдельно из файла кэша.
func GetCreds(ctx context.Context, link string, streamID int) (user, pass string, urls []string, expiresAt time.Time, err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[FATAL] panic GetCreds stream %d: %v", streamID, r)
			err = fmt.Errorf("creds panic: %v", r)
		}
	}()
	if getVKAuthMode() == vkAuthModeTeams {
		creds, teamsErr := fetchTeamsCredentials(ctx, link, streamID)
		if teamsErr != nil {
			return "", "", nil, time.Time{}, teamsErr
		}
		return creds.Username, creds.Password, creds.ServerAddrs, creds.ExpiresAt, nil
	}
	user, pass, urls, err = getVkCredsCached(ctx, link, streamID)
	if err != nil {
		return "", "", nil, time.Time{}, err
	}
	return user, pass, urls, time.Time{}, nil
}

// dropTeamsCredsOnAuthError сбрасывает сохранённые Teams-креды слота, если TURN
// отклонил их как недействительные (437/441/442).
func dropTeamsCredsOnAuthError(slot string) {
	if getVKAuthMode() != vkAuthModeTeams {
		return
	}
	dropTeamsStored(teamsSlotID(slot))
}

// в”Ђв”Ђв”Ђ DNS dialer setup в”Ђв”Ђв”Ђ

var androidSysDNSServers []string

func setAndroidSysDNSServers(csv string) {
	androidSysDNSServers = nil
	for _, part := range strings.Split(csv, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if !strings.Contains(part, ":") {
			part = net.JoinHostPort(part, "53")
		}
		if isYandexDNSAddress(part) {
			continue
		}
		androidSysDNSServers = append(androidSysDNSServers, part)
	}
}

func setupGlobalResolver() {
	// РџРѕСЂСЏРґРѕРє: Yandex (С‡Р°СЃС‚Рѕ РІ Р±РµР»С‹С… СЃРїРёСЃРєР°С…) в†’ DNS РѕРїРµСЂР°С‚РѕСЂР° (sys-dns) в†’ netd в†’ Р·Р°РїСЂРѕС€РµРЅРЅС‹Р№.
	//
	// Р’РђР–РќРћ: РґР»СЏ РєР°Р¶РґРѕРіРѕ DNS-СЃРµСЂРІРµСЂР° СЃРЅР°С‡Р°Р»Р° РїСЂРѕР±СѓРµРј TCP/53 вЂ” СЌС‚Рѕ СЂРµР°Р»СЊРЅРѕРµ СЂСѓРєРѕРїРѕР¶Р°С‚РёРµ,
	// РїРѕСЌС‚РѕРјСѓ РЅРµРґРѕСЃС‚СѓРїРЅС‹Р№ СЃРµСЂРІРµСЂ (РЅР°РїСЂРёРјРµСЂ, Yandex РїРѕСЃР»Рµ СЃРјРµРЅС‹ СЃРµС‚Рё/Р·РІРѕРЅРєР° РЅР° LTE СЃ
	// Р±РµР»С‹Рј СЃРїРёСЃРєРѕРј) РґР°С‘С‚ РѕС€РёР±РєСѓ СЃРѕРµРґРёРЅРµРЅРёСЏ, Рё РјС‹ РєРѕСЂСЂРµРєС‚РЅРѕ РїРµСЂРµС…РѕРґРёРј Рє СЃР»РµРґСѓСЋС‰РµРјСѓ.
	// РЎС‚Р°СЂС‹Р№ РєРѕРґ РґС‘СЂРіР°Р» СЃРЅР°С‡Р°Р»Р° UDP: UDP-В«dialВ» СѓСЃРїРµС€РµРЅ РјРіРЅРѕРІРµРЅРЅРѕ (Р±РµР· СЂСѓРєРѕРїРѕР¶Р°С‚РёСЏ),
	// РїРѕСЌС‚РѕРјСѓ РІСЃРµРіРґР° РІРѕР·РІСЂР°С‰Р°Р»СЃСЏ РїРµСЂРІС‹Р№ СЃРµСЂРІРµСЂ, Р·Р°РїСЂРѕСЃ РїРѕС‚РѕРј С‚Р°Р№РјР°СѓС‚РёР», Р° fallback РЅР°
	// sys-dns/netd РќРРљРћР“Р”Рђ РЅРµ СЃСЂР°Р±Р°С‚С‹РІР°Р» в†’ "lookup login.vk.ru: i/o timeout".
	dialer := physicalTransportDialer(net.Dialer{
		// Р’СЂРµРјСЏ РЅР° TCP-СЂСѓРєРѕРїРѕР¶Р°С‚РёРµ Рє DNS-СЃРµСЂРІРµСЂСѓ. Р”РѕСЃС‚Р°С‚РѕС‡РЅРѕ РґР»СЏ LTE, РЅРѕ РєРѕСЂРѕС‚РєРѕ,
		// С‡С‚РѕР±С‹ РїСЂРё РЅРµРґРѕСЃС‚СѓРїРЅРѕРј СЃРµСЂРІРµСЂРµ Р±С‹СЃС‚СЂРѕ СѓР№С‚Рё РЅР° СЃР»РµРґСѓСЋС‰РёР№.
		Timeout:   1500 * time.Millisecond,
		KeepAlive: 30 * time.Second,
	}, bindPhysicalTransport)
	yandexDNSServers := []string{"77.88.8.8:53", "77.88.8.1:53"}
	netdFallback := []string{"127.0.0.1:53", "[::1]:53"}

	if len(androidSysDNSServers) > 0 {
		log.Printf("[DNS] resolver: yandex в†’ sys-dns=%v в†’ netd (tcp-first)", androidSysDNSServers)
	} else {
		log.Printf("[DNS] resolver: yandex в†’ netd в†’ system (tcp-first)")
	}

	net.DefaultResolver = &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			var lastErr error
			// TCP-first: СЂСѓРєРѕРїРѕР¶Р°С‚РёРµ РїРѕРґС‚РІРµСЂР¶РґР°РµС‚, С‡С‚Рѕ СЃРµСЂРІРµСЂ СЂРµР°Р»СЊРЅРѕ РґРѕСЃС‚РёР¶РёРј.
			// UDP РїСЂРѕР±СѓРµРј С‚РѕР»СЊРєРѕ РµСЃР»Рё TCP-РїРѕСЂС‚ СЏРІРЅРѕ Р·Р°РєСЂС‹С‚ (connection refused) вЂ”
			// С‚РѕРіРґР° СЃРµСЂРІРµСЂ В«Р¶РёРІВ», РЅРѕ Р±РµР· TCP/53; С‚Р°Р№РјР°СѓС‚ TCP С‚СЂР°РєС‚СѓРµРј РєР°Рє
			// РЅРµРґРѕСЃС‚СѓРїРЅРѕСЃС‚СЊ Рё РёРґС‘Рј Рє СЃР»РµРґСѓСЋС‰РµРјСѓ СЃРµСЂРІРµСЂСѓ.
			tryDial := func(server string) (net.Conn, error) {
				conn, err := dialer.DialContext(ctx, "tcp", server)
				if err == nil {
					return conn, nil
				}
				lastErr = err
				if isConnRefused(err) {
					if uc, uerr := dialer.DialContext(ctx, "udp", server); uerr == nil {
						return uc, nil
					} else {
						lastErr = uerr
					}
				}
				return nil, lastErr
			}

			for _, dns := range yandexDNSServers {
				if conn, err := tryDial(dns); err == nil {
					return conn, nil
				}
			}

			for _, dns := range androidSysDNSServers {
				if conn, err := tryDial(dns); err == nil {
					return conn, nil
				}
			}

			for _, dns := range netdFallback {
				if conn, err := tryDial(dns); err == nil {
					return conn, nil
				}
			}

			address = strings.TrimSpace(address)
			if address != "" && !isYandexDNSAddress(address) {
				conn, err := dialer.DialContext(ctx, network, address)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			if lastErr == nil {
				lastErr = fmt.Errorf("no DNS server reachable")
			}
			return nil, lastErr
		},
	}
}

// isConnRefused РѕРїСЂРµРґРµР»СЏРµС‚, С‡С‚Рѕ СЃРµСЂРІРµСЂ РґРѕСЃС‚РёР¶РёРј, РЅРѕ TCP-РїРѕСЂС‚ Р·Р°РєСЂС‹С‚
// (С‚РѕРіРґР° РёРјРµРµС‚ СЃРјС‹СЃР» РїРѕРїСЂРѕР±РѕРІР°С‚СЊ UDP). РўР°Р№РјР°СѓС‚/РЅРµС‚ РјР°СЂС€СЂСѓС‚Р° вЂ” СЌС‚Рѕ
// РЅРµРґРѕСЃС‚СѓРїРЅРѕСЃС‚СЊ, Рё РјС‹ РїРµСЂРµС…РѕРґРёРј Рє СЃР»РµРґСѓСЋС‰РµРјСѓ DNS-СЃРµСЂРІРµСЂСѓ.
func isConnRefused(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true
	}
	return strings.Contains(strings.ToLower(err.Error()), "connection refused")
}

func isYandexDNSAddress(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		host = address
	}
	host = strings.Trim(host, "[]")
	return host == "77.88.8.8" || host == "77.88.8.1"
}
