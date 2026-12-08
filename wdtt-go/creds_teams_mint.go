package main

import (
	"context"
	"encoding/json"
	"fmt"
	neturl "net/url"
	"strconv"
	"strings"
	"time"

	fhttp "github.com/bogdanfinn/fhttp"
	"github.com/google/uuid"
)

// mintTeamsCredentials проходит цепочку: гость → сессия → токен звонков →
// анонимный вход в OK → свой звонок.
func mintTeamsCredentials(ctx context.Context, post teamsPost, now func() time.Time) (TurnCredentials, error) {
	deviceID := uuid.NewString()
	var serverDate string

	call := func(step, url, contentType, body string, headers map[string]string) (map[string]interface{}, error) {
		resp, date, err := post(ctx, url, contentType, body, headers)
		if err != nil {
			return nil, fmt.Errorf("VK Teams %s: %w", step, err)
		}
		serverDate = date
		return resp, nil
	}
	postJSON := func(step, path string, payload interface{}, headers map[string]string) (map[string]interface{}, error) {
		body, err := json.Marshal(payload)
		if err != nil {
			return nil, fmt.Errorf("VK Teams %s: %w", step, err)
		}
		return call(step, vkTeamsBaseURL+path, "application/json", string(body), headers)
	}
	postForm := func(step, url string, form neturl.Values) (map[string]interface{}, error) {
		return call(step, url, "application/x-www-form-urlencoded", form.Encode(), nil)
	}
	need := func(step string, resp map[string]interface{}, key string) (string, error) {
		if v, ok := teamsFind(resp, key).(string); ok && v != "" {
			return v, nil
		}
		return "", fmt.Errorf("VK Teams %s: в ответе нет %s (%s)", step, key, teamsErrorSummary(resp))
	}

	// 1. Гость
	if teamsGuestHook != nil {
		teamsGuestHook()
	}
	resp, err := postJSON("guest", "/rapi/auth/guest", map[string]interface{}{
		"reqId":  fmt.Sprintf("78200-%d", now().Unix()),
		"params": map[string]interface{}{"name": generateName(), "scopes": []string{"calls/probe"}},
	}, nil)
	if err != nil {
		return TurnCredentials{}, err
	}
	guestToken, err := need("guest", resp, "token")
	if err != nil {
		return TurnCredentials{}, err
	}
	sn, err := need("guest", resp, "sn")
	if err != nil {
		return TurnCredentials{}, err
	}

	// 2. Сессия
	resp, err = postForm("startSession", vkTeamsBaseURL+"/wim/aim/startSession", neturl.Values{
		"ts":             {strconv.FormatInt(now().Unix(), 10)},
		"a":              {guestToken},
		"userSn":         {sn},
		"k":              {vkTeamsWimKey},
		"view":           {"online"},
		"clientName":     {"webVKTeams"},
		"language":       {"en-US"},
		"deviceId":       {deviceID},
		"sessionTimeout": {"2592000"},
		"assertCaps":     {"094613584C7F11D18222444553540000,0946135C4C7F11D18222444553540000"},
		"events":         {"myInfo,presence,webrtcMsg"},
	})
	if err != nil {
		return TurnCredentials{}, err
	}
	aimsid, err := need("startSession", resp, "aimsid")
	if err != nil {
		return TurnCredentials{}, err
	}

	// 3. Токен платформы звонков
	resp, err = postJSON("getAuthToken", "/rapi/okcalls/getAuthToken", map[string]interface{}{
		"reqId":  fmt.Sprintf("10711-%d", now().Unix()),
		"aimsid": aimsid,
	}, map[string]string{"X-Teams-Aimsid": aimsid})
	if err != nil {
		return TurnCredentials{}, err
	}
	authToken, err := need("getAuthToken", resp, "token")
	if err != nil {
		return TurnCredentials{}, err
	}

	// 4. Анонимный вход в OK Calls
	sessionData, err := json.Marshal(map[string]interface{}{
		"version":        3,
		"device_id":      deviceID,
		"client_version": "1.1",
		"client_type":    "SDK_JS",
		"auth_token":     authToken,
	})
	if err != nil {
		return TurnCredentials{}, fmt.Errorf("VK Teams anonymLogin: %w", err)
	}
	resp, err = postForm("anonymLogin", vkTeamsOKURL, neturl.Values{
		"method":          {"auth.anonymLogin"},
		"application_key": {vkTeamsAppKey},
		"format":          {"JSON"},
		"session_data":    {string(sessionData)},
	})
	if err != nil {
		return TurnCredentials{}, err
	}
	sessionKey, err := need("anonymLogin", resp, "session_key")
	if err != nil {
		return TurnCredentials{}, err
	}

	// 5. Свой звонок
	resp, err = postForm("startConversation", vkTeamsOKURL, neturl.Values{
		"method":          {"vchat.startConversation"},
		"application_key": {vkTeamsAppKey},
		"format":          {"JSON"},
		"session_key":     {sessionKey},
		"anonymToken":     {authToken},
		"conversationId":  {uuid.NewString()},
		"isVideo":         {"false"},
		"protocolVersion": {"6"},
		"createJoinLink":  {"true"},
	})
	if err != nil {
		return TurnCredentials{}, err
	}
	turn, ok := teamsFind(resp, "turn_server").(map[string]interface{})
	if !ok {
		return TurnCredentials{}, fmt.Errorf("VK Teams startConversation: в ответе нет turn_server (%s)", teamsErrorSummary(resp))
	}
	user, _ := turn["username"].(string)
	pass, _ := turn["credential"].(string)
	var urls []string
	if list, ok := turn["urls"].([]interface{}); ok {
		for _, item := range list {
			if s, ok := item.(string); ok {
				urls = append(urls, s)
			}
		}
	}
	addresses := turnURLsToAddresses(urls)
	if user == "" || pass == "" || len(addresses) == 0 {
		return TurnCredentials{}, fmt.Errorf("VK Teams startConversation: неполный turn_server")
	}

	return TurnCredentials{
		Username:    user,
		Password:    pass,
		ServerAddrs: addresses,
		ExpiresAt:   teamsExpiry(user, serverDate, now()),
	}, nil
}

// teamsExpiry: username начинается с unix-времени окончания по часам сервера.
// Остаток считаем по заголовку Date, чтобы неверные часы телефона не ломали
// кэш. Если время не разобрать — короткий срок, как у обычных кредов VK.
func teamsExpiry(username, serverDate string, now time.Time) time.Time {
	fallback := now.Add(credentialLifetime - cacheSafetyMargin)
	head, _, _ := strings.Cut(username, ":")
	unix, err := strconv.ParseInt(head, 10, 64)
	if err != nil {
		return fallback
	}
	serverNow := now
	if t, err := fhttp.ParseTime(serverDate); err == nil {
		serverNow = t
	}
	left := time.Unix(unix, 0).Sub(serverNow) - vkTeamsExpiryMargin
	if left <= 0 || left > vkTeamsMaxLifetime {
		return fallback
	}
	return now.Add(left)
}

// teamsFind ищет первое непустое значение ключа на любой глубине.
func teamsFind(node interface{}, key string) interface{} {
	switch v := node.(type) {
	case map[string]interface{}:
		if found, ok := v[key]; ok && found != nil && found != "" {
			return found
		}
		for _, child := range v {
			if found := teamsFind(child, key); found != nil {
				return found
			}
		}
	case []interface{}:
		for _, child := range v {
			if found := teamsFind(child, key); found != nil {
				return found
			}
		}
	}
	return nil
}

// teamsErrorSummary берёт из ответа только коды и тексты ошибок: остальное
// может содержать токены.
func teamsErrorSummary(resp map[string]interface{}) string {
	var parts []string
	for _, key := range []string{"error", "error_code", "error_msg", "code", "statusCode", "statusText", "reason"} {
		switch v := teamsFind(resp, key).(type) {
		case string:
			parts = append(parts, key+"="+truncateVKCallsLog(v, 120))
		case float64:
			parts = append(parts, key+"="+strconv.FormatInt(int64(v), 10))
		}
	}
	if len(parts) == 0 {
		return "без кода ошибки"
	}
	return strings.Join(parts, ", ")
}

// isTeamsRateLimit узнаёт ограничение VK по числу регистраций.
func isTeamsRateLimit(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "rate limit") || strings.Contains(s, "too many") || strings.Contains(s, "flood")
}

// turnURLsToAddresses приводит turn_server.urls из ответа VK к виду host:port.
func turnURLsToAddresses(urls []string) []string {
	var addresses []string
	for _, u := range urls {
		clean := strings.Split(strings.TrimSpace(u), "?")[0]
		address := strings.TrimPrefix(strings.TrimPrefix(clean, "turn:"), "turns:")
		if address != "" {
			addresses = append(addresses, address)
		}
	}
	return addresses
}

// teamsGuestHook вызывается перед первым запросом регистрации гостя. Нужно
// только тестам, чтобы измерить перекрытие настоящих регистраций.
var teamsGuestHook func()
