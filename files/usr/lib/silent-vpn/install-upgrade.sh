# Manual upgrades use the package's helpers, including when updating old clients.
# Called in a subshell so traps and update-only settings never leak to the caller.
sv_install_upgrade() (
	SV_RUN=/var/run/silent-vpn
	. "$ROOT/files/usr/lib/silent-vpn/update.sh"
	mkdir -p "$SV_RUN"
	if ! mkdir "$SV_RUN/update.lock" 2>/dev/null; then
		if sv_update_busy; then
			echo 'Дождитесь завершения обновления.' >&2
			exit 1
		fi
		mkdir "$SV_RUN/update.lock/reclaim" 2>/dev/null || exit 1
		if sv_update_busy; then
			rmdir "$SV_RUN/update.lock/reclaim" 2>/dev/null || true
			exit 1
		fi
		rm -rf "$SV_RUN/update.lock"
		mkdir "$SV_RUN/update.lock" 2>/dev/null || exit 1
	fi
	echo "$$" > "$SV_RUN/update.lock/pid"
	SV_SWAP_DIR=""
	SV_INSTALL_RESUME=0
	SV_INSTALL_PAUSED=0
	sv_install_upgrade_finish() {
		result=$?
		trap - EXIT HUP INT TERM
		set +e
		if [ -n "${SV_SWAP_DIR:-}" ]; then
			if [ "$result" != 0 ] && [ "${SV_SWAP_READY:-0}" = 1 ]; then
				/etc/init.d/silent-vpn-policy stop >/dev/null 2>&1 || true
				/etc/init.d/silent-vpn-dns stop >/dev/null 2>&1 || true
			fi
			if ! sv_swap_finish "$result"; then
				SV_INSTALL_RESUME=0
			elif [ "$result" != 0 ]; then
				echo 'Установка не завершена. Предыдущая сборка восстановлена.' >&2
			fi
		fi
		# Only the bootstrap's disposable payload may be released here. Leave a
		# manually unpacked source directory alone, and reject nested stage names.
		case "${SILENT_OPENWRT_STAGE:-}" in
			/tmp/sv-install.*)
				case "${SILENT_OPENWRT_STAGE#/tmp/sv-install.}" in
					''|*/*) ;;
					*)
						if [ "$ROOT" = "$SILENT_OPENWRT_STAGE/silent-vpn" ] || [ "$ROOT" = "$SILENT_OPENWRT_STAGE/Silent-openwrt" ]; then
							rm -rf "$ROOT"
						fi ;;
				esac ;;
		esac
		# Release the payload's RAM before reconnecting; keep the update lock until done.
		if [ "$SV_INSTALL_PAUSED" = 1 ]; then
			/etc/init.d/silent-vpn-policy start >/dev/null 2>&1 || true
			if [ "$SV_INSTALL_RESUME" = 1 ]; then
				/usr/sbin/silent-vpn-ctl connect >/dev/null 2>&1 || echo 'Подключите VPN кнопкой включения.' >&2
			fi
		fi
		rm -rf "$SV_RUN/update.lock"
		exit "$result"
	}
	trap sv_install_upgrade_finish EXIT
	trap 'exit 1' HUP INT TERM
	[ "${1:-0}" = 1 ] || install_deps
	if [ -f /etc/config/silent-vpn ]; then
		needed="$(du -sk /etc/config/silent-vpn | awk '{print $1}')"
		free="$(df -Pk /usr | awk 'END {print $4}')"
		[ "$free" -ge "$needed" ] || { echo "Недостаточно места для настроек. Свободно $free КБ, нужно $needed КБ." >&2; exit 1; }
	fi
	# Preserve whether the user had VPN on, even when the tunnel is temporarily down.
	[ ! -f "$SV_RUN/connected" ] || SV_INSTALL_RESUME=1
	SV_INSTALL_PAUSED=1
	/etc/init.d/silent-vpn-policy stop >/dev/null 2>&1 || true
	/usr/sbin/silent-vpn-ctl disconnect >/dev/null 2>&1 || true
	/etc/init.d/silent-vpn-dns stop >/dev/null 2>&1 || true
	sv_swap_begin
	SILENT_OPENWRT_UPDATE=1 install_files
)
