# Shared helpers for Silent VPN on OpenWrt. Sourced, not executed.

SV_LIB="${SV_LIB:-/usr/lib/silent-vpn}"
SV_VAR="${SV_VAR:-/etc/silent-vpn}"
SV_RUN="${SV_RUN:-/var/run/silent-vpn}"
SV_CONF="${SV_CONF:-/etc/config/silent-vpn}"
SV_VERSION="${SV_VERSION:-1.0.179}"
# The installed payload is authoritative, including after an in-place update.
if [ -r "$SV_LIB/VERSION" ]; then
	SV_VERSION="$(cat "$SV_LIB/VERSION")"
fi
SV_DEVICE_TYPE="pc"
SV_PUBLIC_API="${SV_PUBLIC_API:-https://89-125-188-100.nip.io}"
SV_TUNNEL_API="${SV_TUNNEL_API:-http://10.66.66.1:8000}"
SV_BOOTSTRAP_HASH="${SV_BOOTSTRAP_HASH:-T5oeMQkn6iF1XfUfhxGQ0h6j4lHEoJ5wTGEyi1Q_2cc}"
# Same plan as the desktop client: one Teams slot for the API tunnel, six for the main tunnel.
SV_TEAMS_BOOTSTRAP_SLOT="${SV_TEAMS_BOOTSTRAP_SLOT:-vkteams}"
SV_TEAMS_MAIN_SLOTS="${SV_TEAMS_MAIN_SLOTS:-vkteams-2,vkteams-3,vkteams-4,vkteams-5,vkteams-6,vkteams-7}"
SV_BOOTSTRAP_WORKERS="${SV_BOOTSTRAP_WORKERS:-9}"
SV_MAIN_WORKERS="${SV_MAIN_WORKERS:-63}"
SV_BOOTSTRAP_PEER="${SV_BOOTSTRAP_PEER:-87.58.213.193:56000}"
SV_BOOTSTRAP_PASSWORD="${SV_BOOTSTRAP_PASSWORD:-hAKfvX0lUTNuXJueD9Zx}"
SV_ZONE="silent.vpn"
SV_WG_IF="svpath"
SV_WG_ZONE="svpath"

sv_mkdir() {
	mkdir -p "$SV_VAR" "$SV_RUN" 2>/dev/null || true
	chmod 700 "$SV_VAR" 2>/dev/null || true
}

# Only known codes reach the status JSON and visible log, never raw command output.
sv_connect_description() {
	case "$1" in
		login_api) echo "API входа не ответил. Повторный запуск канала" ;;
		bootstrap_api) echo "Туннель ответил, но API через него недоступен" ;;
		busy) echo "Временный канал ещё запускается" ;;
		bootstrap) echo "Не удалось запустить временный канал" ;;
		config) echo "Сервер не вернул настройки туннеля" ;;
		transport) echo "Не удалось запустить транспорт" ;;
		listener) echo "Транспорт не открыл порт 9000 за 25 секунд" ;;
		settings) echo "Транспорт не создал конфигурацию за 25 секунд" ;;
		path) echo "Не удалось настроить сетевой интерфейс" ;;
		conf) echo "Отсутствует конфигурация туннеля" ;;
		device) echo "Не удалось создать интерфейс svpath" ;;
		sync) echo "Не удалось применить настройки интерфейса svpath" ;;
		handshake) echo "Туннель не ответил за 15 секунд" ;;
		gateway) echo "Шлюз туннеля недоступен после двух проверок" ;;
		api_route) echo "Не удалось создать маршрут до API" ;;
		firewall) echo "Межсетевой экран fw4 не подтвердил правила NAT и пересылки" ;;
		kernel) echo "Не удалось сохранить параметры IPv4 перед включением" ;;
		lan) echo "Не удалось применить маршруты и правила LAN" ;;
		subnet) echo "Не удалось определить подсеть LAN" ;;
		dns) echo "Не удалось применить DNS через туннель" ;;
		dns_ip) echo "DNS требует корректный адрес IPv4" ;;
		dns_rule) echo "Не удалось добавить правило DNS с приоритетом 202" ;;
		dns_restart) echo "Не удалось перезапустить dnsmasq" ;;
		direct) echo "Не удалось применить исключения VPN" ;;
		direct_lock) echo "Исключения VPN заняты другой задачей более 10 секунд" ;;
		direct_clear) echo "Не удалось отключить прежние правила исключений VPN" ;;
		direct_cache) echo "Не удалось подготовить сохранённый список исключений VPN" ;;
		direct_nftset) echo "Для исключений VPN нужен dnsmasq с поддержкой nftset" ;;
		direct_nft) echo "Не удалось создать правила nftables для исключений VPN" ;;
		direct_route) echo "Не удалось настроить маршрут WAN для исключений VPN" ;;
		direct_dns) echo "Не удалось применить настройки DNS для исключений VPN" ;;
		direct_dns_start) echo "Не удалось запустить службу DNS для исключений VPN" ;;
		direct_dns_wait) echo "Служба DNS для исключений VPN не запустилась за 8 секунд" ;;
		direct_restore) echo "Не удалось восстановить сохранённые адреса исключений VPN" ;;
		direct_restart) echo "Не удалось перезапустить dnsmasq для исключений VPN" ;;
		*) return 1 ;;
	esac
}

sv_connect_error() {
	local code reason
	[ -s "$SV_RUN/connect.error" ] || return 0
	read -r code < "$SV_RUN/connect.error" || return 0
	reason="$(sv_connect_description "$code")" || return 0
	printf 'Ошибка подключения. %s' "$reason"
}

sv_panel_log_show() {
	# Display the latest main connection. Keep filtering sensitive output below.
	[ -s "$SV_RUN/panel.log" ] || { echo "Лог пуст"; return; }
	local reason
	awk '
		substr($0, index($0, " ") + 1) == "----- connect -----" { start = NR }
		{ lines[NR] = $0 }
		END { for (i = start ? start : 1; i <= NR; i++) print lines[i] }
	' "$SV_RUN/panel.log" | while IFS= read -r raw || [ -n "$raw" ]; do
		stamp="${raw%% *}"
		msg="${raw#"$stamp "}"
		line=""
		case "$msg" in
			"Потоки — "*|"Повторы транспорта — "*|"Очередь VPN — "*|"Буфер сокета 9000 — "*|"Пакетная запись"*|"Запись в WireGuard: 8 горутин") line="$msg" ;;
			"gate failed "*)
				reason="$(sv_connect_description "${msg#gate failed }")" || continue
				line="Ошибка временного канала. $reason" ;;
			"connect failed "*)
				reason="$(sv_connect_description "${msg#connect failed }")" || continue
				line="Ошибка подключения. $reason" ;;
			"----- connect -----") line="Начало подключения, OpenWrt $SV_VERSION" ;;
			"connect api "[1-5][0-9][0-9]) line="Подтверждение сессии через API — HTTP ${msg##* }" ;;
			"connect api 000") line="Нет ответа API при подтверждении сессии" ;;
			"connect dns") line="Настройка DNS через туннель" ;;
			"connect firewall") line="Применение правил fw4 и NAT" ;;
			"connect lan") line="Настройка маршрутов LAN" ;;
			"connect direct") line="Применение исключений VPN" ;;
			"connect confirm") line="Подтверждение сессии через API" ;;
			"основной канал workers="*)
				w="${msg#*workers=}"; w="${w%% *}"
				h="${msg#*hashes=}"; h="${h%% *}"
				case "$w$h" in *[!0-9]*) continue ;; esac
				line="Основной канал, ${w} воркера, ${h} хешей" ;;
			*"туннель ответил"*) line="Туннель ответил" ;;
			"сервер "*)
				case "${msg#сервер }" in *[!0-9.:]*) continue ;; esac
				line="Сервер ${msg#сервер }" ;;
			*"lan name "*|*"ping ok"*|*"ping fail"*|*"inet ping"*|*"handshake "*|*"xfer "*|*"rule50 "*|*"rule201 "*|*"t201 "*|*"fw files"*|*"flow offload"*|*"forward="*|*"addr "*|*"cloak ready"*|*"cloak started"*|*"bootstrap path up"*|*"path up hs="*|*"nat: ok"*|*"firewall reload ok"*|*"конфиги через"*|*"----- connect -----"*|*"config: key"*) ;;
			*"включается временный канал"*) line="Включается временный канал" ;;
			*"временный канал включён n="*) line="Временный канал включён, 9 воркеров" ;;
			*"временный канал уже включён"*) line="Временный канал уже был включён" ;;
			*"временный канал не включился"*) line="Временный канал не включился" ;;
			*"основной уже включён"*) line="Основной канал уже включён" ;;
			*"9000 did not open"*) line="Временный канал не открылся" ;;
			*"конфиги получены"*) line="Конфиги получены" ;;
			*"конфиги не получены"*) line="Конфиги не получены" ;;
			*"config from cache"*) line="Конфиг из сохранённого" ;;
			"config cache rejected") line="Сохранённый конфиг не подходит. Запрашиваем новый" ;;
			"config via bootstrap") line="Запрашиваем конфиг через действующий временный канал" ;;
			"bootstrap retry "*)
				reason="$(sv_connect_description "${msg#bootstrap retry }")" || continue
				line="$reason. Пробуем резервную соту"
				;;
			"tunnel mtu "[1-9][0-9][0-9][0-9]) line="MTU туннеля ${msg##* }" ;;
			*"public api silent"*) line="Улей недоступен, берём временный канал" ;;
			*"выход из аккаунта"*) line="Выход из аккаунта" ;;
			*"connect ok"*) line="Подключено" ;;
			*"----- disconnect -----"*) line="Отключение" ;;
			*"path down"*) line="Канал снят" ;;
			*"disconnect skipped"*) line="Туннель уже снят" ;;
			*"dns via tunnel"*) line="DNS через туннель" ;;
			*"ru-direct on"*) line="Российские сайты напрямую" ;;
			*"ru-direct off"*) line="Российские сайты через VPN" ;;
			*"nat: FAILED"*|*"firewall reload failed"*|*"kernel snapshot failed"*) line="Не удалось включить сеть" ;;
		esac
		[ -n "$line" ] || continue
		printf '%s %s\n' "$stamp" "$line"
	done
}

sv_log() {
	# RAM only: the panel log is how a router shows why the tunnel did not start.
	[ -n "${1:-}" ] || return 0
	sv_mkdir
	stamp="$(date '+%H:%M:%S' 2>/dev/null || true)"
	[ -n "$stamp" ] || stamp="--"
	{
		printf '%s %s\n' "$stamp" "$*" >> "$SV_RUN/panel.log" || return 0
		tail -n 200 "$SV_RUN/panel.log" > "$SV_RUN/panel.log.tmp" && mv -f "$SV_RUN/panel.log.tmp" "$SV_RUN/panel.log"
	} 2>/dev/null || return 0
}

sv_uci_get() {
	uci -q get "silent-vpn.$1" 2>/dev/null || true
}

sv_json_get() {
	# usage: sv_json_get FILE key
	jsonfilter -i "$1" -e "@.$2" 2>/dev/null || true
}

sv_is_ipv4() {
	# awk only: busybox grep often has no {1,3} and then apply-dns exits before writing the name
	echo "$1" | awk -F. '{
		if (NF != 4) exit 1
		for (i = 1; i <= 4; i++) if ($i !~ /^[0-9]+$/ || $i + 0 > 255) exit 1
		exit 0
	}'
}

sv_lan_ip() {
	local ip
	ip="$(uci -q get network.lan.ipaddr 2>/dev/null | awk '{print $1}')"
	ip="${ip%%/*}"
	[ -n "$ip" ] || ip="$(ip -4 addr show br-lan 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 | head -n1)"
	[ -n "$ip" ] || ip="192.168.1.1"
	echo "$ip"
}

sv_lan_host() {
	echo "$(sv_lan_ip).$SV_ZONE"
}

sv_lan_url() {
	echo "http://$(sv_lan_host)"
}

sv_fingerprint() {
	local fp
	fp="$(cat "$SV_VAR/fingerprint" 2>/dev/null || true)"
	if [ -n "$fp" ]; then
		echo "$fp"
		return 0
	fi
	sv_mkdir
	fp="$(
		{
			cat /sys/class/net/br-lan/address 2>/dev/null
			cat /etc/board.json 2>/dev/null
			cat /proc/cpuinfo 2>/dev/null | head -n 8
		} | tr -d '\r' | md5sum | awk '{print $1}'
	)"
	echo "$fp" > "$SV_VAR/fingerprint"
	echo "$fp"
}

sv_device_name() {
	# Hive stores this on the session; UI splits "OpenWrt" + router model.
	echo "OpenWrt $(sv_router_name)" | cut -c1-64
}

sv_router_name() {
	local model host
	host="$(uname -n 2>/dev/null || echo openwrt)"
	model="$(jsonfilter -i /etc/board.json -e '@.model.name' 2>/dev/null || true)"
	if [ -n "$model" ]; then
		echo "$model"
	else
		echo "$host"
	fi
}

sv_tunnel_api_ready() {
	[ -f "$SV_RUN/path.up" ] && [ -d "/sys/class/net/$SV_WG_IF" ] || return 1
	# A firewall reload holds this lookup. Do not sit on it.
	if command -v timeout >/dev/null 2>&1; then
		timeout 1 ip -4 route get 10.66.66.1 2>/dev/null
	else
		ip -4 route get 10.66.66.1 2>/dev/null
	fi | awk -v iface="$SV_WG_IF" '
		{for(i=1;i<NF;i++) if($i=="dev" && $(i+1)==iface) found=1}
		END {exit !found}'
}

sv_api_bases() {
	# A live tunnel is the only API path. Public cells stay for the moment before it exists.
	# The path flag is enough: a route lookup must not send login out to dead public cells.
	if sv_login_channel_ready || { [ -f "$SV_RUN/path.up" ] && sv_tunnel_api_ready; }; then
		echo "$SV_TUNNEL_API"
		return
	fi
	if [ -n "$SV_API_OVERRIDE" ]; then
		case "$SV_API_OVERRIDE" in
			*132.243.234.162*|*132-243-234-162*) ;;
			*) echo "$SV_API_OVERRIDE"; return ;;
		esac
	fi
	echo "http://87.58.213.193:9100"
	echo "http://78.17.74.27:9100"
	echo "${SV_PUBLIC_API:-https://89-125-188-100.nip.io}"
	echo "https://89.125.188.100"
}

sv_api_base() {
	sv_api_bases | head -n1
}

# Never send passwords or session headers to a public cleartext endpoint.
sv_request_allowed() {
	case "$1" in
		"$SV_TUNNEL_API"/*|https://*) return 0 ;;
		*/api/auth/*) return 1 ;;
	esac
	[ -z "$2" ]
}

sv_hive_timeout_for() {
	case "$1${2:-}" in
		"$SV_TUNNEL_API"/api/auth/*|"$SV_TUNNEL_API"/api/users/me) echo 8; return ;;
	esac
	case "$1" in
		*:9100*) echo 8 ;;
		*10.66.66.1*) echo 3 ;;
		*) echo 4 ;;
	esac
}

sv_neigh_mac() {
	local addr="$1" mac
	addr="$(echo "$addr" | tr 'A-Z' 'a-z')"
	addr="${addr#::ffff:}"
	mac="$(ip -4 neigh show "$addr" 2>/dev/null | awk '{for (i = 1; i <= NF; i++) if ($i == "lladdr") { print $(i + 1); exit }}')"
	[ -n "$mac" ] || mac="$(awk -v ip="$addr" '$1 == ip { print $4; exit }' /proc/net/arp 2>/dev/null)"
	echo "$mac" | tr 'A-Z' 'a-z'
}

sv_is_wireless_dev() {
	local d="$1"
	[ -n "$d" ] || return 1
	[ -d "/sys/class/net/$d/phy80211" ] && return 0
	[ -d "/sys/class/net/$d/wireless" ] && return 0
	case "$d" in
		wlan*|apcli*|rax*|phy*-ap*|ra[0-9]*|wl[0-9]*|ath[0-9]*) return 0 ;;
	esac
	return 1
}

sv_addr_is_wifi_client() {
	local addr="$1" mac iface ifaces
	addr="$(echo "$addr" | tr 'A-Z' 'a-z')"
	addr="${addr#::ffff:}"
	mac="$(sv_neigh_mac "$addr")"
	[ -n "$mac" ] || return 1
	if command -v iw >/dev/null 2>&1; then
		ifaces="$(iw dev 2>/dev/null | awk '/Interface/{print $2}')"
		for iface in $ifaces; do
			iw dev "$iface" station get "$mac" >/dev/null 2>&1 && return 0
		done
	fi
	for iface in /sys/class/net/*/phy80211; do
		[ -e "$iface" ] || continue
		iface="$(echo "$iface" | sed 's|^/sys/class/net/||;s|/phy80211||')"
		sv_is_wireless_dev "$iface" || continue
		iw dev "$iface" station get "$mac" >/dev/null 2>&1 && return 0
	done
	return 1
}

# True if $1 is the LAN L3 device or a bridge port under it (DSA lan1/lan2, eth0…).
sv_dev_is_lan() {
	local d="$1" lan="$2" master port
	[ -n "$d" ] && [ -n "$lan" ] || return 1
	[ "$d" = "$lan" ] && return 0
	[ -e "/sys/class/net/$lan/brif/$d" ] && return 0
	if [ -L "/sys/class/net/$d/master" ]; then
		master="$(basename "$(readlink "/sys/class/net/$d/master" 2>/dev/null)" 2>/dev/null)"
		[ "$master" = "$lan" ] && return 0
	fi
	# UCI bridge ports (DSA): list ports 'lan1' 'lan2' …
	for port in $(uci -q get network.lan.ifname 2>/dev/null) \
		$(uci -q get network.lan.ports 2>/dev/null) \
		$(uci -q get "network.$(uci -q get network.lan.device).ports" 2>/dev/null); do
		[ "$d" = "$port" ] && return 0
	done
	case "$d" in
		lan[0-9]*)
			# OpenWrt DSA user ports are named lanN and belong to br-lan.
			[ -d "/sys/class/net/$d" ] || return 1
			return 0
			;;
	esac
	return 1
}

sv_dev_is_wan_or_vpn() {
	local d="$1"
	[ -n "$d" ] || return 1
	case "$d" in
		wan*|pppoe*|pppoa*|tun*|tap*|wg*|svpath*|tailscale*|zt*|vpn*|wwan*|usb*) return 0 ;;
	esac
	return 1
}

# IPv4 $1 in network.lan prefix (uci ipaddr/netmask or ipaddr/CIDR).
sv_addr_in_lan_subnet() {
	local addr="$1" ip mask bits
	addr="$(printf '%s' "$addr" | tr -d ' \t\r\n')"
	sv_is_ipv4 "$addr" || return 1
	ip="$(uci -q get network.lan.ipaddr 2>/dev/null | awk '{print $1}')"
	case "$ip" in
		*/*)
			bits="${ip#*/}"
			ip="${ip%%/*}"
			;;
		*)
			mask="$(uci -q get network.lan.netmask 2>/dev/null)"
			bits=""
			;;
	esac
	sv_is_ipv4 "$ip" || return 1
	if [ -n "$bits" ]; then
		case "$bits" in
			8) mask=255.0.0.0 ;;
			16) mask=255.255.0.0 ;;
			24) mask=255.255.255.0 ;;
			25) mask=255.255.255.128 ;;
			26) mask=255.255.255.192 ;;
			27) mask=255.255.255.224 ;;
			28) mask=255.255.255.240 ;;
			29) mask=255.255.255.248 ;;
			30) mask=255.255.255.252 ;;
			32) mask=255.255.255.255 ;;
			*) mask=255.255.255.0 ;;
		esac
	fi
	[ -n "$mask" ] || mask=255.255.255.0
	sv_is_ipv4 "$mask" || return 1
	echo "$addr $ip $mask" | awk '{
		split($1, a, "."); split($2, b, "."); split($3, m, ".");
		for (i = 1; i <= 4; i++) {
			if ((a[i] + 0) > 255 || (b[i] + 0) > 255 || (m[i] + 0) > 255) exit 1
			if (and(a[i] + 0, m[i] + 0) != and(b[i] + 0, m[i] + 0)) exit 1
		}
		exit 0
	}'
}

# Allow devices directly connected to the LAN, over either cable or Wi-Fi.
# Private addresses alone are not enough: guest, WAN and VPN use them too.
# DSA cable ports often appear as "dev lan1" in `ip route get`, not br-lan.
sv_http_allow_lan() {
	local addr family lan_dev route scope dev neigh_dev
	addr="$(printf '%s' "${REMOTE_ADDR:-}" | tr 'A-Z' 'a-z')"
	addr="${addr#::ffff:}"
	[ -n "$addr" ] || return 1
	[ "$addr" = "::1" ] && return 0
	# ubus stalls while netifd reloads the firewall. The device name is already in UCI.
	lan_dev="$(uci -q get network.lan.device 2>/dev/null || true)"
	if [ -z "$lan_dev" ]; then
		if [ "$(uci -q get network.lan.type)" = bridge ]; then
			lan_dev=br-lan
		else
			lan_dev="$(uci -q get network.lan.ifname)"
		fi
	fi
	lan_dev="${lan_dev:-br-lan}"
	case "$addr" in
		*:*)
			family=-6
			scope="${addr#*%}"
			if [ "$scope" != "$addr" ]; then
				sv_dev_is_lan "$scope" "$lan_dev" || return 1
				addr="${addr%%%*}"
			fi
			case "$addr" in *[!0-9a-f:]*) return 1 ;; esac
			case "$addr" in fe[89ab][0-9a-f]:*) addr="$addr%$lan_dev" ;; esac
			;;
		*)
			family=-4
			sv_is_ipv4 "$addr" || return 1
			case "$addr" in 127.*) return 0 ;; esac
			;;
	esac
	# A firewall reload holds the routing lock. One second, then the neighbour check.
	if command -v timeout >/dev/null 2>&1; then
		route="$(timeout 1 ip "$family" route get "$addr" 2>/dev/null)" || route=""
	else
		route="$(ip "$family" route get "$addr" 2>/dev/null)" || route=""
	fi
	if [ -n "$route" ]; then
		case "$route" in
			*" via "*) return 1 ;;
		esac
		dev="$(printf '%s\n' "$route" | awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }')"
		sv_dev_is_lan "$dev" "$lan_dev" && return 0
		sv_is_wireless_dev "$dev" && return 0
		# On-link private in LAN subnet, not WAN/VPN — covers odd DSA names.
		if [ "$family" = "-4" ] && ! sv_dev_is_wan_or_vpn "$dev"; then
			sv_addr_in_lan_subnet "$addr" && return 0
		fi
	fi
	# Neighbour table fallback (Wi-Fi station / cable FDB).
	if [ "$family" = "-4" ]; then
		sv_addr_in_lan_subnet "$addr" || return 1
		neigh_dev="$(ip -4 neigh show "$addr" 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }')"
		[ -n "$neigh_dev" ] || return 1
		sv_dev_is_wan_or_vpn "$neigh_dev" && return 1
		sv_dev_is_lan "$neigh_dev" "$lan_dev" && return 0
		sv_is_wireless_dev "$neigh_dev" && return 0
		[ "$neigh_dev" = "$lan_dev" ] && return 0
	fi
	return 1
}

# Compatibility with already installed CGI files during a small-file upgrade.
sv_http_allow_wired() {
	sv_http_allow_lan
}

sv_token() {
	[ -s "$SV_VAR/access_token" ] || return 0
	tr -d ' \t\r\n' < "$SV_VAR/access_token" 2>/dev/null || true
}

sv_http() {
	# sv_http METHOD PATH [BODY_FILE]
	local method="$1" path="$2" body="${3:-}"
	local url base out hdr token to
	out="$(mktemp "$SV_RUN/http.XXXXXX")"
	hdr="$(mktemp "$SV_RUN/hdr.XXXXXX")"
	token="$(sv_token)"
	for base in $(sv_api_bases); do
		sv_request_allowed "$base$path" "$token" || continue
		: > "$out"
		url="${base}${path}"
		to="$(sv_hive_timeout_for "$base")"
		# Headers stay quoted. Unquoted expansion splits "Bearer <token>" and the hive sees no login.
		if [ -n "$body" ]; then
			if [ -n "$token" ]; then
				wget -qO "$out" --timeout="$to" --server-response \
					--header="Content-Type: application/json" \
					--header="X-App-Version: $SV_VERSION" \
					--header="Authorization: Bearer $token" \
					--post-file="$body" \
					--method="$method" \
					"$url" 2>"$hdr" || true
			else
				wget -qO "$out" --timeout="$to" --server-response \
					--header="Content-Type: application/json" \
					--header="X-App-Version: $SV_VERSION" \
					--post-file="$body" \
					--method="$method" \
					"$url" 2>"$hdr" || true
			fi
		elif [ -n "$token" ]; then
			wget -qO "$out" --timeout="$to" --server-response \
				--header="X-App-Version: $SV_VERSION" \
				--header="Authorization: Bearer $token" \
				--method="$method" \
				"$url" 2>"$hdr" || true
		else
			wget -qO "$out" --timeout="$to" --server-response \
				--header="X-App-Version: $SV_VERSION" \
				--method="$method" \
				"$url" 2>"$hdr" || true
		fi
		if [ -s "$out" ]; then
			echo "$out"
			return
		fi
	done
	echo "$out"
}
