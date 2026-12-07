package main

import (
	"strings"
	"testing"
)

// Приватный ключ WireGuard не должен попадать в stdout: журнал читается на
// экране и копируется. Остальные поля конфига не меняются.
func TestMaskConfigSecretHidesPrivateKey(t *testing.T) {
	// Синтетическое значение для теста (44 символа base64, как реальный ключ).
	const key = "dGVzdC1rZXktbWFza2luZy10ZXN0LW9ubHktdGVzdC1vbmx5eHh4eHg9"
	cases := []struct {
		in, want string
	}{
		{"PrivateKey = " + key, "PrivateKey = <скрыт>"},
		{"  privatekey: " + key, "privatekey: <скрыт>"},
		{"PrivateKey", "PrivateKey = <скрыт>"},
		{"PublicKey = abc123=", "PublicKey = abc123="},
		{"Address = 10.66.66.2/32", "Address = 10.66.66.2/32"},
		{"[Interface]", "[Interface]"},
	}
	for _, c := range cases {
		got := maskConfigSecret(c.in)
		if got != c.want {
			t.Errorf("maskConfigSecret(%q) = %q, want %q", c.in, got, c.want)
		}
		if strings.Contains(got, key) {
			t.Errorf("maskConfigSecret(%q) leaked the key: %q", c.in, got)
		}
	}
}
