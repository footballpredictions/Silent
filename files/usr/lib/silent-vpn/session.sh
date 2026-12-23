# Session + connect orchestration.

. "$SV_LIB/common.sh"
. "$SV_LIB/hive.sh"
. "$SV_LIB/path.sh"
. "$SV_LIB/cloak.sh"

sv_session_clear() {
	rm -f "$SV_VAR/access_token" "$SV_VAR/refresh_token" "$SV_VAR/email" "$SV_RUN/connected"
	sv_path_clear
	sv_cloak_stop
}

# Drop the account tunnel, then raise the API-only channel for the login screen.
# The browser gets the login screen as soon as the session is gone. Firewall
# reload and the temporary channel finish after that.
sv_panel_logout() {
	if [ -f "$SV_RUN/path.up" ]; then
		if command -v timeout >/dev/null 2>&1; then
			timeout 2 sv_hive_disconnect >/dev/null 2>&1 || true
		else
			sv_hive_disconnect >/dev/null 2>&1 || true
		fi
	fi
	rm -f "$SV_VAR/access_token" "$SV_VAR/refresh_token" "$SV_VAR/email"
	(
		trap '' HUP INT TERM
		sv_path_clear || true
		sv_cloak_stop
		rm -f "$SV_RUN/connected" "$SV_RUN/bootstrap"
		sv_log "выход из аккаунта"
		sv_gate_up || true
	) >/dev/null 2>&1 &
	disown 2>/dev/null || true
}

sv_session_active() {
	[ -s "$SV_VAR/access_token" ]
}

sv_connect_pending() {
	local pid
	[ -f "$SV_RUN/connecting" ] || return 1
	read -r pid < "$SV_RUN/connecting" || [ -f "$SV_RUN/connecting" ] || return 1
	case "$pid" in
		"") return 0 ;; # CGI has acknowledged the request and is starting its worker.
		*[!0-9]*|0|1) return 1 ;;
	esac
	kill -0 "$pid" 2>/dev/null
}

sv_session_connected() {
	local pid
	[ -f "$SV_RUN/connected" ] && [ -f "$SV_RUN/path.up" ] || return 1
	sv_tunnel_api_ready || return 1
	pid="$(cat "$SV_RUN/cloak.pid" 2>/dev/null)"
	case "$pid" in ''|*[!0-9]*|0) return 1 ;; esac
	kill -0 "$pid" 2>/dev/null
}

sv_connect_abort() {
	local code="$1"
	case "$code" in
		path|bootstrap|listener) code="${SV_CONNECT_STAGE:-$code}" ;;
		direct) case "$SV_CONNECT_STAGE" in direct_*) code="$SV_CONNECT_STAGE" ;; esac ;;
	esac
	printf '%s\n' "$code" > "$SV_RUN/connect.error"
	sv_log "connect failed $code"
	# Remove LAN policy before stopping transport, including partial startup.
	sv_path_clear
	sv_cloak_stop
	rm -f "$SV_RUN/connected" "$SV_RUN/bootstrap" "$SV_RUN/gate.stale" "$SV_VAR/vpn-config.json"
	return 1
}

sv_config_ready() {
	jsonfilter -i "$1" -e '@.wg_private_key' >/dev/null 2>&1
}

sv_cached_config_ready() {
	local cfg="$1" preferred selected
	[ -s "$cfg" ] && sv_config_ready "$cfg" || return 1
	preferred="$(sv_uci_get main.preferred_server)"
	[ -n "$preferred" ] || return 0
	preferred="$(sv_server_slot "$preferred")" || return 1
	selected="$(sv_hive_selected_slot "$cfg")" || return 1
	# An older background fetch can finish after the server switch.
	[ "$selected" = "$preferred" ]
}

sv_fetch_config() {
	local cfg
	cfg="$(sv_hive_register_device)"
	if ! sv_config_ready "$cfg"; then
		sv_log "register: no tunnel key, asking config"
		cfg="$(sv_hive_config)"
	fi
	printf '%s' "$cfg"
}

sv_bootstrap_attempt() {
	local peer="$1" out code
	touch "$SV_RUN/bootstrap"
	SV_CONNECT_STAGE=transport
	sv_cloak_start_bootstrap "$peer" || return 1
	SV_CONNECT_STAGE=listener
	sv_cloak_wait || return 1
	SV_CONNECT_STAGE=path
	sv_path_apply_turn defer-ready || return 1
	SV_CONNECT_STAGE=bootstrap_api
	out="$(mktemp "$SV_RUN/probe.XXXXXX")" || return 1
	code="$(sv_hive_wget GET "$SV_TUNNEL_API/api/users/me" "" "$out" 4)"
	rm -f "$out"
	case "$code" in 2*|401) touch "$SV_RUN/path.up" ;; *) return 1 ;; esac
}

sv_bootstrap_up() {
	local standby="${SV_BOOTSTRAP_STANDBY:-78.17.74.27:56000}" stage
	rm -f "$SV_RUN/gate.stale" "$SV_RUN/path.up"
	if sv_bootstrap_attempt "$SV_BOOTSTRAP_PEER"; then return 0; fi
	[ "$standby" != "$SV_BOOTSTRAP_PEER" ] || return 1
	stage="$SV_CONNECT_STAGE"
	case "$stage" in
		listener|settings|handshake|gateway|bootstrap_api) ;;
		*) return 1 ;;
	esac
	sv_log "bootstrap retry $stage"
	if [ "$stage" = bootstrap_api ]; then
		sv_bootstrap_down
	fi
	sv_bootstrap_attempt "$standby"
}

sv_bootstrap_down() {
	sv_path_clear || true
	sv_cloak_stop
	rm -f "$SV_RUN/bootstrap"
}

sv_prepare_write() {
	sv_mkdir
	printf '{"phase":"%s","configs":%s,"line":"%s"}\n' "$1" "$2" "$3" > "$SV_RUN/prepare.json"
}

sv_prepare_status() {
	if [ -s "$SV_RUN/prepare.json" ]; then
		cat "$SV_RUN/prepare.json"
	else
		echo '{"phase":"idle","configs":false,"line":""}'
	fi
}

# Bring up the API-only channel before login. The public hive is unreachable without it.
# A live main VPN is left as it is. The channel stays up so the login form can use it.
sv_main_cloak_alive() {
	local pid
	[ -f "$SV_RUN/bootstrap" ] && return 1
	pid="$(cat "$SV_RUN/cloak.pid" 2>/dev/null)"
	case "$pid" in ''|*[!0-9]*|0) return 1 ;; esac
	kill -0 "$pid" 2>/dev/null
}

# Login screen: the cloak process and the path flag. No route lookup.
# `ip route get` waits on the firewall lock and held the launch bar.
sv_login_channel_ready() {
	local pid
	if [ -f "$SV_RUN/bootstrap" ] && [ -f "$SV_RUN/gate.stale" ] && [ ! -f "$SV_RUN/connected" ]; then
		return 1
	fi
	[ -f "$SV_RUN/path.up" ] || return 1
	pid="$(cat "$SV_RUN/cloak.pid" 2>/dev/null)"
	case "$pid" in ''|*[!0-9]*|0) return 1 ;; esac
	kill -0 "$pid" 2>/dev/null
}

# Multiple tabs and the login screen can ask for the same temporary transport.
# Only its owner may start/stop it. Followers consume the completed result.
sv_gate_wait() {
	local n=0 owner
	while [ -d "$SV_RUN/gate.lock" ]; do
		for owner in "$SV_RUN/gate.lock/"*; do break; done
		owner="${owner##*/}"
		case "$owner" in
			""|*[!0-9]*) [ "$n" -lt 2 ] || rmdir "$SV_RUN/gate.lock" 2>/dev/null || true ;;
			*) if ! kill -0 "$owner" 2>/dev/null; then
				rm -f "$SV_RUN/gate.lock/$owner"
				rmdir "$SV_RUN/gate.lock" 2>/dev/null || true
			fi ;;
		esac
		[ "$n" -lt 55 ] || return 1
		n=$((n+1))
		sleep 1
	done
	return 0
}

sv_gate_release() {
	rm -f "$SV_RUN/gate.lock/$1"
	rmdir "$SV_RUN/gate.lock" 2>/dev/null || true
}

sv_gate_failure() {
	local reason
	reason="$(sv_connect_description "$1")" || reason="Не удалось запустить временный канал"
	printf '{"ready":false,"line":"Временный канал. %s"}\n' "$reason"
	return 1
}

sv_gate_up() {
	local SV_CONNECT_STAGE=bootstrap code owner_pid=$$ rest
	if [ -f "$SV_RUN/connecting" ] || sv_login_channel_ready; then
		echo '{"ready":true,"line":"канал уже включён"}'
		return 0
	fi
	if ! mkdir "$SV_RUN/gate.lock" 2>/dev/null; then
		sv_gate_wait || { sv_gate_failure busy; return 1; }
		if [ -f "$SV_RUN/connecting" ] || sv_login_channel_ready; then
			echo '{"ready":true,"line":"канал уже включён"}'
			return 0
		fi
		if [ -s "$SV_RUN/gate.error" ]; then
			sv_gate_failure "$(cat "$SV_RUN/gate.error")"
			return 1
		fi
		mkdir "$SV_RUN/gate.lock" 2>/dev/null || { sv_gate_failure busy; return 1; }
	fi
	# Logout runs in a background shell where $$ still names the CGI parent.
	if [ -r /proc/self/stat ]; then
		read -r owner_pid rest < /proc/self/stat || owner_pid=$$
	fi
	touch "$SV_RUN/gate.lock/$owner_pid" || { sv_gate_release "$owner_pid"; sv_gate_failure busy; return 1; }
	rm -f "$SV_RUN/gate.error"
	if [ -f "$SV_RUN/connecting" ] || sv_login_channel_ready; then
		sv_gate_release "$owner_pid"
		echo '{"ready":true,"line":"канал уже включён"}'
		return 0
	fi
	if [ -f "$SV_RUN/gate.stale" ] && [ -f "$SV_RUN/bootstrap" ] && [ ! -f "$SV_RUN/connected" ]; then
		sv_bootstrap_down
		rm -f "$SV_RUN/gate.stale"
	fi
	sv_log "включается временный канал"
	if sv_bootstrap_up; then
		sv_log "временный канал включён n=$SV_BOOTSTRAP_WORKERS"
		sv_gate_release "$owner_pid"
		echo '{"ready":true,"line":"временный канал включён"}'
		return 0
	fi
	code="$SV_CONNECT_STAGE"
	sv_log "gate failed $code"
	printf '%s\n' "$code" > "$SV_RUN/gate.error"
	sv_bootstrap_down
	sv_gate_release "$owner_pid"
	sv_gate_failure "$code"
}

# Download the tunnel config before the menu. The API-only channel stays
# available for account requests and the switch to the main tunnel.
sv_prepare_fetch() {
	local cfg
	# The file is a few kilobytes and connect already uses it. Do not download it again.
	if sv_cached_config_ready "$SV_VAR/vpn-config.json"; then
		return 0
	fi
	if ! sv_session_connected; then
		sv_session_active || return 1
		(sv_gate_up >/dev/null) || return 1
		sv_login_channel_ready || return 1
	fi
	cfg="$(sv_fetch_config)"
	sv_config_ready "$cfg" || return 1
	cp "$cfg" "$SV_VAR/vpn-config.json"
}

sv_prepare_start() {
	local pid rest
	if ! sv_session_active && ! sv_session_connected; then
		sv_log "конфиги не получены"
		sv_prepare_write done false "конфиги не получены"
		sv_prepare_status
		return
	fi
	if [ -d "$SV_RUN/prepare.lock" ]; then
		pid="$(cat "$SV_RUN/prepare.lock/pid" 2>/dev/null)"
		case "$pid" in ''|*[!0-9]*|0|1) pid="" ;; esac
		if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
			sv_prepare_status
			return
		fi
		rm -rf "$SV_RUN/prepare.lock"
	fi
	mkdir "$SV_RUN/prepare.lock" || { sv_prepare_status; return; }
	sv_prepare_write running false ""
	(
		trap '' HUP
		trap 'exit 1' TERM INT
		read -r pid rest < /proc/self/stat || exit 1
		echo "$pid" > "$SV_RUN/prepare.lock/pid"
		if sv_prepare_fetch; then
			sv_log "конфиги получены"
			sv_prepare_write done true "конфиги получены"
		else
			sv_log "конфиги не получены"
			sv_prepare_write done false "конфиги не получены"
		fi
		rm -rf "$SV_RUN/prepare.lock"
	) </dev/null >/dev/null 2>&1 &
	sv_prepare_status
}

sv_prepare_cancel() {
	local pid
	pid="$(cat "$SV_RUN/prepare.lock/pid" 2>/dev/null)"
	case "$pid" in ''|*[!0-9]*|0|1) ;; *) kill "$pid" 2>/dev/null || true ;; esac
	sv_log "конфиги не получены"
	sv_prepare_write done false "конфиги не получены"
	rm -rf "$SV_RUN/prepare.lock"
	sv_prepare_status
}

sv_connect_full() {
	local SV_CONNECT_STAGE="" pid=$$ rest
	rm -f "$SV_RUN/connect.error"
	if [ -r /proc/self/stat ]; then
		read -r pid rest < /proc/self/stat || pid=$$
	fi
	printf '%s\n' "$pid" > "$SV_RUN/connecting" || return 1
	if sv_session_connected; then
		rm -f "$SV_RUN/connecting"
		return 0
	fi
	sv_log "----- connect -----"
	if ! sv_gate_wait; then
		echo busy > "$SV_RUN/connect.error"
		sv_log "connect failed busy"
		rm -f "$SV_RUN/connecting"
		return 1
	fi
	sv_connect_body
	local code=$?
	rm -f "$SV_RUN/connecting"
	return "$code"
}

sv_connect_body() {
	local cfg slot_list
	if sv_cached_config_ready "$SV_VAR/vpn-config.json"; then
		cfg="$SV_VAR/vpn-config.json"
		sv_log "config from cache"
	else
		if [ -s "$SV_VAR/vpn-config.json" ]; then sv_log "config cache rejected"; fi
		if [ -f "$SV_RUN/bootstrap" ] && sv_login_channel_ready; then
			sv_log "config via bootstrap"
		else
			sv_log "включается временный канал"
			if ! sv_bootstrap_up; then
				sv_connect_abort "bootstrap"
				return 1
			fi
			sv_log "временный канал включён n=$SV_BOOTSTRAP_WORKERS"
		fi
		cfg="$(sv_fetch_config)"
	fi
	if sv_config_ready "$cfg"; then
		sv_log "сервер $(jsonfilter -i "$cfg" -e '@.server_ip' 2>/dev/null):$(jsonfilter -i "$cfg" -e '@.server_port' 2>/dev/null)"
	else
		sv_connect_abort "config"
		return 1
	fi
	if [ -f "$SV_RUN/bootstrap" ]; then
		sv_bootstrap_down
	fi
	jsonfilter -i "$cfg" -e '@.device_id' > "$SV_VAR/device_id" 2>/dev/null || true
	slot_list="$SV_TEAMS_MAIN_SLOTS"
	if [ -s "$SV_VAR/vk-token" ] && [ -s "$SV_VAR/vk-calls" ]; then
		slot_list="$(sv_cloak_account_hashes)"
	fi
	sv_log "основной канал workers=$SV_MAIN_WORKERS hashes=$(printf '%s' "$slot_list" | awk -F, '{print NF}')"
	SV_CONNECT_STAGE=""
	sv_cloak_start "$cfg" || { sv_connect_abort "transport"; return 1; }
	sv_cloak_wait || { sv_connect_abort "listener"; return 1; }
	sv_path_up_from_json "$cfg" || { sv_connect_abort "path"; return 1; }
	. "$SV_LIB/ru-direct.sh"
	sv_log "connect direct"
	sv_ru_apply || { sv_connect_abort "direct"; return 1; }
	sv_log "connect confirm"
	sv_hive_connect >/dev/null || true
	touch "$SV_RUN/connected"
	sv_log "connect ok"
}

sv_disconnect_full() {
	local code=0
	rm -f "$SV_RUN/connect.error"
	sv_log "----- disconnect -----"
	if [ -f "$SV_RUN/path.up" ] && sv_tunnel_api_ready; then
		sv_hive_disconnect >/dev/null || true
	else
		sv_log "disconnect skipped: tunnel down"
	fi
	sv_path_clear || code=1
	sv_cloak_stop
	rm -f "$SV_RUN/connected"
	sv_log "path down"
	return "$code"
}

# CALL IN: the panel opens VK, then this stores the permanent user token and
# creates account calls. The engine switches to vk-account only when that token
# and at least one call hash are on disk. The token is never written to the log.
sv_vk_hash() {
	local value="$1" last
	value="${value%%\?*}"
	value="${value%%#*}"
	value="${value%/}"
	last="${value##*/}"
	case "$last" in
		*[!A-Za-z0-9_-]*|"") return 0 ;;
	esac
	[ "${#last}" -ge 6 ] || return 0
	[ "${#last}" -le 128 ] || return 0
	printf '%s' "$last"
}

sv_call_in_bump() {
	local n
	n="$(cat "$SV_RUN/call-in.gen" 2>/dev/null || echo 0)"
	case "$n" in *[!0-9]*) n=0 ;; esac
	n=$((n + 1))
	printf '%s\n' "$n" > "$SV_RUN/call-in.gen"
	printf '%s' "$n"
}

sv_call_in_write() {
	printf '{"ok":true,"on":%s,"calls":%s,"ready":%s,"detail":"%s"}\n' \
		"$1" "$2" "$3" "$4" > "$SV_RUN/call-in.json"
}

sv_call_in_status() {
	if [ -s "$SV_RUN/call-in.json" ]; then
		cat "$SV_RUN/call-in.json"
		return 0
	fi
	if [ -s "$SV_VAR/vk-token" ]; then
		printf '%s\n' '{"ok":true,"on":true,"calls":0,"ready":false,"detail":"Создаются звонки"}'
	else
		printf '%s\n' '{"ok":true,"on":false,"calls":0,"ready":false,"detail":""}'
	fi
}

sv_call_in_raise() {
	[ -f "$SV_RUN/connecting" ] && return 0
	[ -f "$SV_RUN/connected" ] && return 0
	sv_cloak_stop
	rm -f /etc/silent-vpn/wg-turn.conf
	touch "$SV_RUN/bootstrap"
	sv_cloak_start_bootstrap || return 1
	sv_cloak_wait || return 1
	sv_path_apply_turn || return 1
	sv_log "CALL IN: канал аккаунта включён"
}

sv_call_in_build() {
	local gen="$1" i=0 body link hash count=0 raised=0 msg
	: > "$SV_VAR/vk-calls"
	while [ "$i" -lt 6 ]; do
		[ "$(cat "$SV_RUN/call-in.gen" 2>/dev/null)" = "$gen" ] || return 0
		body="$(wget -qO- --timeout=12 --header="Authorization: Bearer $(cat "$SV_VAR/vk-token")" --post-data="v=5.199" "https://api.vk.ru/method/calls.start" 2>/dev/null || true)"
		link="$(printf '%s' "$body" | jsonfilter -e '@.response.ok_join_link' 2>/dev/null || true)"
		[ -n "$link" ] || link="$(printf '%s' "$body" | jsonfilter -e '@.response.join_link' 2>/dev/null || true)"
		hash="$(sv_vk_hash "$link")"
		if [ -n "$hash" ]; then
			printf '%s\n' "$hash" >> "$SV_VAR/vk-calls"
			count=$((count + 1))
			sv_call_in_write true "$count" true "CALL IN, звонков $count"
			if [ "$raised" -eq 0 ]; then
				raised=1
				sv_call_in_raise || sv_log "CALL IN: канал не включился"
			fi
		fi
		i=$((i + 1))
	done
	[ "$(cat "$SV_RUN/call-in.gen" 2>/dev/null)" = "$gen" ] || return 0
	if [ "$count" -eq 0 ]; then
		msg="$(printf '%s' "$body" | jsonfilter -e '@.error.error_msg' 2>/dev/null || true)"
		sv_log "CALL IN: ${msg:-звонок не создался}"
		sv_call_in_write true 0 false "VK не принял вход"
		return 1
	fi
	sv_log "CALL IN: звонков $count"
}

sv_call_in_begin() {
	local token="$1" gen
	case "$token" in
		*[!A-Za-z0-9._-]*) return 1 ;;
	esac
	[ "${#token}" -ge 8 ] || return 1
	sv_mkdir
	umask 077
	printf '%s' "$token" > "$SV_VAR/vk-token"
	chmod 600 "$SV_VAR/vk-token" 2>/dev/null || true
	gen="$(sv_call_in_bump)"
	sv_call_in_write true 0 false "Создаются звонки"
	(
		trap '' HUP INT TERM
		sv_call_in_build "$gen"
	) >/dev/null 2>&1 &
	disown 2>/dev/null || true
}

sv_call_in_off() {
	sv_mkdir
	sv_call_in_bump >/dev/null
	rm -f "$SV_VAR/vk-token" "$SV_VAR/vk-calls" "$SV_RUN/vk-login.jar"
	sv_call_in_write false 0 false ""
	(
		trap '' HUP INT TERM
		if [ ! -f "$SV_RUN/connected" ] && [ ! -f "$SV_RUN/connecting" ]; then
			sv_cloak_stop
			rm -f "$SV_RUN/bootstrap"
			sv_bootstrap_up || true
		fi
	) >/dev/null 2>&1 &
	disown 2>/dev/null || true
}

# Same VK Calls client as the phone and desktop apps. The router keeps the
# session cookies and reads the redirect itself; the page never asks for the address.
SV_VK_AUTHORIZE="https://oauth.vk.com/authorize?client_id=7793118&display=mobile&redirect_uri=https%3A%2F%2Foauth.vk.ru%2Fblank.html&response_type=token&scope=1073737727&v=5.199&revoke=1"
SV_VK_UA="Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

sv_urldecode() {
	local encoded decoded
	encoded="$(printf '%s' "$1" | sed 's/+/ /g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"
	decoded="$(printf '%b' "$encoded" 2>/dev/null || true)"
	printf '%s' "$decoded"
}

sv_vk_allowed() {
	local url="$1" host
	case "$url" in
		*[[:space:]]*|*[\'\"\\]*) return 1 ;;
		https://*) ;;
		*) return 1 ;;
	esac
	host="${url#https://}"
	host="${host%%/*}"
	host="${host%%\?*}"
	host="${host%%#*}"
	host="${host##*@}"
	host="${host%%:*}"
	case "$host" in
		vk.com|*.vk.com|vk.ru|*.vk.ru|userapi.com|*.userapi.com|vk.me|*.vk.me)
			return 0 ;;
		assetcache.ru|*.assetcache.ru|vkontakte.com|*.vkontakte.com|vk-portal.net|*.vk-portal.net)
			return 0 ;;
	esac
	return 1
}

sv_vk_abs() {
	local base="$1" loc="$2" origin
	loc="$(printf '%s' "$loc" | tr -d '\r')"
	loc="${loc%%$'\n'*}"
	case "$loc" in
		https://*) printf '%s' "$loc" ;;
		//*) printf 'https:%s' "$loc" ;;
		/*)
			origin="${base#https://}"
			origin="${origin%%/*}"
			printf 'https://%s%s' "$origin" "$loc"
			;;
		*) printf '%s' "$loc" ;;
	esac
}

sv_vk_token_from() {
	local raw="$1" payload token expires
	raw="$(printf '%s' "$raw" | tr -d '\r')"
	case "$raw" in
		*access_token=*) ;;
		*) return 0 ;;
	esac
	case "$raw" in
		*#*) payload="${raw#*#}" ;;
		*\?*) payload="${raw#*\?}" ;;
		*) payload="$raw" ;;
	esac
	token="$(printf '%s' "$payload" | sed -n 's/.*access_token=\([^&]*\).*/\1/p' | head -n 1)"
	expires="$(printf '%s' "$payload" | sed -n 's/.*expires_in=\([^&]*\).*/\1/p' | head -n 1)"
	case "$expires" in
		""|0) ;;
		*) return 0 ;;
	esac
	case "$token" in
		*[!A-Za-z0-9._-]*) return 0 ;;
	esac
	[ "${#token}" -ge 8 ] || return 0
	printf '%s' "$token"
}

sv_vk_token_target() {
	local file="$1" line
	[ -s "$file" ] || return 0
	line="$(sed -n 's/.*location\.href[[:space:]]*=[[:space:]]*["'\'']\([^"'\'']*\).*/\1/p' "$file" | head -n 1)"
	line="$(printf '%s' "$line" | sed 's/&amp;/\&/g')"
	case "$line" in
		*access_token*|*grant_access*) printf '%s' "$line"; return 0 ;;
	esac
	line="$(sed -n 's/.*\(https:\/\/login\.vk\.[a-z]*\/?act=grant_access[^"'\''[:space:]<]*\).*/\1/p' "$file" | head -n 1)"
	line="$(printf '%s' "$line" | sed 's/&amp;/\&/g')"
	[ -n "$line" ] && printf '%s' "$line"
}

sv_vk_once() {
	local method="$1" url="$2" tag="${3:-page}" hdr body jar code=0
	hdr="$SV_RUN/vk-$tag.hdr"
	body="$SV_RUN/vk-$tag.body"
	jar="$SV_RUN/vk-login.jar"
	sv_mkdir
	umask 077
	: > "$hdr"
	: > "$body"
	SV_VK_LOCATION=""
	if ! command -v curl >/dev/null 2>&1; then
		return 127
	fi
	if [ -s "$SV_RUN/vk-auth.url" ]; then
		sv_vk_referer="$(head -n 1 "$SV_RUN/vk-auth.url" | tr -d '\r')"
	else
		sv_vk_referer=""
	fi
	if [ "$method" = POST ] && [ -s "$SV_RUN/vk.post" ]; then
		if [ -n "$sv_vk_referer" ]; then
			curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
				-c "$jar" -b "$jar" -H "Origin: https://id.vk.com" -H "Referer: $sv_vk_referer" \
				-X POST -H "Content-Type: ${CONTENT_TYPE:-application/x-www-form-urlencoded}" \
				--data-binary @"$SV_RUN/vk.post" "$url" || code=$?
		elif [ -f "$jar" ]; then
			curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
				-c "$jar" -b "$jar" -X POST \
				-H "Content-Type: ${CONTENT_TYPE:-application/x-www-form-urlencoded}" \
				--data-binary @"$SV_RUN/vk.post" "$url" || code=$?
		else
			curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
				-c "$jar" -X POST \
				-H "Content-Type: ${CONTENT_TYPE:-application/x-www-form-urlencoded}" \
				--data-binary @"$SV_RUN/vk.post" "$url" || code=$?
		fi
	elif [ -n "$sv_vk_referer" ]; then
		curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
			-c "$jar" -b "$jar" -H "Origin: https://id.vk.com" -H "Referer: $sv_vk_referer" \
			"$url" || code=$?
	elif [ -f "$jar" ]; then
		curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
			-c "$jar" -b "$jar" "$url" || code=$?
	else
		curl -sS --max-redirs 0 --max-time 25 -A "$SV_VK_UA" -D "$hdr" -o "$body" \
			-c "$jar" "$url" || code=$?
	fi
	# curl exits 47 when a redirect is left unfollowed. The Location header is still written.
	if [ "$code" != 0 ] && [ "$code" != 47 ]; then
		return 1
	fi
	chmod 600 "$jar" 2>/dev/null || true
	SV_VK_LOCATION="$(sed -n 's/^[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[[:space:]]*//p' "$hdr" | tr -d '\r' | tail -n 1)"
	SV_VK_TYPE="$(sed -n 's/^[Cc]ontent-[Tt]ype:[[:space:]]*//p' "$hdr" | tr -d '\r' | tail -n 1)"
}

sv_vk_hook() {
	cat <<'EOF'
<script>
(function(){
  var door="/cgi-bin/silent-api/vk?u=";
  var authPage="https://id.vk.com/auth"+location.search;
  function fix(body){
    if(typeof body!=="string"||!body) return body;
    var here=location.href;
    if(here&&body.indexOf(here)>=0) body=body.split(here).join(authPage);
    var encHere=encodeURIComponent(here), encAuth=encodeURIComponent(authPage);
    if(encHere&&body.indexOf(encHere)>=0) body=body.split(encHere).join(encAuth);
    return body;
  }
  function wrap(u){
    u=String(u||"");
    if(!u||u.indexOf("/cgi-bin/silent-api/vk")===0) return u;
    if(u.indexOf("//")===0) u="https:"+u;
    if(/^https:\/\/([a-z0-9.-]+\.)?(vk\.com|vk\.ru|userapi\.com|vk\.me|assetcache\.ru|vkontakte\.com|vk-portal\.net)([\/:?#]|$)/i.test(u))
      return door+encodeURIComponent(u);
    return u;
  }
  function finish(token){
    var body=token?JSON.stringify({token:token}):null;
    var job=body?fetch("/cgi-bin/silent-api/call-in",{method:"POST",headers:{"Content-Type":"application/json"},body:body}):fetch("/cgi-bin/silent-api/vk-wait",{cache:"no-store"});
    job.finally(function(){
      try{ if(window.opener) window.opener.postMessage({sv:"call-in"}, location.origin); }catch(e){}
      window.close();
    });
  }
  if(window.fetch){
    var of=window.fetch;
    window.fetch=function(input,init){
      if(typeof input==="string") input=wrap(input);
      else if(input&&input.url) input=new Request(wrap(input.url), input);
      if(init&&typeof init.body==="string") init=Object.assign({},init,{body:fix(init.body)});
      return of.call(this,input,init);
    };
  }
  var oo=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(method,url){
    arguments[1]=wrap(url);
    return oo.apply(this, arguments);
  };
  var osend=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send=function(body){
    if(typeof body==="string") body=fix(body);
    return osend.call(this, body);
  };
  setInterval(function(){
    fetch("/cgi-bin/silent-api/vk-wait",{cache:"no-store"}).then(function(res){return res.json();}).then(function(body){
      if(body&&body.ready) finish("");
    }).catch(function(){});
  }, 2000);
})();
</script>
EOF
}

sv_vk_page() {
	local title="$1" text="$2"
	echo "Status: 200"
	echo "Content-Type: text/html; charset=utf-8"
	echo "Cache-Control: no-store"
	echo
	printf '<!DOCTYPE html><html><head><meta charset="utf-8"><title>%s</title></head><body><p>%s</p></body></html>\n' "$title" "$text"
}

sv_vk_emit() {
	local file="$1" line hooked=0
	case "$SV_VK_TYPE" in
		*html*)
			echo "Status: 200"
			echo "Content-Type: text/html; charset=utf-8"
			echo "Cache-Control: no-store"
			echo
			while IFS= read -r line || [ -n "$line" ]; do
				printf '%s\n' "$line"
				if [ "$hooked" -eq 0 ]; then
					case "$line" in
						*head*|*HEAD*)
							sv_vk_hook
							hooked=1
							;;
					esac
				fi
			done < "$file"
			[ "$hooked" -eq 1 ] || sv_vk_hook
			;;
		*)
			echo "Status: 200"
			echo "Content-Type: ${SV_VK_TYPE:-application/octet-stream}"
			echo "Cache-Control: no-store"
			echo
			cat "$file"
			;;
	esac
}

sv_vk_take() {
	local token="$1"
	[ -n "$token" ] || return 1
	sv_call_in_begin "$token" || return 1
	sv_vk_page "CALL IN" "Вход выполнен. Создаются звонки."
	cat <<'EOF'
<script>
try{ if(window.opener) window.opener.postMessage({sv:"call-in"}, location.origin); }catch(e){}
setTimeout(function(){ window.close(); }, 400);
</script>
EOF
}

sv_vk_auth_redirect() {
	local loc="$1" query
	case "$loc" in
		https://id.vk.com/auth\?*|https://id.vk.ru/auth\?*) ;;
		*) return 1 ;;
	esac
	query="${loc#*\?}"
	case "$query" in
		*app_id=7793118*) ;;
		*) return 1 ;;
	esac
	case "$query" in
		*[[:space:]]*|*[\'\"\<\>]*|*"\\"* ) return 1 ;;
	esac
	printf '%s\n' "https://id.vk.com/auth?$query" > "$SV_RUN/vk-auth.url"
	chmod 600 "$SV_RUN/vk-auth.url" 2>/dev/null || true
	# A header-only redirect stayed on /vk and the window was blank. A normal
	# page changes the address to the same query VK itself uses.
	echo "Status: 200"
	echo "Content-Type: text/html; charset=utf-8"
	echo "Cache-Control: no-store"
	echo
	printf '%s\n' '<!DOCTYPE html><html><head><meta charset="utf-8"><title>VK</title></head><body><p>Открываем вход VK…</p>'
	printf '<script>location.replace("/cgi-bin/silent-api/vk?%s");</script></body></html>\n' "$query"
}

sv_vk_open() {
	local url="$1" fresh="$2" method="${3:-GET}" hops=0 token target file
	sv_mkdir
	if [ "$fresh" = 1 ]; then
		rm -f "$SV_RUN/vk-login.jar"
	fi
	if ! sv_vk_allowed "$url"; then
		echo "Status: 403"
		echo "Content-Type: text/html; charset=utf-8"
		echo "Cache-Control: no-store"
		echo
		echo "<p>Адрес входа VK отклонён</p>"
		return 1
	fi
	if ! command -v curl >/dev/null 2>&1; then
		sv_vk_page "CALL IN" "Для входа VK нужен пакет curl. Установите панель заново."
		return 1
	fi
	while [ "$hops" -lt 8 ]; do
		hops=$((hops + 1))
		if ! sv_vk_once "$method" "$url" page; then
			sv_vk_page "CALL IN" "VK не ответил. Повторите вход."
			return 1
		fi
		method=GET
		file="$SV_RUN/vk-page.body"
		token="$(sv_vk_token_from "$SV_VK_LOCATION")"
		if [ -z "$token" ]; then
			target="$(sv_vk_token_target "$file")"
			token="$(sv_vk_token_from "$target")"
			if [ -z "$token" ] && [ -n "$target" ]; then
				url="$(sv_vk_abs "$url" "$target")"
				sv_vk_allowed "$url" || break
				continue
			fi
		fi
		if [ -n "$token" ]; then
			sv_vk_take "$token"
			return 0
		fi
		if [ -n "$SV_VK_LOCATION" ]; then
			case "$url" in
				https://id.vk.com/auth\?*|https://id.vk.ru/auth\?*) ;;
				*)
					if sv_vk_auth_redirect "$SV_VK_LOCATION"; then
						return 0
					fi
					;;
			esac
			url="$(sv_vk_abs "$url" "$SV_VK_LOCATION")"
			sv_vk_allowed "$url" || break
			continue
		fi
		case "$url" in
			https://id.vk.com/auth\?*|https://id.vk.ru/auth\?*)
				printf '%s\n' "$url" > "$SV_RUN/vk-auth.url"
				chmod 600 "$SV_RUN/vk-auth.url" 2>/dev/null || true
				;;
		esac
		sv_vk_emit "$file"
		return 0
	done
	sv_vk_page "CALL IN" "VK не открыл вход. Повторите."
	return 1
}

sv_vk_scrape() {
	local url="$SV_VK_AUTHORIZE" hops=0 token target
	SV_VK_TOKEN=""
	if ! grep -q 'remixsid' "$SV_RUN/vk-login.jar" 2>/dev/null; then
		return 0
	fi
	while [ "$hops" -lt 8 ]; do
		hops=$((hops + 1))
		sv_vk_once GET "$url" scrape || return 1
		token="$(sv_vk_token_from "$SV_VK_LOCATION")"
		if [ -z "$token" ]; then
			target="$(sv_vk_token_target "$SV_RUN/vk-scrape.body")"
			token="$(sv_vk_token_from "$target")"
			if [ -z "$token" ] && [ -n "$target" ]; then
				url="$(sv_vk_abs "$url" "$target")"
				sv_vk_allowed "$url" || return 1
				continue
			fi
		fi
		if [ -n "$token" ]; then
			SV_VK_TOKEN="$token"
			return 0
		fi
		[ -n "$SV_VK_LOCATION" ] || return 0
		url="$(sv_vk_abs "$url" "$SV_VK_LOCATION")"
		sv_vk_allowed "$url" || return 1
	done
}

sv_vk_wait() {
	local token
	if [ -s "$SV_VAR/vk-token" ]; then
		printf '%s\n' '{"ready":true}'
		return 0
	fi
	sv_vk_scrape || true
	token="$SV_VK_TOKEN"
	SV_VK_TOKEN=""
	if [ -n "$token" ] && sv_call_in_begin "$token"; then
		printf '%s\n' '{"ready":true}'
		return 0
	fi
	printf '%s\n' '{"ready":false}'
}
