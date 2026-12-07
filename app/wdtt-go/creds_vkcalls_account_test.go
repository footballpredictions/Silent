package main

import (
	"net/url"
	"strings"
	"testing"
)

// Присоединение к звонку аккаунта должно нести anonymToken. Без него VK
// отклоняет запрос кодом 9005, как для анонимного входа.
func TestAccountJoinCarriesTheAnonymToken(t *testing.T) {
	form := accountJoinForm("AbC_123-xyz", "join token+&=", "session/123")
	values, err := url.ParseQuery(form)
	if err != nil {
		t.Fatalf("form does not parse: %v", err)
	}
	if got := values.Get("anonymToken"); got != "join token+&=" {
		t.Fatalf("anonymToken = %q, want the token from anonymLogin", got)
	}
	if got := values.Get("session_key"); got != "session/123" {
		t.Fatalf("session_key = %q", got)
	}
	if got := values.Get("joinLink"); got != "AbC_123-xyz" {
		t.Fatalf("joinLink = %q", got)
	}
	if got := values.Get("method"); got != "vchat.joinConversationByLink" {
		t.Fatalf("method = %q", got)
	}
	if strings.Contains(form, "anonymToken=&") || strings.HasSuffix(form, "anonymToken=") {
		t.Fatal("anonymToken is empty: VK would treat the join as anonymous")
	}
}
