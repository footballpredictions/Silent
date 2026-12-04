package main

import (
	"os"
	"strings"
	"sync"
)

const vkUserAccessTokenEnv = "WDTT_VK_ACCESS_TOKEN"

var (
	vkUserTokenMu    sync.RWMutex
	vkUserTokenValue string
)

func setVKUserAccessToken(token string) {
	vkUserTokenMu.Lock()
	vkUserTokenValue = strings.TrimSpace(token)
	vkUserTokenMu.Unlock()
}

func getVKUserAccessToken() string {
	vkUserTokenMu.RLock()
	token := vkUserTokenValue
	vkUserTokenMu.RUnlock()
	if token != "" {
		return token
	}
	return strings.TrimSpace(os.Getenv(vkUserAccessTokenEnv))
}

func hasVKUserAccessToken() bool {
	return getVKUserAccessToken() != ""
}
