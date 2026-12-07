package main

import (
	"net/url"
	"strings"
	"testing"
)

// Присоединение к звонку аккаунта несёт anonymToken — токен звонка из шага 1.
// Он не приходит из anonymLogin: чтение этого поля из ответа обрывало путь
// на шаге 4 (parse token: expected string, got <nil>).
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

// Путь не должен читать token из ответа anonymLogin: в этом ответе его нет,
// есть только session_key. Тест закрепляет, что шаг 4 не требует token.
// (Сам запрос выполняется только на устройстве — здесь проверяется форма.)
func TestAccountJoinFormNeedsOnlyTheCallTokenAndSessionKey(t *testing.T) {
	// A join token that is the step-1 call token must survive encoding.
	form := accountJoinForm("call-hash", "vk1.a.callToken-_123", "ok-session-key")
	values, err := url.ParseQuery(form)
	if err != nil {
		t.Fatalf("form does not parse: %v", err)
	}
	if values.Get("anonymToken") != "vk1.a.callToken-_123" {
		t.Fatalf("anonymToken = %q, want the step-1 call token", values.Get("anonymToken"))
	}
	if values.Get("session_key") != "ok-session-key" {
		t.Fatalf("session_key = %q", values.Get("session_key"))
	}
}
