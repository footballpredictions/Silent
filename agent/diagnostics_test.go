package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"syscall"
	"testing"
)

func TestConnectDiagnosticsNetworkFailure(t *testing.T) {
	a := testAgent(t)
	a.panelLog("Туннель ответил")
	a.run = func(context.Context, string, ...string) error {
		return errors.New("sh: exit status 2: iptables: No chain/target/match by that name. private_key=NEVERLOG\nSVK_STAGE=SVK_N")
	}
	if err := a.network(context.Background(), "up"); err == nil {
		t.Fatal("expected failure")
	}
	log := a.panelLogText()
	if !strings.Contains(log, "Ошибка подключения") || !strings.Contains(log, "Перенаправление DNS") || !strings.Contains(log, "iptables") || strings.Contains(log, "NEVERLOG") {
		t.Fatal(log)
	}
}
func TestConfirmationUsesFreshConnection(t *testing.T) {
	first := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/vpn/device/register" {
			first <- r.RemoteAddr
		} else if r.RemoteAddr == <-first {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		_, _ = w.Write([]byte("{}"))
	}))
	defer server.Close()
	a := testAgent(t)
	for _, path := range []string{"/api/vpn/device/register", "/api/vpn/connect"} {
		if _, err := a.callBases(t.Context(), []string{server.URL}, "POST", path, nil); err != nil {
			t.Fatalf("%s shared a connection with the previous tunnel: %v", path, err)
		}
	}
}

func TestConnectAPIDiagnostics(t *testing.T) {
	for _, status := range []int{401, 403, 503, 200} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
				if status == 200 {
					w.Write([]byte("invalid NEVERLOG"))
					return
				}
				w.Write([]byte(`{"detail":"NEVERLOG"}`))
			}))
			defer server.Close()
			a := testAgent(t)
			_, err := a.callBases(context.Background(), []string{server.URL}, "POST", "/api/vpn/connect", nil)
			if err == nil {
				t.Fatal("expected API failure")
			}
			failure := a.connectionFailure("Подтверждение сессии через API", err)
			a.connectionFailure("Внешний этап", failure)
			got := a.panelLogText()
			if !strings.Contains(got, fmt.Sprintf("HTTP %d", status)) || strings.Contains(got+failure.Error(), "NEVERLOG") || strings.Count(got, "Ошибка подключения") != 1 {
				t.Fatal(got)
			}
		})
	}
}

func TestConnectDNSDiagnosticsAndClear(t *testing.T) {
	a := testAgent(t)
	err := a.connectionFailure("DNS UDP 15353", fmt.Errorf("NEVERLOG: %w", syscall.EADDRINUSE))
	if !strings.Contains(err.Error(), "порт занят") || strings.Contains(err.Error(), "NEVERLOG") {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "http://192.168.1.1:8787/cgi-bin/silent-api/log-clear", strings.NewReader("{}"))
	r.RemoteAddr = "192.168.1.2:54321"
	r.SetBasicAuth("admin", a.cfg.AdminPassword)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	a.handler().ServeHTTP(w, r)
	if w.Code != 200 || strings.TrimSpace(a.panelLogText()) != "Лог пуст" {
		t.Fatal(w.Code, a.panelLogText())
	}
}
