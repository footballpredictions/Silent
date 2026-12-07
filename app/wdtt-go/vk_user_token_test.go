package main

import (
	"strings"
	"testing"
)

func TestVKUserAccessTokenPrefersExplicitValue(t *testing.T) {
	t.Setenv(vkUserAccessTokenEnv, "from-env")
	setVKUserAccessToken("from-memory")
	if got := getVKUserAccessToken(); got != "from-memory" {
		t.Fatalf("got %q", got)
	}
	setVKUserAccessToken("")
	if got := getVKUserAccessToken(); got != "from-env" {
		t.Fatalf("env fallback got %q", got)
	}
}

func TestHasVKUserAccessToken(t *testing.T) {
	t.Setenv(vkUserAccessTokenEnv, "")
	setVKUserAccessToken("")
	if hasVKUserAccessToken() {
		t.Fatal("empty token should be absent")
	}
	setVKUserAccessToken("token")
	if !hasVKUserAccessToken() {
		t.Fatal("expected token")
	}
	setVKUserAccessToken("")
}

func TestAccountGetCallTokenUsesKateClient(t *testing.T) {
	got := vkAccountGetCallTokenURL("api.vk.ru")
	if got != "https://api.vk.ru/method/messages.getCallToken?v=5.285&client_id=6287487" {
		t.Fatalf("got %q", got)
	}
	if strings.Contains(got, "8093730") {
		t.Fatal("anonymous calls client must not be used for account session")
	}
}

func TestValidatedOKApiURL(t *testing.T) {
	if got := validatedOKApiURL("https://calls.okcdn.ru"); got != "https://calls.okcdn.ru/fb.do" {
		t.Fatalf("got %q", got)
	}
	if got := validatedOKApiURL("https://vk.ru/feed"); got != DEFAULT_OK_API {
		t.Fatalf("unsafe url kept: %q", got)
	}
	if got := validatedOKApiURL("https://api.ok.ru/fb.do?next=https://evil.example"); got != DEFAULT_OK_API {
		t.Fatalf("query kept: %q", got)
	}
}
