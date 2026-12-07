package main

import (
	"context"
	"testing"
	"time"
)

// Токен аккаунта не должен включать запасной путь сам по себе: только
// явный режим vk-account. В режиме teams токен (если и попал в процесс)
// ничего не меняет — основной путь остаётся VK Teams.
func TestAccountTokenDoesNotAffectTeamsMode(t *testing.T) {
	prevMode, prevToken, prevGrants := getVKAuthMode(), getVKUserAccessToken(), accountGrants
	defer func() {
		setVKAuthMode(prevMode)
		setVKUserAccessToken(prevToken)
		accountGrants = prevGrants
	}()

	setVKAuthMode(vkAuthModeTeams)
	setVKUserAccessToken("stray-token")
	accountGrants = nil
	if vkAccountGrantsEnabled() {
		t.Fatal("teams mode must not enable account grants even with a token")
	}

	setVKAuthMode(vkAuthModeAccount)
	setVKUserAccessToken("")
	if vkAccountGrantsEnabled() {
		t.Fatal("vk-account without a token must not enable account grants")
	}

	setVKAuthAccessTokenForTest("token-1")
	if !vkAccountGrantsEnabled() {
		t.Fatal("vk-account with a token must enable account grants")
	}
	_ = context.Background()
	_ = time.Now()
}

func setVKAuthAccessTokenForTest(token string) { setVKUserAccessToken(token) }
