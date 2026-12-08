package main

import (
	"errors"
	"strings"
	"testing"
)

func TestRejectedUserTokenAPI(t *testing.T) {
	if !rejectedUserTokenAPI(5, "User authorization failed") {
		t.Fatal("code 5")
	}
	if !rejectedUserTokenAPI(0, "access_token has expired") {
		t.Fatal("expired")
	}
	if rejectedUserTokenAPI(10, "Internal server error") {
		t.Fatal("temporary API error")
	}
	err := rejectUserToken(5)
	if !errors.Is(err, errVKUserTokenRejected) || !strings.Contains(err.Error(), "VK_USER_TOKEN_REJECTED") {
		t.Fatalf("err %v", err)
	}
}
