package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"golang.zx2c4.com/wireguard/device"
)

const paymentDevicePrefix = "boot:pay:"
const paymentSubnet = "10.66.254.0/24"

var (
	paymentRange       = netip.MustParsePrefix(paymentSubnet)
	paymentLeaseID     = regexp.MustCompile(`^[0-9a-f]{32}$`)
	temporaryVPNPolicy *paymentFirewall
	paymentLeaseClient = &http.Client{
		Timeout:       2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
)

type paymentLease struct {
	ID        string `json:"lease_id"`
	ExpiresAt int64  `json:"expires_at"`
}

func (l paymentLease) deadline(now time.Time) (time.Time, bool) {
	deadline := time.Unix(l.ExpiresAt, 0)
	remaining := deadline.Sub(now)
	return deadline, paymentLeaseID.MatchString(l.ID) && remaining > 0 && remaining <= 120*time.Second
}

func fetchPaymentLease(ctx context.Context, ref string) (paymentLease, error) {
	var lease paymentLease
	if backendURL == "" || internalSecret == "" || len(ref) > 160 {
		return lease, errors.New("payment lease verification unavailable")
	}
	body, err := json.Marshal(map[string]string{"device_id": ref})
	if err != nil {
		return lease, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(backendURL, "/")+"/api/vpn/internal/payment-vpn-lease", bytes.NewReader(body))
	if err != nil {
		return lease, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Internal-Secret", internalSecret)
	resp, err := paymentLeaseClient.Do(req)
	if err != nil {
		return lease, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return lease, errors.New("payment lease rejected")
	}
	if err := json.NewDecoder(resp.Body).Decode(&lease); err != nil {
		return lease, err
	}
	if _, ok := lease.deadline(time.Now()); !ok {
		return lease, errors.New("invalid payment lease deadline")
	}
	return lease, nil
}

// payPeers is never saved or restored. dbMutex serializes it with WireGuard peer allocation.
type paymentPeer struct {
	device   *ClientDevice
	deadline time.Time
}

type paymentFirewall struct {
	peers map[string]paymentPeer
	guest map[string]bool
	dns   string
}

func nftPayment(script string) error {
	cmd := exec.Command("nft", "-f", "-")
	cmd.Stdin = strings.NewReader(script)
	if output, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("temporary VPN firewall: %w: %s", err, output)
	}
	return nil
}

func paymentAddresses(raw string) ([]string, error) {
	var addresses []string
	for _, value := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ' ' }) {
		ip, err := netip.ParseAddr(value)
		if err != nil || !ip.Is4() || !ip.IsGlobalUnicast() {
			return nil, errors.New("temporary VPN allowlist requires unicast IPv4 addresses")
		}
		addresses = append(addresses, ip.String())
	}
	return addresses, nil
}

func paymentFirewallRules(guests, guestHTTPS, payHTTPS, dns []string) string {
	var script strings.Builder
	fmt.Fprintln(&script, "add table ip silent_temporary_vpn")
	fmt.Fprintln(&script, "delete table ip silent_temporary_vpn")
	fmt.Fprintln(&script, "add table ip silent_temporary_vpn")
	for _, named := range []struct {
		name string
		ips  []string
	}{
		{"guest", guests}, {"guest_https", guestHTTPS}, {"payment_https", payHTTPS}, {"dns", dns},
	} {
		fmt.Fprintf(&script, "add set ip silent_temporary_vpn %s { type ipv4_addr; }\n", named.name)
		if len(named.ips) > 0 {
			fmt.Fprintf(&script, "add element ip silent_temporary_vpn %s { %s }\n", named.name, strings.Join(named.ips, ", "))
		}
	}
	fmt.Fprintln(&script, "add set ip silent_temporary_vpn leased { type ipv4_addr; flags timeout; }")
	fmt.Fprintln(&script, "add chain ip silent_temporary_vpn ingress { type filter hook prerouting priority -150; policy accept; }")
	fmt.Fprintf(&script, "add rule ip silent_temporary_vpn ingress iifname %q ip saddr %s ip saddr != @leased drop\n", wgIfaceName, paymentSubnet)
	for _, pair := range [][2]string{{"@guest", "@guest_https"}, {paymentSubnet, "@payment_https"}} {
		base := fmt.Sprintf("add rule ip silent_temporary_vpn ingress iifname %q ip saddr %s", wgIfaceName, pair[0])
		fmt.Fprintf(&script, "%s ip daddr %s tcp dport 8000 accept\n", base, wgServerAddr)
		fmt.Fprintf(&script, "%s ip daddr %s tcp dport 443 accept\n", base, pair[1])
		fmt.Fprintf(&script, "%s ip daddr @dns udp dport 53 accept\n", base)
		fmt.Fprintf(&script, "%s ip daddr @dns tcp dport 53 accept\n", base)
		fmt.Fprintf(&script, "%s drop\n", base)
	}
	for _, hook := range []string{"forward", "output"} {
		fmt.Fprintf(&script, "add chain ip silent_temporary_vpn %s { type filter hook %s priority -10; policy accept; }\n", hook, hook)
		fmt.Fprintf(&script, "add rule ip silent_temporary_vpn %s oifname %q ip daddr %s ip daddr != @leased drop\n", hook, wgIfaceName, paymentSubnet)
	}
	return script.String()
}

func startPaymentFirewall() (*paymentFirewall, error) {
	if backendURL == "" || internalSecret == "" {
		return nil, errors.New("temporary VPN policy requires a backend verifier")
	}
	guestHTTPS, err := paymentAddresses(os.Getenv("WDTT_GUEST_HTTPS_IPV4"))
	if err != nil {
		return nil, err
	}
	payHTTPS, err := paymentAddresses(os.Getenv("WDTT_PAYMENT_HTTPS_IPV4"))
	if err != nil {
		return nil, err
	}
	dns, err := paymentAddresses(os.Getenv("WDTT_TEMPORARY_DNS_IPV4"))
	if err != nil {
		return nil, err
	}
	if len(dns) == 0 {
		return nil, errors.New("temporary VPN policy requires a DNS resolver")
	}
	policy := &paymentFirewall{peers: make(map[string]paymentPeer), guest: make(map[string]bool), dns: strings.Join(dns, ", ")}
	var guests []string
	for id, dev := range db.Devices {
		if dev == nil {
			continue
		}
		ip, err := netip.ParseAddr(dev.IP)
		if err != nil || !ip.Is4() || !netip.MustParsePrefix(wgServerCIDR).Contains(ip) || paymentRange.Contains(ip) {
			return nil, errors.New("saved WireGuard address conflicts with temporary VPN policy")
		}
		if isBootstrapDeviceID(id) {
			guests = append(guests, ip.String())
			policy.guest[ip.String()] = true
		}
	}
	if err := nftPayment(paymentFirewallRules(guests, guestHTTPS, payHTTPS, dns)); err != nil {
		return nil, err
	}
	return policy, nil
}

func (p *paymentFirewall) restrictGuest(id, ip string) error {
	if p == nil || !isBootstrapDeviceID(id) || p.guest[ip] {
		return nil
	}
	parsed, err := netip.ParseAddr(ip)
	if err != nil || !parsed.Is4() || !netip.MustParsePrefix(wgServerCIDR).Contains(parsed) || paymentRange.Contains(parsed) {
		return errors.New("invalid guest VPN address")
	}
	if err := nftPayment(fmt.Sprintf("add element ip silent_temporary_vpn guest { %s }\n", parsed)); err != nil {
		return err
	}
	p.guest[ip] = true
	return nil
}

func (p *paymentFirewall) allocateIP() string {
	used := make(map[string]bool, len(p.peers))
	for _, peer := range p.peers {
		used[peer.device.IP] = true
	}
	for suffix := 2; suffix <= 254; suffix++ {
		ip := fmt.Sprintf("10.66.254.%d", suffix)
		if !used[ip] {
			return ip
		}
	}
	return ""
}

func (p *paymentFirewall) open(ctx context.Context, ref string, wgDev *device.Device) (paymentPeer, error) {
	if p == nil {
		return paymentPeer{}, errors.New("payment VPN enforcement disabled")
	}
	lease, err := fetchPaymentLease(ctx, ref)
	if err != nil {
		return paymentPeer{}, err
	}
	dbMutex.Lock()
	defer dbMutex.Unlock()
	deadline, valid := lease.deadline(time.Now())
	if !valid {
		return paymentPeer{}, errors.New("payment VPN lease expired")
	}
	if peer, ok := p.peers[lease.ID]; ok {
		if peer.deadline != deadline {
			return paymentPeer{}, errors.New("payment VPN deadline changed")
		}
		return peer, nil
	}
	ip := p.allocateIP()
	if ip == "" {
		return paymentPeer{}, errors.New("payment VPN address pool full")
	}
	privateKey, publicKey, err := generateKeyPair()
	if err != nil {
		return paymentPeer{}, err
	}
	pub, err := b64ToHex(publicKey)
	if err != nil {
		return paymentPeer{}, err
	}
	remaining := time.Until(deadline).Milliseconds()
	if remaining <= 0 {
		return paymentPeer{}, errors.New("payment VPN lease expired")
	}
	if err := nftPayment(fmt.Sprintf("add element ip silent_temporary_vpn leased { %s timeout %dms }\n", ip, remaining)); err != nil {
		return paymentPeer{}, err
	}
	peer := paymentPeer{device: &ClientDevice{IP: ip, PrivKey: privateKey, PubKey: publicKey}, deadline: deadline}
	p.peers[lease.ID] = peer
	time.AfterFunc(time.Until(deadline), func() {
		dbMutex.Lock()
		defer dbMutex.Unlock()
		if err := wgDev.IpcSet(fmt.Sprintf("public_key=%s\nremove=true\n", pub)); err != nil {
			// The kernel deadline still blocks traffic. Keep the address reserved while the key exists.
			log.Printf("[PAYMENT VPN] could not remove expired peer: %v", err)
			return
		}
		delete(p.peers, lease.ID)
	})
	if err := wgDev.IpcSet(fmt.Sprintf("public_key=%s\nallowed_ip=%s/32\n", pub, ip)); err != nil {
		return paymentPeer{}, err
	}
	return peer, nil
}
