# Cloak beside WireGuard (same role as on PC). Binary is bundled with the package.

. "$SV_LIB/common.sh"

SV_CLOAK_BIN="${SV_CLOAK_BIN:-/usr/bin/spass}"
SV_CLOAK_PID="$SV_RUN/cloak.pid"

sv_cloak_available() {
	[ -x "$SV_CLOAK_BIN" ]
}

sv_cloak_stop() {
	if [ -f "$SV_CLOAK_PID" ]; then
		kill "$(cat "$SV_CLOAK_PID")" >/dev/null 2>&1 || true
		rm -f "$SV_CLOAK_PID"
	fi
	killall spass >/dev/null 2>&1 || true
	killall svpass >/dev/null 2>&1 || true
	killall svcloak >/dev/null 2>&1 || true
	killall wdtt-client >/dev/null 2>&1 || true
}

sv_cloak_account_hashes() {
	awk 'NF && !seen[$0]++ { print }' "$SV_VAR/vk-calls" 2>/dev/null | awk 'NF { if (n++) printf ","; printf "%s", $0; if (n == 6) exit }'
}

sv_cloak_launch() {
	local peer="$1" hashes="$2" pass="$3" did="$4" n="$5"
	local mode="${6:-teams}"
	sv_cloak_available || return 1
	sv_cloak_stop
	if [ -z "$pass" ] || [ -z "$hashes" ] || [ -z "$peer" ] || [ -z "$n" ]; then
		sv_log "cloak: no peer, vk or password, skip"
		return 1
	fi
	# spass exits when its parent exits. This shell stays alive so the bypass does too.
	# cwd is fixed so GETCONF lands in /etc/silent-vpn/wg-turn.conf.
	# Teams starts at the full worker count. There is no ramp.
	# Account mode needs the user token in the environment, never on the command log.
	mkdir -p /etc/silent-vpn
	rm -f /etc/silent-vpn/wg-turn.conf
	(
		trap '' HUP
		cd /etc/silent-vpn || exit 1
		if [ "$mode" = "vk-account" ] && [ -s "$SV_VAR/vk-token" ]; then
			WDTT_VK_ACCESS_TOKEN="$(cat "$SV_VAR/vk-token")"
			export WDTT_VK_ACCESS_TOKEN
		fi
		# Keep raw output in a pipe. Only validated counters reach the panel.
		local output=/dev/null diag_dir="" diag_pid="" stats_if=""
		if [ ! -f "$SV_RUN/bootstrap" ]; then
			stats_if="$SV_WG_IF"
			export SV_WDTT_ROUTER=1
		fi
		if [ -r "$SV_LIB/transport-log.awk" ]; then
			diag_dir="$(mktemp -d "$SV_RUN/cloak-log.XXXXXX")" || diag_dir=""
			if [ -n "$diag_dir" ] && mkfifo "$diag_dir/output"; then
				output="$diag_dir/output"
				(
					awk -v target="$n" -v iface="$stats_if" -v root=/proc -f "$SV_LIB/transport-log.awk" || cat >/dev/null
				) < "$output" | while IFS= read -r summary; do
					sv_log "$summary"
				done &
				diag_pid=$!
			fi
		fi
		"$SV_CLOAK_BIN" \
			-peer "$peer" \
			-vk "$hashes" \
			-password "$pass" \
			-device-id "$did" \
			-listen 127.0.0.1:9000 \
			-n "$n" \
			-vk-auth-mode "$mode" \
			>"$output" 2>&1 &
		# BusyBox ash execs a final foreground command. Without an explicit
		# child + wait, spass inherits CGI as its parent and exits on the next
		# parent watchdog tick after uhttpd sends the connection response.
		transport_pid=$!
		trap 'kill "$transport_pid" 2>/dev/null || true' TERM INT
		wait "$transport_pid" 2>/dev/null || true
		if [ -n "$diag_pid" ]; then wait "$diag_pid" 2>/dev/null || true; fi
		if [ -n "$diag_dir" ]; then rm -f "$diag_dir/output"; rmdir "$diag_dir"; fi
	) </dev/null >/dev/null 2>&1 &
	echo $! > "$SV_CLOAK_PID"
	sv_log "cloak started pid=$(cat "$SV_CLOAK_PID") peer=$peer streams=$n mode=$mode"
}

sv_cloak_start() {
	local cfg="$1" pass sip sport did hashes mode
	sv_cloak_available || return 0
	pass="$(jsonfilter -i "$cfg" -e '@.wdtt_password')"
	sip="$(jsonfilter -i "$cfg" -e '@.server_ip')"
	sport="$(jsonfilter -i "$cfg" -e '@.server_port')"
	did="$(jsonfilter -i "$cfg" -e '@.device_id')"
	if [ -z "$pass" ] || [ -z "$sip" ] || [ -z "$sport" ]; then
		sv_log "cloak: no peer or password in config, skip"
		return 1
	fi
	hashes="$SV_TEAMS_MAIN_SLOTS"
	mode="teams"
	if [ -s "$SV_VAR/vk-token" ] && [ -s "$SV_VAR/vk-calls" ]; then
		hashes="$(sv_cloak_account_hashes)"
		mode="vk-account"
	fi
	sv_cloak_launch "${sip}:${sport}" "$hashes" "$pass" "$did" "$SV_MAIN_WORKERS" "$mode"
}

sv_cloak_start_bootstrap() {
	local peer="${1:-$SV_BOOTSTRAP_PEER}" hashes="$SV_TEAMS_BOOTSTRAP_SLOT" mode="teams"
	if [ -s "$SV_VAR/vk-token" ] && [ -s "$SV_VAR/vk-calls" ]; then
		hashes="$(awk 'NF { print; exit }' "$SV_VAR/vk-calls")"
		mode="vk-account"
	fi
	sv_cloak_launch "$peer" "$hashes" "$SV_BOOTSTRAP_PASSWORD" "boot:$(sv_fingerprint)" "$SV_BOOTSTRAP_WORKERS" "$mode"
}

sv_cloak_wait() {
	local i=0
	while [ "$i" -lt 25 ]; do
		if netstat -lun 2>/dev/null | grep -q ':9000' || ss -lun 2>/dev/null | grep -q ':9000'; then
			if [ -s /etc/silent-vpn/wg-turn.conf ]; then
				sv_log "cloak ready, turn conf $(wc -c < /etc/silent-vpn/wg-turn.conf) bytes"
				return 0
			fi
		fi
		i=$((i + 1))
		sleep 1
	done
	if netstat -lun 2>/dev/null | grep -q ':9000' || ss -lun 2>/dev/null | grep -q ':9000'; then
		SV_CONNECT_STAGE=settings
	else
		SV_CONNECT_STAGE=listener
	fi
	return 1
}
