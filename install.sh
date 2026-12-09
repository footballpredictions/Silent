#!/bin/sh
# Silent VPN installer for supported OpenWrt architectures.

set -e

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
DEPS="kmod-wireguard wireguard-tools ip-full wget ca-bundle uhttpd jsonfilter iw"

sv_pkg_kind() {
	rel=""
	if [ -r /etc/openwrt_release ]; then
		rel="$(. /etc/openwrt_release >/dev/null 2>&1 && printf '%s' "$DISTRIB_RELEASE")"
	fi
	major="${rel%%.*}"
	has_apk=0
	has_opkg=0
	has_apk_db=0
	if command -v apk >/dev/null 2>&1; then has_apk=1; fi
	if command -v opkg >/dev/null 2>&1; then has_opkg=1; fi
	if [ -d /etc/apk ] || [ -d /lib/apk ]; then has_apk_db=1; fi

	if [ -n "$major" ] && [ "$major" -ge 25 ] 2>/dev/null; then
		if [ "$has_apk" = 1 ]; then echo apk; return; fi
		if [ "$has_opkg" = 1 ]; then echo opkg; return; fi
		echo ""; return
	fi
	if [ -n "$major" ] && [ "$major" -eq "$major" ] 2>/dev/null; then
		if [ "$has_opkg" = 1 ]; then echo opkg; return; fi
		if [ "$has_apk" = 1 ]; then echo apk; return; fi
		echo ""; return
	fi
	if [ "$has_apk" = 1 ] && [ "$has_apk_db" = 1 ]; then echo apk; return; fi
	if [ "$has_opkg" = 1 ]; then echo opkg; return; fi
	if [ "$has_apk" = 1 ]; then echo apk; return; fi
	echo ""
}

sv_require_pkg() {
	SV_PKG="$(sv_pkg_kind)"
	if [ -z "$SV_PKG" ]; then
		echo "Нужен OpenWrt с opkg (23/24) или apk (25+)." >&2
		exit 1
	fi
}

sv_pkg_update() {
	sv_require_pkg
	echo "пакеты: $SV_PKG"
	if [ "$SV_PKG" = apk ]; then
		apk update
	else
		opkg update
	fi
}

sv_pkg_add() {
	sv_require_pkg
	if [ "$SV_PKG" = apk ]; then
		apk add "$@"
	else
		opkg install "$@"
	fi
}

sv_wdtt_slot() {
	m="$(uname -m 2>/dev/null || true)"
	case "$m" in
		aarch64|arm64) echo aarch64 ;;
		armv7l|armv8l) echo arm ;;
		mipsel|mips)
			endian="$(od -An -tu1 -j5 -N1 /bin/busybox 2>/dev/null | tr -d ' ')"
			[ "$endian" = 1 ] && echo mipsel || echo ""
			;;
		x86_64|amd64) echo x86_64 ;;
		*) echo "" ;;
	esac
}

require_arch() {
	slot="$(sv_wdtt_slot)"
	src="$ROOT/files/usr/lib/silent-vpn/wdtt/wdtt-client.$slot"
	if [ -z "$slot" ] || [ ! -f "$src" ]; then
		echo "Архитектура $(uname -m) не поддерживается. Нужны aarch64, arm, mipsel, x86_64." >&2
		exit 1
	fi
	SV_WDTT_SLOT="$slot"
	SV_WDTT_SRC="$src"
	if [ -f "$ROOT/ARCH" ] && [ "$(cat "$ROOT/ARCH")" != "$slot" ]; then
		echo "Архитектура пакета не совпадает с $slot." >&2
		exit 1
	fi
}

install_dns_nftset() {
	dnsmasq --version 2>/dev/null | grep -q ' nftset ' && return 0
	echo "Российские сервисы: требуется dnsmasq-full (nftset)"
	local work original result=0 config
	work="$(mktemp -d /tmp/sv-dns-package.XXXXXX)" || return 1
	config="${SV_DHCP_CONFIG:-/etc/config/dhcp}"
	cp "$config" "$work/dhcp" || return 1
	if [ "$SV_PKG" = apk ]; then
		apk add dnsmasq-full || result=1
	else
		original="$(opkg list-installed | awk '$1 == "dnsmasq" || $1 == "dnsmasq-dhcpv6" {print $1; exit}')"
		[ -n "$original" ] || original=dnsmasq
		# Cache both variants before removing the running resolver.
		(cd "$work" && opkg download "$original" && opkg download dnsmasq-full) || { rm -rf "$work"; return 1; }
		opkg remove "$original" || result=1
		if [ "$result" = 0 ] && ! opkg install "$work"/dnsmasq-full_*.ipk; then
			opkg install "$work"/"${original}"_*.ipk || true
			result=1
		fi
	fi
	cp "$work/dhcp" "$config"
	rm -rf "$work"
	/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
	[ "$result" = 0 ] && dnsmasq --version 2>/dev/null | grep -q ' nftset '
}

install_deps() {
	echo "Silent VPN — зависимости"
	sv_require_pkg
	if [ "$(id -u 2>/dev/null || echo 1)" != 0 ]; then
		echo "Нужен root. Подключитесь: ssh root@IP-роутера" >&2
		exit 1
	fi
	sv_pkg_update
	sv_pkg_add $DEPS
	sv_pkg_add curl || echo "curl не установлен. CALL IN попросит поставить панель ещё раз."
	install_dns_nftset
}

install_binary() {
	# Renaming also works if a previous process has not exited its old executable yet.
	if ! cp "$1" "$2.new" || ! chmod 0755 "$2.new" || ! mv -f "$2.new" "$2"; then
		rm -f "$2.new"
		return 1
	fi
}

install_wdtt() {
	rm -f /usr/bin/wdtt-client /usr/bin/svcloak /usr/bin/svpass
	install_binary "$SV_WDTT_SRC" /usr/bin/spass
	echo "обход: /usr/bin/spass ($SV_WDTT_SLOT)"
}

install_files() {
	if [ "$(id -u 2>/dev/null || echo 1)" != 0 ]; then
		echo "Нужен root. Подключитесь: ssh root@IP-роутера" >&2
		exit 1
	fi
	require_arch
	# A previous package put these on the main table and the router lost WAN until reboot.
	ip route del 0.0.0.0/1 dev svpath 2>/dev/null || true
	ip route del 128.0.0.0/1 dev svpath 2>/dev/null || true
	while ip rule del lookup 201 2>/dev/null; do :; done
	echo "Silent VPN — установка из $ROOT ($SV_WDTT_SLOT)"
	rm -f /var/log/silent-vpn.log /var/log/silent-vpn.log.tmp /var/log/silent-cloak.log /tmp/sv-fw.log
	mkdir -p /usr/lib/silent-vpn /www/silent-vpn /www/cgi-bin /etc/silent-vpn \
		/etc/uci-defaults /etc/hotplug.d/iface /etc/init.d /usr/sbin

	# Keep the large transport binary in /tmp until its one final copy to /usr/bin.
	for source in "$ROOT/files/usr/lib/silent-vpn/"*; do
		case "${source##*/}" in wdtt|dns) continue ;; esac
		cp -a "$source" /usr/lib/silent-vpn/
	done
	rm -rf /usr/lib/silent-vpn/wdtt
	if [ -f "$ROOT/files/usr/lib/silent-vpn/dns/silent-dns.$SV_WDTT_SLOT" ]; then
		install_binary "$ROOT/files/usr/lib/silent-vpn/dns/silent-dns.$SV_WDTT_SLOT" /usr/lib/silent-vpn/silent-dns
	fi
	cp -a "$ROOT/files/usr/sbin/silent-vpn-ctl" /usr/sbin/silent-vpn-ctl
	cp -a "$ROOT/files/usr/sbin/silent-vpn-policy" /usr/sbin/silent-vpn-policy
	cp -a "$ROOT/files/www/cgi-bin/." /www/cgi-bin/
	cp -a "$ROOT/web/." /www/silent-vpn/
	rm -f /www/silent-vpn/toggle-demo.html
	cp -a "$ROOT/files/etc/init.d/silent-vpn" /etc/init.d/silent-vpn
	cp -a "$ROOT/files/etc/init.d/silent-vpn-policy" /etc/init.d/silent-vpn-policy
	cp -a "$ROOT/files/etc/init.d/silent-vpn-dns" /etc/init.d/silent-vpn-dns
	chmod 0755 /etc/init.d/silent-vpn-dns
	# Reinstallation after --keep-data must retain the saved user configuration.
	if [ ! -f /etc/config/silent-vpn ]; then
		cp -a "$ROOT/files/etc/config/silent-vpn" /etc/config/silent-vpn
	fi
	uci -q set "silent-vpn.main.app_version=$(cat "$ROOT/VERSION")"
	uci -q commit silent-vpn
	cp -a "$ROOT/files/etc/hotplug.d/iface/99-silent-vpn" /etc/hotplug.d/iface/99-silent-vpn
	cp -a "$ROOT/files/etc/uci-defaults/99-silent-vpn" /etc/uci-defaults/99-silent-vpn
	if [ -f "$ROOT/uninstall.sh" ]; then
		cp -a "$ROOT/uninstall.sh" /usr/sbin/silent-vpn-uninstall
		chmod 0755 /usr/sbin/silent-vpn-uninstall
	fi
	install_wdtt
	cp "$ROOT/VERSION" /usr/lib/silent-vpn/VERSION
	printf '%s\n' "$SV_WDTT_SLOT" > /usr/lib/silent-vpn/ARCH
	cp "$ROOT/remote-install.sh" /usr/lib/silent-vpn/installer.sh
	cp "$ROOT/files/usr/sbin/silent-vpn-update" /usr/sbin/silent-vpn-update
	chmod 0755 /usr/sbin/silent-vpn-update

	chmod 0755 /usr/sbin/silent-vpn-ctl /www/cgi-bin/silent-entry /www/cgi-bin/silent-api \
		/etc/init.d/silent-vpn /etc/hotplug.d/iface/99-silent-vpn

	sh /etc/uci-defaults/99-silent-vpn || true
	/etc/init.d/silent-vpn enable
	/etc/init.d/silent-vpn start
	chmod 0755 /usr/sbin/silent-vpn-policy /etc/init.d/silent-vpn-policy
	/etc/init.d/silent-vpn-policy enable
	/etc/init.d/silent-vpn-policy start
	# Existing CGI/static routes read new files per request. Keep the OTA worker's
	# parent web service running; a fresh installation still needs its first index.
	if [ "${SILENT_OPENWRT_UPDATE:-0}" != 1 ]; then
		/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
	fi

	# Last step, after the service start: same UCI write that makes the panel name resolve.
	SV_LIB=/usr/lib/silent-vpn
	. /usr/lib/silent-vpn/lan-name.sh
	sv_lan_apply_dns || echo "Имя панели не прописалось" >&2

	url="http://$(sv_lan_ip).silent.vpn"
	echo
	echo "Готово: $url"
	echo "Войдите аккаунтом Silent и включите тумблер."
}

install_client() {
	require_arch
	if [ "${SILENT_OPENWRT_UPDATE:-0}" != 1 ] && [ -x /usr/sbin/silent-vpn-ctl ]; then
		. "$ROOT/files/usr/lib/silent-vpn/install-upgrade.sh"
		sv_install_upgrade "${1:-0}"
	else
		[ "${1:-0}" = 1 ] || install_deps
		install_files
	fi
}

cmd="${1:-all}"
case "$cmd" in
	deps)
		install_deps
		;;
	install|--skip-deps)
		install_client 1
		;;
	all|"")
		install_client 0
		;;
	uninstall)
		sh "$ROOT/uninstall.sh"
		;;
	*)
		echo "usage: sh install.sh [deps|install|all|uninstall]" >&2
		exit 2
		;;
esac
