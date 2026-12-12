//go:build linux

package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPrepareFetchReusesTemporaryTunnel(t *testing.T) {
	a := testAgent(t)
	a.bootstrapHeld = true
	a.pathReady = func() bool { return true }
	a.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "POST" || r.URL.String() != tunnelAPI+"/api/vpn/device/register" {
			t.Fatalf("unexpected preparation request: %s %s", r.Method, r.URL)
		}
		w := httptest.NewRecorder()
		_, _ = w.WriteString(`{"wdtt_password":"fixture","server_ip":"192.0.2.1","server_port":56000,"device_id":"fixture"}`)
		return w.Result(), nil
	})
	if err := a.prepareFetch(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, ok := a.readCachedConfig(); !ok || !a.bootstrapHeld || a.connected {
		t.Fatal("preparation did not cache the config or changed tunnel state")
	}
}
