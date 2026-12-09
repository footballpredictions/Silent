package main

import (
	"strings"
	"testing"
)

func TestSpassArgsUseTeamsPlan(t *testing.T) {
	main := spassArgs("203.0.113.10:56000", teamsMainSlots, "secret", "device", mainWorkers)
	if main[1] != "203.0.113.10:56000" || main[3] != teamsMainSlots || main[11] != "63" || main[13] != "teams" {
		t.Fatal(main)
	}
	boot := spassArgs(bootstrapPeer, teamsBootstrapSlot, bootstrapPassword, "boot:fp", bootstrapWorkers)
	if boot[3] != "vkteams" || boot[11] != "9" || boot[13] != "teams" {
		t.Fatal(boot)
	}
}

func TestAccountPlanUsesCallHashesWithoutLoggingTheToken(t *testing.T) {
	hashes, mode, env := accountPlan("vk1.a.real-token", []string{"firsthash", "secondhash"}, false)
	if hashes != "firsthash" || mode != "vk-account" || len(env) != 1 || !strings.HasPrefix(env[0], "WDTT_VK_ACCESS_TOKEN=") {
		t.Fatal(hashes, mode, len(env))
	}
	mainHashes, mainMode, _ := accountPlan("vk1.a.real-token", []string{"firsthash", "secondhash"}, true)
	if mainHashes != "firsthash,secondhash" || mainMode != "vk-account" {
		t.Fatal(mainHashes, mainMode)
	}
	plain, plainMode, plainEnv := accountPlan("", nil, true)
	if plain != teamsMainSlots || plainMode != "teams" || plainEnv != nil {
		t.Fatal(plain, plainMode)
	}
}
