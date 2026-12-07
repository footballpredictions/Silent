package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"sync"
)

// scriptedTeamsPost отвечает по URL (для fb.do — по method из формы) и
// запоминает каждый запрос, чтобы проверить параметры цепочки.
type scriptedTeamsPost struct {
	responses map[string]string
	requests  map[string]url.Values
	now       time.Time
}

func (s *scriptedTeamsPost) post(_ context.Context, rawURL, _ string, body string, headers map[string]string) (map[string]interface{}, string, error) {
	key := rawURL
	if strings.HasSuffix(rawURL, "fb.do") {
		key = "method:" + formValue(body, "method")
	}
	if s.requests == nil {
		s.requests = make(map[string]url.Values)
	}
	if strings.Contains(body, "=") {
		s.requests[key], _ = url.ParseQuery(body)
	}
	aimsid := headers["X-Teams-Aimsid"]
	if aimsid != "" {
		if s.requests[key] == nil {
			s.requests[key] = url.Values{}
		}
		s.requests[key].Set("_aimsid", aimsid)
	}
	resp, ok := s.responses[key]
	if !ok {
		return nil, "", errors.New("unexpected request " + key)
	}
	var out map[string]interface{}
	if err := json.Unmarshal([]byte(resp), &out); err != nil {
		return nil, "", err
	}
	return out, s.now.UTC().Format(time.RFC1123), nil
}

func formValue(body, key string) string {
	values, err := url.ParseQuery(body)
	if err != nil {
		return ""
	}
	return values.Get(key)
}

func teamsChainResponses(expiryUnix int64) map[string]string {
	return map[string]string{
		vkTeamsBaseURL + "/rapi/auth/guest":           `{"results":{"token":"guest-token","sn":"123@guest"}}`,
		vkTeamsBaseURL + "/wim/aim/startSession":      `{"aimsid":"aim-1"}`,
		vkTeamsBaseURL + "/rapi/okcalls/getAuthToken": `{"results":{"token":"calls-token"}}`,
		"method:auth.anonymLogin":                     `{"session_key":"ok-session"}`,
		"method:vchat.startConversation":              `{"join_link":"https://vk.ru/call/join/abc","turn_server":{"urls":["turn:1.2.3.4:19302?transport=udp","turn:5.6.7.8:19302"],"username":"` + itoa64(expiryUnix) + `:user","credential":"pass"}}`,
	}
}

func itoa64(v int64) string {
	return strconv.FormatInt(v, 10)
}

// Цепочка из пяти шагов проходит, параметры запросов совпадают с описанием
// протокола, в ответ приходят TURN-креды со сроком около 8 часов.
func TestTeamsMintChain(t *testing.T) {
	now := time.Now()
	expires := now.Add(8 * time.Hour)
	s := &scriptedTeamsPost{responses: teamsChainResponses(expires.Unix()), now: now}

	creds, err := mintTeamsCredentials(context.Background(), s.post, func() time.Time { return now })
	if err != nil {
		t.Fatalf("mint: %v", err)
	}
	if creds.Username == "" || creds.Password != "pass" {
		t.Fatalf("unexpected creds: %+v", creds)
	}
	if len(creds.ServerAddrs) != 2 || creds.ServerAddrs[0] != "1.2.3.4:19302" {
		t.Fatalf("unexpected addresses: %v", creds.ServerAddrs)
	}

	got := time.Until(creds.ExpiresAt)
	if got < 7*time.Hour+45*time.Minute || got > 8*time.Hour {
		t.Fatalf("expiry out of range: %v", got)
	}

	sess := s.requests[vkTeamsBaseURL+"/wim/aim/startSession"]
	if sess.Get("k") != vkTeamsWimKey || sess.Get("clientName") != "webVKTeams" || sess.Get("a") != "guest-token" {
		t.Fatalf("startSession params: %v", sess)
	}
	if got := s.requests[vkTeamsBaseURL+"/rapi/okcalls/getAuthToken"].Get("_aimsid"); got != "aim-1" {
		t.Fatalf("getAuthToken aimsid header: %q", got)
	}
	convo := s.requests["method:vchat.startConversation"]
	if convo.Get("protocolVersion") != "6" || convo.Get("createJoinLink") != "true" || convo.Get("anonymToken") != "calls-token" {
		t.Fatalf("startConversation params: %v", convo)
	}
	var sessionData map[string]interface{}
	if err := json.Unmarshal([]byte(s.requests["method:auth.anonymLogin"].Get("session_data")), &sessionData); err != nil {
		t.Fatalf("session_data: %v", err)
	}
	if sessionData["version"] != float64(3) || sessionData["client_type"] != "SDK_JS" || sessionData["auth_token"] != "calls-token" {
		t.Fatalf("session_data: %v", sessionData)
	}
}

// Переподключение берёт сохранённые креды и не регистрирует нового гостя.
func TestTeamsFetchReusesStoredCreds(t *testing.T) {
	dir := t.TempDir()
	prevDir, prevPost := vkTeamsStoreDir, teamsNewPost
	defer func() { vkTeamsStoreDir, teamsNewPost = prevDir, prevPost }()
	resetTeamsStateForTest(t)
	setTeamsStoreDir(dir)

	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		calls++
		s := &scriptedTeamsPost{responses: teamsChainResponses(now.Add(8 * time.Hour).Unix()), now: now}
		return s.post, nil
	}

	first, err := fetchTeamsCredentials(context.Background(), "slot-a", 1)
	if err != nil || calls != 1 {
		t.Fatalf("first fetch: err=%v calls=%d", err, calls)
	}
	teamsMarkReady(teamsSlotID("slot-a"))
	second, err := fetchTeamsCredentials(context.Background(), "slot-a", 2)
	if err != nil || calls != 1 {
		t.Fatalf("second fetch must reuse: err=%v calls=%d", err, calls)
	}
	if first.Username != second.Username || first.Password != second.Password {
		t.Fatalf("creds differ: %q vs %q", first.Username, second.Username)
	}
}

// Просроченные креды не переиспользуются: запрашиваем новые.
func TestTeamsFetchDoesNotReuseExpired(t *testing.T) {
	dir := t.TempDir()
	prevDir, prevPost := vkTeamsStoreDir, teamsNewPost
	defer func() { vkTeamsStoreDir, teamsNewPost = prevDir, prevPost }()
	resetTeamsStateForTest(t)
	setTeamsStoreDir(dir)

	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		calls++
		expiry := now.Add(8 * time.Hour)
		if calls == 1 {
			expiry = now.Add(5 * time.Minute)
		}
		s := &scriptedTeamsPost{responses: teamsChainResponses(expiry.Unix()), now: now}
		return s.post, nil
	}

	if _, err := fetchTeamsCredentials(context.Background(), "slot-a", 1); err != nil {
		t.Fatalf("first: %v", err)
	}
	teamsMarkReady(teamsSlotID("slot-a"))
	if _, err := fetchTeamsCredentials(context.Background(), "slot-a", 2); err != nil {
		t.Fatalf("second: %v", err)
	}
	if calls != 2 {
		t.Fatalf("expired creds must not be reused, calls=%d", calls)
	}
}

// После rate limit регистрации прекращаются и минуту не повторяются.
func TestTeamsRateLimitLocksOut(t *testing.T) {
	prevPost := teamsNewPost
	defer func() { teamsNewPost = prevPost }()
	resetTeamsStateForTest(t)

	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		calls++
		s := &scriptedTeamsPost{responses: map[string]string{
			vkTeamsBaseURL + "/rapi/auth/guest": `{"error":"rate limit"}`,
		}, now: now}
		return s.post, nil
	}

	if _, err := fetchTeamsCredentials(context.Background(), "slot-a", 1); err == nil {
		t.Fatal("expected rate limit error")
	}
	if calls != 1 {
		t.Fatalf("must stop after rate limit, calls=%d", calls)
	}
	if _, err := fetchTeamsCredentials(context.Background(), "slot-a", 2); err == nil || !strings.Contains(err.Error(), "rate limit") && !strings.Contains(err.Error(), "пауза") {
		t.Fatalf("expected lockout, got %v", err)
	}
	if calls != 1 {
		t.Fatalf("lockout must not register guests, calls=%d", calls)
	}
}

func resetTeamsStateForTest(t *testing.T) {
	t.Helper()
	teamsMu.Lock()
	teamsLastFetch = time.Time{}
	teamsLockedUntil = time.Time{}
	teamsRecent = nil
	teamsMu.Unlock()
	// Билет регистрации не должен остаться занятым от предыдущего теста.
	select {
	case <-teamsRegister:
	default:
	}
	setVKAuthMode(vkAuthModeTeams)
}

// Слоты независимы: временный VPN (плейсхолдер) и четыре основных звонка —
// пять разных гостей и звонков, каждый со своим кэшем.
func TestTeamsSlotsAreIndependent(t *testing.T) {
	dir := t.TempDir()
	prevDir, prevPost, prevDelay := vkTeamsStoreDir, teamsNewPost, teamsRetryDelay
	defer func() { vkTeamsStoreDir, teamsNewPost, teamsRetryDelay = prevDir, prevPost, prevDelay }()
	resetTeamsStateForTest(t)
	setTeamsStoreDir(dir)
	teamsRetryDelay = time.Millisecond

	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		calls++
		s := &scriptedTeamsPost{responses: teamsChainResponses(now.Add(8 * time.Hour).Unix()), now: now}
		return s.post, nil
	}

	slots := []string{"vkteams", "vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6", "vkteams-7"}
	seen := make(map[int]bool)
	for i, slot := range slots {
		creds, err := fetchTeamsCredentials(context.Background(), slot, i+1)
		if err != nil {
			t.Fatalf("slot %s: %v", slot, err)
		}
		id := teamsSlotID(slot)
		if seen[id] {
			t.Fatalf("slot %s shares cache id %d", slot, id)
		}
		if id != i {
			t.Fatalf("slot %s: cache id %d, want %d", slot, id, i)
		}
		seen[id] = true
		teamsMarkReady(id)
		_ = creds
	}
	if calls != len(slots) {
		t.Fatalf("expected %d guests, got %d", len(slots), calls)
	}
}

// После обновления (схема слотов 4 → 6) кэш старой версии не переиспользуется:
// иначе новые слоты не создаются, пока старые креды не истекут (до 8 часов).
func TestTeamsOldSchemaCacheIsDiscarded(t *testing.T) {
	dir := t.TempDir()
	prevDir, prevPost, prevDelay := vkTeamsStoreDir, teamsNewPost, teamsRetryDelay
	defer func() { vkTeamsStoreDir, teamsNewPost, teamsRetryDelay = prevDir, prevPost, prevDelay }()
	resetTeamsStateForTest(t)
	setTeamsStoreDir(dir)
	teamsRetryDelay = time.Millisecond

	// Кэш от прошлой сборки: версия 1, пять слотов, ещё живые.
	old := teamsStoredFile{Version: 1, Caches: map[string]teamsStoredCreds{}}
	for id := 0; id < 5; id++ {
		old.Caches[strconv.Itoa(id)] = teamsStoredCreds{
			Username: "1796000000:old", Password: "old", ServerAddrs: []string{"turn:1.1.1.1:3478"}, ExpiresAt: time.Now().Add(8 * time.Hour).Unix(),
		}
	}
	raw, err := json.Marshal(old)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "teams_creds.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		calls++
		s := &scriptedTeamsPost{responses: teamsChainResponses(now.Add(8 * time.Hour).Unix()), now: now}
		return s.post, nil
	}
	// Даже слот 0, который был в старом кэше, должен получить нового гостя.
	if _, err := fetchTeamsCredentials(context.Background(), "vkteams", 1); err != nil {
		t.Fatalf("fetch: %v", err)
	}
	if calls != 1 {
		t.Fatalf("old-schema cache must be discarded, calls=%d", calls)
	}
	if _, err := os.Stat(filepath.Join(dir, "teams_creds.json")); err != nil {
		t.Fatalf("new cache not written: %v", err)
	}
}

// Группы стартуют одновременно (iOS) и несколько слотов регистрируются
// параллельно. Регистрации должны идти по одной: каждая группа получает свой
// набор, ни одна не регистрирует гостя дважды, и никто не ждёт в очереди дольше
// интервала между регистрациями.
func TestTeamsParallelSlotsRegisterOnceEachAndDoNotQueueBehindTheNetwork(t *testing.T) {
	dir := t.TempDir()
	prevDir, prevPost, prevDelay := vkTeamsStoreDir, teamsNewPost, teamsRetryDelay
	defer func() { vkTeamsStoreDir, teamsNewPost, teamsRetryDelay = prevDir, prevPost, prevDelay }()
	resetTeamsStateForTest(t)
	setTeamsStoreDir(dir)
	teamsRetryDelay = time.Millisecond

	// Перекрытие измеряется на реальной сети: первый запрос каждой
	// регистрации — создание гостя. Клиент создаётся до билета, поэтому по
	// его созданию судить о параллельности нельзя.
	const mintTime = 150 * time.Millisecond
	var mu sync.Mutex
	inside, maxInside := 0, 0
	calls := 0
	now := time.Now()
	teamsNewPost = func() (teamsPost, error) {
		s := &scriptedTeamsPost{responses: teamsChainResponses(now.Add(8 * time.Hour).Unix()), now: now}
		return s.post, nil
	}
	prevGuestPost := teamsGuestHook
	teamsGuestHook = func() {
		mu.Lock()
		calls++
		inside++
		if inside > maxInside {
			maxInside = inside
		}
		mu.Unlock()
		time.Sleep(mintTime)
		mu.Lock()
		inside--
		mu.Unlock()
	}
	defer func() { teamsGuestHook = prevGuestPost }()

	slots := []string{"vkteams", "vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6"}
	results := make([]error, len(slots))
	var wg sync.WaitGroup
	began := time.Now()
	for i, slot := range slots {
		wg.Add(1)
		go func(i int, slot string) {
			defer wg.Done()
			creds, err := fetchTeamsCredentials(context.Background(), slot, i+1)
			if err == nil && (creds.Username == "" || len(creds.ServerAddrs) == 0) {
				err = errors.New("empty credentials")
			}
			results[i] = err
		}(i, slot)
	}
	wg.Wait()
	elapsed := time.Since(began)

	for i, err := range results {
		if err != nil {
			t.Fatalf("slot %s: %v", slots[i], err)
		}
	}
	mu.Lock()
	gotCalls, gotMax := calls, maxInside
	mu.Unlock()
	if gotCalls != len(slots) {
		t.Fatalf("registered %d guests for %d slots: a slot registered twice or skipped the cache", gotCalls, len(slots))
	}
	if gotMax != 1 {
		t.Fatalf("%d registrations ran at the same time; they must go one at a time", gotMax)
	}
	// Билет держится всю попытку: слот сначала ждёт конца предыдущей
	// регистрации, затем дочитывает интервал до vkTeamsMinInterval от её начала.
	// Шесть попыток занимают шесть интервалов. Пока мьютекс держался на время
	// сети, группа, простоявшая в очереди дольше бюджета кредов, сдавалась и
	// возвращалась через 5–10 секунд.
	if mintTime >= vkTeamsMinInterval {
		t.Fatalf("test mint %v must be shorter than the interval %v", mintTime, vkTeamsMinInterval)
	}
	sequential := time.Duration(len(slots)) * vkTeamsMinInterval
	if elapsed > sequential+600*time.Millisecond {
		t.Fatalf("parallel fetch took %v, want about %v: groups queued behind the network", elapsed, sequential)
	}
}
