package main

import (
	"errors"
	"testing"
)

func TestVKAccountRequiredStopsGuestLogin(t *testing.T) {
	for _, code := range []interface{}{float64(960), float64(9005), "960", "9005"} {
		response := map[string]interface{}{"error": map[string]interface{}{"error_code": code}}
		inner := vkCallsAPIError(response)
		wrapped := newVKCallsFailure("messages.getCallPreview", vkCallsAPIErrorKind(inner), inner)
		for _, err := range []error{wrapped, fatalCallError(response)} {
			if !errors.Is(err, errVKAccountRequired) || vkCallsShouldRetry(err) || vkCallsShouldEscalateCaptcha(err) {
				t.Fatalf("code %v: expected terminal account requirement, got %v", code, err)
			}
			if _, unavailable := asCallUnavailableError(err); unavailable {
				t.Fatalf("code %v: login requirement marked the link as dead", code)
			}
		}
	}
}

func TestOKJoinCallNotFoundIsUnavailableWithoutCaptcha(t *testing.T) {
	inner := vkCallsOKError(map[string]interface{}{
		"error_code": float64(1107),
		"error_msg":  "EXTERNAL_API_ERROR : 9000:Call not found",
	})
	err := newVKCallsFailure("step5 vchat.joinConversationByLink", vkCallsAPIErrorKind(inner), inner)
	if _, ok := asCallUnavailableError(err); !ok {
		t.Fatalf("expected CallUnavailableError, got %v", err)
	}
	if vkCallsShouldEscalateCaptcha(err) {
		t.Fatal("Call not found must not request captcha")
	}
	if vkCallsShouldRetry(err) {
		t.Fatal("Call not found must not retry as temporary API")
	}
}

// Replay the exact VK API response that left the logged clients short of a group.
func TestVKCallsInternalServerErrorRetriesWithoutCaptcha(t *testing.T) {
	for _, message := range []string{"Internal server error", "Internal server error: Unknown error, try later"} {
		t.Run(message, func(t *testing.T) {
			inner := vkCallsAPIError(map[string]interface{}{"error": map[string]interface{}{"error_code": float64(10), "error_msg": message}})
			err := newVKCallsFailure("step3 messages.getAnonymCallToken", vkCallsAPIErrorKind(inner), inner)
			if !vkCallsShouldRetry(err) {
				t.Error("temporary VK code 10 stops all nine workers instead of retrying")
			}
			if vkCallsShouldEscalateCaptcha(err) {
				t.Error("temporary VK code 10 incorrectly requests legacy/captcha restart")
			}
			if _, fatal := asCallUnavailableError(err); fatal {
				t.Error("temporary API failure must not kill the call/hash")
			}
		})
	}
}
