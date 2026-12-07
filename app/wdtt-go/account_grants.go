package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"sort"
	"sync"
)

const maxAccountGrants = 15

var accountGrants *accountGrantBroker

type accountGrantFetch func(ctx context.Context, link string, attempt int) (user, pass string, urls []string, err error)

type storedAccountGrant struct {
	user string
	pass string
	urls []string
}

type accountGrantBroker struct {
	mu       sync.Mutex
	link     string
	issued   []storedAccountGrant
	seen     map[string]struct{}
	fetch    accountGrantFetch
	attempts int
	// lastErr — последняя причина, по которой набор не получен.
	lastErr error
}

// vkAccountGrantsEnabled — запасной режим: выбран vk-account и есть токен аккаунта.
// Один звонок аккаунта выдаёт до maxAccountGrants разных наборов TURN-кредов.
func vkAccountGrantsEnabled() bool {
	return getVKAuthMode() == vkAuthModeAccount && hasVKUserAccessToken()
}

func newAccountGrantBroker(link string, fetch accountGrantFetch) *accountGrantBroker {
	return &accountGrantBroker{
		link:  link,
		seen:  make(map[string]struct{}),
		fetch: fetch,
	}
}

func accountGrantKey(user, pass string, urls []string) string {
	sorted := append([]string(nil), urls...)
	sort.Strings(sorted)
	sum := sha256.New()
	sum.Write([]byte(user))
	sum.Write([]byte{0})
	sum.Write([]byte(pass))
	for _, url := range sorted {
		sum.Write([]byte{0})
		sum.Write([]byte(url))
	}
	return hex.EncodeToString(sum.Sum(nil))
}

func fetchLiveAccountGrant(ctx context.Context, link string, attempt int) (string, string, []string, error) {
	return getVKCredsViaVKCallsPath(ctx, link, 9000+attempt)
}

// differentFrom returns a TURN grant whose servers are not the paused set.
// One call can issue up to 15 unique grants. A repeated username and server
// list does not count as a new grant.
func (b *accountGrantBroker) differentFrom(ctx context.Context, paused []string) (*Credentials, bool) {
	if b == nil || b.fetch == nil {
		return nil, false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for {
		if ctx.Err() != nil {
			return nil, false
		}
		for _, grant := range b.issued {
			if len(paused) > 0 && sameTURNURLSet(grant.urls, paused) {
				continue
			}
			return grantCredentials(grant), true
		}
		if b.attempts >= maxAccountGrants {
			return nil, false
		}
		b.attempts++
		attempt := b.attempts
		user, pass, urls, err := b.fetch(ctx, b.link, attempt)
		if err != nil || len(urls) == 0 {
			// Причина отказа нужна в журнале: «нет нового набора TURN» не
			// говорит, отверг ли VK доступ или не нашёлся TURN в ответе.
			if err == nil {
				err = errors.New("turn_server.urls empty")
			}
			log.Printf("[КЛИЕНТ] Набор TURN %d/%d не получен: %v", attempt, maxAccountGrants, describeVKCallsFailure(err))
			b.lastErr = err
			return nil, false
		}
		key := accountGrantKey(user, pass, urls)
		if _, exists := b.seen[key]; exists {
			log.Printf("[КЛИЕНТ] Набор TURN %d/%d повторяет предыдущий", attempt, maxAccountGrants)
			continue
		}
		b.seen[key] = struct{}{}
		grant := storedAccountGrant{user: user, pass: pass, urls: cloneStringSlice(urls)}
		b.issued = append(b.issued, grant)
		if len(paused) > 0 && sameTURNURLSet(urls, paused) {
			log.Printf("[КЛИЕНТ] Набор TURN %d/%d с теми же адресами, ищем дальше", len(b.issued), maxAccountGrants)
			continue
		}
		log.Printf("[КЛИЕНТ] Набор TURN %d/%d, адресов %d", len(b.issued), maxAccountGrants, len(urls))
		return grantCredentials(grant), true
	}
}

func grantCredentials(grant storedAccountGrant) *Credentials {
	return &Credentials{
		User:     grant.user,
		Pass:     grant.pass,
		TurnURLs: cloneStringSlice(grant.urls),
	}
}

// lastFailure возвращает причину, по которой последний набор не получен.
func (b *accountGrantBroker) lastFailure() error {
	if b == nil {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.lastErr
}
