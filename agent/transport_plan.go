package main

import (
	"fmt"
	"os"
	"strings"
)

func transportEnv(workers int, extra []string) []string {
	env := append(os.Environ(), extra...)
	// Override inherited settings for both the main and temporary channels.
	router := "0"
	writers := "1"
	if workers == mainWorkers {
		router = "1"
		writers = "8"
	}
	return append(env, "GOMAXPROCS=2", "SV_WDTT_ROUTER="+router, "SV_WDTT_ROUTER_WRITERS="+writers)
}

func spassArgs(peer, hashes, password, deviceID string, workers int) []string {
	return spassArgsMode(peer, hashes, password, deviceID, workers, "teams")
}

func spassArgsMode(peer, hashes, password, deviceID string, workers int, mode string) []string {
	if mode == "" {
		mode = "teams"
	}
	return []string{
		"-peer", peer,
		"-vk", hashes,
		"-password", password,
		"-device-id", deviceID,
		"-listen", "127.0.0.1:9000",
		"-n", fmt.Sprint(workers),
		"-vk-auth-mode", mode,
	}
}

// accountPlan picks Teams until a permanent VK token and at least one call exist.
// The token is returned only as a process environment value and must not be logged.
func accountPlan(token string, hashes []string, main bool) (string, string, []string) {
	if token != "" && len(hashes) > 0 {
		env := []string{"WDTT_VK_ACCESS_TOKEN=" + token}
		if main {
			if len(hashes) > 6 {
				hashes = hashes[:6]
			}
			return strings.Join(hashes, ","), "vk-account", env
		}
		return hashes[0], "vk-account", env
	}
	if main {
		return teamsMainSlots, "teams", nil
	}
	return teamsBootstrapSlot, "teams", nil
}
