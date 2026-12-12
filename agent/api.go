package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var publicAPIs = []string{"http://87.58.213.193:9100", "http://78.17.74.27:9100", "http://192.177.26.38:9100", "http://89.37.192.241:9100", "https://89-125-188-100.nip.io", "https://89.125.188.100"}

type apiError struct {
	Code int
	Body json.RawMessage
}

func (e *apiError) Error() string {
	var v struct {
		Detail any `json:"detail"`
	}
	if json.Unmarshal(e.Body, &v) == nil && v.Detail != nil {
		return fmt.Sprint(v.Detail)
	}
	return fmt.Sprintf("Сервер ответил %d", e.Code)
}

func (a *Agent) call(ctx context.Context, method, path string, body any) (json.RawMessage, error) {
	return a.callBases(ctx, a.apiBases(), method, path, body)
}

func (a *Agent) initPayment(ctx context.Context, body any) (json.RawMessage, error) {
	for _, base := range a.apiBases() {
		target := []string{base}
		if base != tunnelAPI {
			// Preview is read-only. A lost init response may already have created an invoice.
			if _, err := a.callBases(ctx, target, "POST", "/api/payments/preview", body); err != nil {
				var rejection *apiError
				if errors.As(err, &rejection) || ctx.Err() != nil {
					return nil, err
				}
				continue
			}
		}
		return a.callBases(ctx, target, "POST", "/api/payments/init", body)
	}
	return nil, fmt.Errorf("Сервер оплаты недоступен. Повторите попытку")
}

func (a *Agent) apiBases() []string {
	a.mu.RLock()
	connected := a.connected
	held := a.bootstrapHeld
	a.mu.RUnlock()
	if (connected || held) && a.apiPathReady() {
		return []string{tunnelAPI}
	}
	return append([]string(nil), a.bases...)
}

func (a *Agent) apiPathReady() bool {
	a.mu.RLock()
	stale := a.bootstrapHeld && a.bootstrapStale && !a.connected
	a.mu.RUnlock()
	if stale {
		return false
	}
	if a.pathReady != nil {
		return a.pathReady()
	}
	return a.tunnelReady()
}

func (a *Agent) probeBootstrapAPI(ctx context.Context) error {
	// A standby cell can answer /api/health even when it cannot reach accounts.
	// Probe the profile route without sending any account credentials.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, tunnelAPI+"/api/users/me", nil)
	if err != nil {
		return err
	}
	res, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var response struct {
		Detail string `json:"detail"`
	}
	if res.StatusCode != http.StatusUnauthorized ||
		json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&response) != nil ||
		response.Detail != "Not authenticated" {
		return errors.New("API временного канала не подтвердил готовность")
	}
	return nil
}

func (a *Agent) callBases(ctx context.Context, bases []string, method, path string, body any) (json.RawMessage, error) {
	a.mu.RLock()
	token := a.cfg.Token
	a.mu.RUnlock()
	var payload []byte
	if body != nil {
		var err error
		payload, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
	}
	// Confirmation follows replacement of the temporary interface. An idle
	// connection to the same API address can still belong to the old tunnel.
	// Use a fresh pool for this POST and never replay it on a timeout.
	client := a.client
	if method == http.MethodPost && path == "/api/vpn/connect" {
		fresh := *client
		transport := client.Transport
		if transport == nil {
			transport = http.DefaultTransport
		}
		if tr, ok := transport.(*http.Transport); ok {
			isolated := tr.Clone()
			isolated.DisableKeepAlives = true
			fresh.Transport = isolated
		}
		if fresh.Timeout == 8*time.Second {
			fresh.Timeout = 20 * time.Second
		}
		client = &fresh
	}
	var last unavailableAPI
	for _, base := range bases {
		// Use the same token snapshot as the outgoing headers, including on failover.
		if (token != "" || strings.HasPrefix(path, "/api/auth/")) && base != tunnelAPI && !strings.HasPrefix(base, "https://") {
			continue
		}
		req, err := http.NewRequestWithContext(ctx, method, base+path, bytes.NewReader(payload))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-App-Version", version)
		req.Header.Set("X-Device-Owned-Hashes", "1")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := client.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			last = unavailableAPI{cause: err}
			continue
		}
		b, readErr := io.ReadAll(io.LimitReader(res.Body, 2<<20))
		res.Body.Close()
		// Access/subscription failures are authoritative; never fail over to bypass them.
		if res.StatusCode >= 400 && res.StatusCode < 500 {
			if !json.Valid(b) {
				b = json.RawMessage(`{"detail":"Сервер отклонил запрос"}`)
			}
			return nil, &apiError{res.StatusCode, b}
		}
		if readErr != nil || !json.Valid(b) || res.StatusCode < 200 || res.StatusCode >= 300 {
			last = unavailableAPI{status: res.StatusCode, cause: readErr}
			continue
		}
		return b, nil
	}
	return nil, &last
}

func (a *Agent) deviceBody() map[string]string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return map[string]string{"device_fingerprint": a.cfg.Fingerprint, "device_type": "pc", "device_name": "Keenetic " + a.model, "bootstrap_hash": bootstrapHash, "app_version": version}
}
func (a *Agent) fpQuery() string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return url.QueryEscape(a.cfg.Fingerprint)
}

func (a *Agent) login(ctx context.Context, body map[string]any) (any, error) {
	a.op.Lock()
	defer a.op.Unlock()
	committed := false
	defer func() {
		if !committed {
			a.mu.Lock()
			a.cfg.Token, a.cfg.RefreshToken, a.cfg.Email = "", "", ""
			a.mu.Unlock()
			_ = a.persist()
		}
	}()
	// Login credentials may leave the router only through WireGuard or verified HTTPS.
	bases := a.apiBases()
	raw, err := a.callBases(ctx, bases, "POST", "/api/auth/login", body)
	if err != nil {
		a.logLoginFailure("авторизация", err)
		return nil, err
	}
	var v struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	if json.Unmarshal(raw, &v) != nil || len(strings.Split(v.Access, ".")) != 3 {
		return nil, fmt.Errorf("Сервер не вернул сессию")
	}
	a.mu.Lock()
	a.cfg.Token, a.cfg.RefreshToken = v.Access, v.Refresh
	a.mu.Unlock()
	profile, err := a.callBases(ctx, bases, "GET", "/api/users/me", nil)
	if err != nil {
		a.logLoginFailure("загрузка профиля", err)
		var rejection *apiError
		if errors.As(err, &rejection) {
			return nil, err
		}
		return nil, errors.New("Вход подтверждён, но профиль недоступен. Повторите попытку")
	}
	var p struct {
		Email string `json:"email"`
	}
	if json.Unmarshal(profile, &p) != nil || p.Email == "" {
		return nil, fmt.Errorf("Сервер не вернул аккаунт")
	}
	a.mu.Lock()
	a.cfg.Email = p.Email
	a.mu.Unlock()
	if err = a.persist(); err != nil {
		return nil, err
	}
	committed = true
	_, _ = a.callBases(ctx, bases, "POST", "/api/vpn/device/register", a.deviceBody())
	return map[string]any{"email": p.Email, "profile": profile, "lan_ip": a.cfg.LANIP, "lan_url": a.lanURL(), "router_name": "Keenetic " + a.model, "connected": a.isConnected()}, nil
}

func (a *Agent) logLoginFailure(stage string, err error) {
	var rejection *apiError
	if errors.As(err, &rejection) {
		a.panelLog(fmt.Sprintf("Вход: %s, ответ API %d", stage, rejection.Code))
		return
	}
	var unavailable *unavailableAPI
	if errors.As(err, &unavailable) && unavailable.status == 0 {
		a.mu.Lock()
		if a.bootstrapHeld && !a.connected {
			a.bootstrapStale = true
		}
		a.mu.Unlock()
	}
	a.panelLog("Вход: " + stage + ", API недоступен")
}

func (a *Agent) callSession(ctx context.Context, method, path string, body any) (json.RawMessage, error) {
	raw, err := a.call(ctx, method, path, body)
	if failure, ok := err.(*apiError); ok && failure.Code == 401 {
		if refreshErr := a.refresh(ctx); refreshErr != nil {
			return nil, refreshErr
		}
		return a.call(ctx, method, path, body)
	}
	return raw, err
}

func (a *Agent) refresh(ctx context.Context) error {
	a.mu.RLock()
	token := a.cfg.RefreshToken
	access := a.cfg.Token
	a.mu.RUnlock()
	if token == "" {
		return &apiError{401, json.RawMessage(`{"detail":"Войдите в аккаунт"}`)}
	}
	raw, err := a.call(ctx, "POST", "/api/auth/refresh", map[string]string{"refresh_token": token})
	if err != nil {
		return err
	}
	var v struct {
		Access  string `json:"access_token"`
		Refresh string `json:"refresh_token"`
	}
	if json.Unmarshal(raw, &v) == nil && v.Access != "" {
		a.mu.Lock()
		if a.cfg.Token != access || a.cfg.RefreshToken != token {
			a.mu.Unlock()
			return nil
		}
		a.cfg.Token = v.Access
		if v.Refresh != "" {
			a.cfg.RefreshToken = v.Refresh
		}
		a.mu.Unlock()
		return a.persist()
	}
	return fmt.Errorf("Не удалось обновить сессию. Повторите попытку")
}

func newHTTPClient() *http.Client {
	return &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }}
}
