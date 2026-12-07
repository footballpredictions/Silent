package main

import (
	"context"
	"errors"
	"testing"
)

func TestOneCallGrantSkipsSameServers(t *testing.T) {
	calls := 0
	broker := newAccountGrantBroker("call", func(ctx context.Context, link string, attempt int) (string, string, []string, error) {
		if ctx.Err() != nil || link != "call" || attempt != calls+1 {
			t.Fatalf("fetch ctx=%v link=%s attempt=%d calls=%d", ctx.Err(), link, attempt, calls)
		}
		calls++
		switch calls {
		case 1:
			return "user-a", "secret-a", []string{"turn:203.0.113.10:3478"}, nil
		case 2:
			return "user-a", "secret-a", []string{"turn:203.0.113.10:3478"}, nil
		case 3:
			return "user-b", "secret-b", []string{"turn:203.0.113.10:3478"}, nil
		default:
			return "user-c", "secret-c", []string{"turn:198.51.100.8:3478"}, nil
		}
	})
	first, ok := broker.differentFrom(context.Background(), nil)
	if !ok || len(first.TurnURLs) != 1 || first.TurnURLs[0] != "turn:203.0.113.10:3478" {
		t.Fatalf("first grant = %+v ok=%v", first, ok)
	}
	next, ok := broker.differentFrom(context.Background(), first.TurnURLs)
	if !ok || next.TurnURLs[0] != "turn:198.51.100.8:3478" || next.User != "user-c" {
		t.Fatalf("next grant = %+v ok=%v", next, ok)
	}
	if calls != 4 {
		t.Fatalf("fetched %d grants, want 4", calls)
	}
}

func TestOneCallGrantGivesUpWhenServersStayTheSame(t *testing.T) {
	calls := 0
	broker := newAccountGrantBroker("call", func(context.Context, string, int) (string, string, []string, error) {
		calls++
		return "user", "secret", []string{"turn:203.0.113.10:3478"}, nil
	})
	_, ok := broker.differentFrom(context.Background(), []string{"turn:203.0.113.10:3478"})
	if ok || calls != maxAccountGrants {
		t.Fatalf("same servers ok=%v calls=%d", ok, calls)
	}
}

func TestOneCallGrantStopsWhenTheCallFails(t *testing.T) {
	calls := 0
	broker := newAccountGrantBroker("call", func(context.Context, string, int) (string, string, []string, error) {
		calls++
		return "", "", nil, errors.New("vk недоступен")
	})
	if _, ok := broker.differentFrom(context.Background(), []string{"turn:203.0.113.10:3478"}); ok || calls != 1 {
		t.Fatalf("failed fetch should stop, calls=%d ok=%v", calls, ok)
	}
}
