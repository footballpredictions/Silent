package main

import (
	"encoding/json"
	"net"
)

func prepareReport(phase string, configs bool) map[string]any {
	line := ""
	if phase == "done" {
		if configs {
			line = "конфиги получены"
		} else {
			line = "конфиги не получены"
		}
	}
	return map[string]any{"phase": phase, "configs": configs, "line": line}
}

func usableTransportConfig(raw []byte) bool {
	var cfg struct {
		Password string `json:"wdtt_password"`
		IP       string `json:"server_ip"`
		Port     int    `json:"server_port"`
		ID       string `json:"device_id"`
	}
	if json.Unmarshal(raw, &cfg) != nil {
		return false
	}
	return cfg.Password != "" && net.ParseIP(cfg.IP).To4() != nil && cfg.Port >= 1 && cfg.Port <= 65535 && cfg.ID != ""
}
