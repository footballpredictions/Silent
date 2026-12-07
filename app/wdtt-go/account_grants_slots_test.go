package main

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
)

// После входа через аккаунт основной VPN идёт по нескольким звонкам, как на
// VK Teams по нескольким слотам. Каждый звонок отдаёт наборы TURN только
// своим группам: иначе все группы стоят в очереди к одному звонку и основной
// VPN набирает 27 воркеров вместо 63.
func TestEachAccountCallServesItsOwnGroups(t *testing.T) {
	prev := accountGrants
	defer func() { accountGrants = prev }()

	links := []string{"call-a", "call-b", "call-c", "call-d", "call-e", "call-f"}
	var mu sync.Mutex
	fetched := map[string]int{}
	accountGrants = newAccountGrantBrokers(links, func(_ context.Context, link string, _ int) (string, string, []string, error) {
		mu.Lock()
		fetched[link]++
		mu.Unlock()
		return "user-" + link, "pass", []string{"turn:" + link + ":3478"}, nil
	})

	if len(accountGrants) != len(links) {
		t.Fatalf("expected a broker for each of %d account calls, got %d", len(links), len(accountGrants))
	}

	// Шесть групп, по одной на звонок, берут набор одновременно.
	var wg sync.WaitGroup
	var wrong atomic.Int32
	for _, link := range links {
		wg.Add(1)
		go func(link string) {
			defer wg.Done()
			creds, ok := accountGrants.forSlot(link).differentFrom(context.Background(), nil)
			if !ok || creds == nil {
				wrong.Add(1)
				return
			}
			if want := []string{"turn:" + link + ":3478"}; fmt.Sprint(creds.TurnURLs) != fmt.Sprint(want) {
				wrong.Add(1)
			}
		}(link)
	}
	wg.Wait()

	if wrong.Load() != 0 {
		t.Fatalf("%d of %d groups got credentials from a foreign account call", wrong.Load(), len(links))
	}
	for _, link := range links {
		if got := fetched[link]; got != 1 {
			t.Fatalf("account call %q was asked %d times, expected exactly one grant for one group", link, got)
		}
	}
}

// Группа, чей слот не является звонком аккаунта, не должна получить чужой
// набор: она идёт своим путём (VK Teams), как и до включения CALL IN.
func TestGroupOutsideTheAccountCallsGetsNoBroker(t *testing.T) {
	set := newAccountGrantBrokers([]string{"call-a"}, func(context.Context, string, int) (string, string, []string, error) {
		t.Fatal("a Teams slot must not ask the account broker for credentials")
		return "", "", nil, nil
	})
	if set.forSlot("vkteams-3") != nil {
		t.Fatal("a VK Teams slot must not be served by an account broker")
	}
	if set.forSlot("call-a") == nil {
		t.Fatal("the account call must have a broker")
	}
	// Выключенный запасной путь: пустой набор не паникует.
	var off accountGrantSet
	if off.forSlot("call-a") != nil {
		t.Fatal("a disabled fallback must not hand out a broker")
	}
}

// Один и тот же звонок в списке дважды не даёт двух брокеров: оба слота
// делят один звонок и его лимит наборов.
func TestRepeatedAccountCallSharesOneBroker(t *testing.T) {
	set := newAccountGrantBrokers([]string{"call-a", "call-b", "call-a"}, func(context.Context, string, int) (string, string, []string, error) {
		return "u", "p", []string{"turn:x:3478"}, nil
	})
	if len(set) != 2 {
		t.Fatalf("expected 2 brokers for 3 entries with a repeat, got %d", len(set))
	}
}
