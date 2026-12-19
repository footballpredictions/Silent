package main

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestPaymentLeaseRejectsExpiredAndExtendedDeadlines(t *testing.T) {
	now := time.Unix(1000, 0)
	for _, test := range []struct {
		expiry int64
		want   bool
	}{{1000, false}, {1001, true}, {1120, true}, {1121, false}} {
		lease := paymentLease{ID: strings.Repeat("a", 32), ExpiresAt: test.expiry}
		if _, ok := lease.deadline(now); ok != test.want {
			t.Fatalf("expiry %d: allowed %t, want %t", test.expiry, ok, test.want)
		}
	}
}

func TestPaymentLeaseVerifierFailsClosed(t *testing.T) {
	oldURL, oldSecret := backendURL, internalSecret
	t.Cleanup(func() { backendURL, internalSecret = oldURL, oldSecret })
	var status atomic.Int32
	status.Store(http.StatusOK)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/vpn/internal/payment-vpn-lease" || r.Header.Get("X-Internal-Secret") != "fixture" {
			t.Error("wrong privileged verification request")
		}
		w.WriteHeader(int(status.Load()))
		fmt.Fprintf(w, `{"lease_id":%q,"expires_at":%d}`, strings.Repeat("b", 32), time.Now().Add(time.Minute).Unix())
	}))
	defer server.Close()
	backendURL, internalSecret = server.URL, "fixture"
	if _, err := fetchPaymentLease(context.Background(), "boot:pay:fixture"); err != nil {
		t.Fatal(err)
	}
	for _, code := range []int{http.StatusForbidden, http.StatusServiceUnavailable} {
		status.Store(int32(code))
		if _, err := fetchPaymentLease(context.Background(), "boot:pay:fixture"); err == nil {
			t.Fatalf("HTTP %d granted payment VPN access", code)
		}
	}
}

func TestPaymentFirewallKernelLease(t *testing.T) {
	if os.Getenv("WDTT_NFT_INTEGRATION") != "1" {
		t.Skip("requires an isolated Linux network namespace with nftables")
	}
	if err := nftPayment(paymentFirewallRules([]string{"10.66.0.2"}, nil, nil, nil)); err != nil {
		t.Fatal(err)
	}
	if err := nftPayment("add element ip silent_temporary_vpn leased { 10.66.254.2 timeout 1500ms }\n"); err != nil {
		t.Fatal(err)
	}
	contains := func() bool {
		out, err := exec.Command("nft", "list", "set", "ip", "silent_temporary_vpn", "leased").CombinedOutput()
		if err != nil {
			t.Fatalf("list lease entries: %v: %s", err, out)
		}
		return strings.Contains(string(out), "10.66.254.2")
	}
	if !contains() {
		t.Fatal("payment address missing before the deadline")
	}
	deadline := time.Now().Add(2 * time.Second)
	for contains() {
		if time.Now().After(deadline) {
			t.Fatal("kernel kept allowing the address after expiration")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestPaymentFirewallDropsPacketsAfterLease(t *testing.T) {
	peerNS := os.Getenv("WDTT_NFT_CLIENT_NS")
	if peerNS == "" {
		t.Skip("requires an isolated Linux network namespace and a peer on the payment subnet")
	}
	if err := nftPayment(paymentFirewallRules(nil, nil, nil, nil)); err != nil {
		t.Fatal(err)
	}
	api := &http.Server{Addr: "10.66.66.1:8000", Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})}
	listener, err := net.Listen("tcp4", api.Addr)
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	go api.Serve(listener)
	works := func() bool {
		return exec.Command("nsenter", "--net", "--target", peerNS,
			"curl", "--noproxy", "*", "-fsS", "--max-time", ".5", "http://10.66.66.1:8000/").Run() == nil
	}
	if works() {
		t.Fatal("payment traffic got through before the server granted a lease")
	}
	if err := nftPayment("add element ip silent_temporary_vpn leased { 10.66.254.2 timeout 1s }\n"); err != nil {
		t.Fatal(err)
	}
	if !works() {
		t.Fatal("the payment API was unreachable with the lease")
	}
	time.Sleep(time.Second)
	if works() {
		t.Fatal("traffic still reached the payment API after the kernel lease expired")
	}
}

func TestTemporaryVPNFirewallLimitsBothDirectionsAndSeparatesGuest(t *testing.T) {
	rules := paymentFirewallRules([]string{"10.66.0.2"}, []string{"192.0.2.1"}, []string{"192.0.2.2"}, []string{"192.0.2.3"})
	for _, expected := range []string{
		"flags timeout", "ip saddr 10.66.254.0/24 ip saddr != @leased drop",
		"ip daddr 10.66.254.0/24 ip daddr != @leased drop",
		"ip saddr @guest ip daddr @guest_https tcp dport 443 accept",
		"ip saddr 10.66.254.0/24 ip daddr @payment_https tcp dport 443 accept",
		"ip saddr 10.66.254.0/24 ip daddr 10.66.66.1 tcp dport 8000 accept",
		"ip saddr @guest drop", "ip saddr 10.66.254.0/24 drop",
	} {
		if !strings.Contains(rules, expected) {
			t.Error("missing rule", expected)
		}
	}
	if strings.Index(rules, "ip saddr != @leased drop") > strings.Index(rules, "ip daddr @payment_https tcp") {
		t.Fatal("payment traffic could be allowed before the lease check")
	}
}
