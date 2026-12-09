package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestVKLoginPageCarriesTheAuthQuery(t *testing.T) {
	agent := &Agent{}
	agent.vk = &vkSession{client: &http.Client{
		Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     http.Header{"Location": []string{"https://id.vk.com/auth?app_id=7793118&return_auth_hash=abc&redirect_uri=https%3A%2F%2Foauth.vk.com%2Fblank.html"}},
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    r,
			}, nil
		}),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	req := httptest.NewRequest(http.MethodGet, "/cgi-bin/silent-api/vk", nil)
	rec := httptest.NewRecorder()
	agent.serveVK(rec, req)
	body := rec.Body.String()
	if !strings.Contains(body, "Открываем вход VK") || !strings.Contains(body, `location.replace("/cgi-bin/silent-api/vk?`) || !strings.Contains(body, "app_id=7793118") {
		t.Fatal(body)
	}
	if strings.Contains(body, "Location.prototype") || strings.Contains(vkHook, "Location.prototype") {
		t.Fatal("hook overrides the page address")
	}
}

func TestPermanentTokenIgnoresATemporaryLogin(t *testing.T) {
	if permanentToken("https://oauth.vk.ru/blank.html#access_token=vk1.a.real-token&expires_in=0") != "vk1.a.real-token" {
		t.Fatal("permanent")
	}
	if permanentToken("https://oauth.vk.ru/blank.html#access_token=vk1.a.shortlived&expires_in=3600") != "" {
		t.Fatal("temporary was accepted")
	}
	if vkAllowed("https://vk.com.evil.com/") || vkAllowed("http://vk.com/") {
		t.Fatal("host")
	}
}

func TestCallInStatusDoesNotContainTheToken(t *testing.T) {
	dir := t.TempDir()
	agent := &Agent{path: filepath.Join(dir, "silent.json")}
	agent.vk = &vkSession{client: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"error":{"error_msg":"no"}}`)), Header: make(http.Header), Request: r}, nil
	})}}
	if err := agent.beginCallIn("vk1.a.real-token"); err != nil {
		t.Fatal(err)
	}
	agent.session().gen++
	encoded, _ := json.Marshal(agent.callInStatus())
	if strings.Contains(string(encoded), "real-token") || strings.Contains(agent.panelLogText(), "real-token") {
		t.Fatal("token leaked")
	}
	if _, err := os.Stat(agent.tokenFile()); err != nil {
		t.Fatal(err)
	}
}

func TestExclusionLineIsReceivedOnlyAfterTheList(t *testing.T) {
	waiting := exclusionDelivery(true, false, false)
	if waiting["delivery"] != "waiting" {
		t.Fatal(waiting)
	}
	loading := exclusionDelivery(true, true, false)
	if loading["delivery"] != "loading" {
		t.Fatal(loading)
	}
	received := exclusionDelivery(true, true, true)
	if received["delivery"] != "received" || received["ru_direct"] != true {
		t.Fatal(received)
	}
	off := exclusionDelivery(false, true, true)
	if off["delivery"] != "waiting" || off["ru_direct"] != false {
		t.Fatal(off)
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (fn roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }
