package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"log"
	"sort"
	"sync"
)

const maxAccountGrants = 15

var accountGrants accountGrantSet

type accountGrantFetch func(ctx context.Context, link string, attempt int) (user, pass string, urls []string, err error)

// accountGrantSet держит брокер для каждого звонка аккаунта. Группа берёт
// брокер своего слота, поэтому каждый звонок отдаёт свои наборы TURN своим
// воркерам. Пустой набор означает, что запасной путь выключен.
type accountGrantSet map[string]*accountGrantBroker

func newAccountGrantBrokers(links []string, fetch accountGrantFetch) accountGrantSet {
	set := make(accountGrantSet, len(links))
	for _, link := range links {
		if _, exists := set[link]; !exists {
			set[link] = newAccountGrantBroker(link, fetch)
		}
	}
	return set
}

// forSlot возвращает брокер звонка аккаунта, на который идёт эта группа.
// Вызов на пустом наборе безопасен и возвращает nil.
func (s accountGrantSet) forSlot(link string) *accountGrantBroker {
	return s[link]
}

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
			log.Printf("[КЛИЕНТ] Набор TURN %d/%d не получен", attempt, maxAccountGrants)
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
