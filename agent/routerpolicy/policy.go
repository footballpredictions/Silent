// Package routerpolicy is shared by the Keenetic resolver and OpenWrt DNS adapter.
package routerpolicy

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"slices"
	"strings"
)

const MaxSize = 262144
const Catalog = "catalog-test"
const Unified = "unified"

type Route int

const (
	Default Route = iota
	Direct
	VPN
)

type Policy struct {
	Schema   int      `json:"schema_version"`
	Profile  string   `json:"profile,omitempty"`
	Revision string   `json:"revision"`
	Direct   []string `json:"direct_domains"`
	Exact    []string `json:"direct_exact_domains,omitempty"`
	VPN      []string `json:"vpn_domains"`
}

func ValidDomain(s string) bool {
	if len(s) == 0 || len(s) > 253 || net.ParseIP(s) != nil {
		return false
	}
	for _, label := range strings.Split(s, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return false
			}
		}
	}
	switch s {
	case "ru", "su", "xn--p1ai", "moscow", "tatar", "xn--80adxhks", "xn--80asehdb",
		"xn--80aswg", "xn--c1avg", "xn--d1acj3b", "xn--p1acf", "yandex":
		return true
	default:
		return strings.Contains(s, ".")
	}
}
func Parse(raw []byte) (Policy, error) {
	var p Policy
	if len(raw) > MaxSize || json.Unmarshal(raw, &p) != nil {
		return p, errors.New("invalid routing policy")
	}
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	if exact, present := fields["direct_exact_domains"]; present && !strings.HasPrefix(strings.TrimSpace(string(exact)), "[") {
		return p, errors.New("exact domains must be an array")
	}
	hash, err := hex.DecodeString(p.Revision)
	if p.Schema != 1 || err != nil || len(hash) != 32 || p.Revision != strings.ToLower(p.Revision) || p.Direct == nil || p.VPN == nil ||
		(p.Profile != "" && p.Profile != Catalog && p.Profile != Unified) {
		return p, errors.New("invalid routing policy")
	}
	limit := 2000
	if p.Profile == Unified {
		limit = 4096
	}
	for _, list := range [][]string{p.Direct, p.Exact, p.VPN} {
		if len(list) > limit {
			return p, errors.New("too many routing rules")
		}
		for _, d := range list {
			if !ValidDomain(d) {
				return p, errors.New("invalid routing domain")
			}
		}
	}
	p.Direct = slices.DeleteFunc(p.Direct, func(rule string) bool { return !strings.Contains(rule, ".") })
	return p, nil
}
func Suffix(name string, domains []string) bool {
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	for _, d := range domains {
		if name == d || strings.HasSuffix(name, "."+d) {
			return true
		}
	}
	return false
}
func (p Policy) Match(name string) Route {
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	if Suffix(name, p.VPN) {
		return VPN
	}
	if Suffix(name, p.Direct) {
		return Direct
	}
	for _, exact := range p.Exact {
		if name == exact {
			return Direct
		}
	}
	return Default
}
