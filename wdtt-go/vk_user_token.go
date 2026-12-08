package main

import (
	"errors"
	"fmt"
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

var errVKUserTokenRejected = errors.New("VK_USER_TOKEN_REJECTED")

func rejectedUserTokenAPI(code int, message string) bool {
	switch code {
	case 5, 1114, 1116, 1117:
		return true
	}
	low := strings.ToLower(message)
	if strings.Contains(low, "user authorization failed") {
		return true
	}
	if strings.Contains(low, "access_token") &&
		(strings.Contains(low, "expired") || strings.Contains(low, "invalid")) {
		return true
	}
	return strings.Contains(low, "given to another ip") || strings.Contains(low, "ip address of the user")
}

func rejectUserToken(code int) error {
	return fmt.Errorf("%w (error_code=%d)", errVKUserTokenRejected, code)
}
