#!/bin/sh
# Shared router bootstrap dispatches here only inside Keenetic's Entware shell.
set -eu
umask 077
export PATH=/opt/sbin:/opt/bin:/usr/sbin:/usr/bin:/sbin:/bin
[ "$(id -u)" = 0 ] || { echo 'Войдите в root shell Entware'; exit 1; }
[ -x /opt/bin/opkg ] && [ -d /opt/etc/ndm ] || { echo 'Сначала настройте Entware и подключитесь к его SSH (порт 22 или 222).'; exit 1; }
case "$(uname -m)" in
    aarch64|arm64) slot=aarch64 ;;
    armv7*|armv8l) slot=armv7 ;;
    armv5*|armv6*|arm) slot=armv5 ;;
    mips*) case "$(od -An -tu1 -j5 -N1 /bin/sh | tr -d ' \n')" in 1) slot=mipsel ;; 2) slot=mips ;; *) echo 'Неизвестный MIPS ABI'; exit 1 ;; esac ;;
    x86_64|amd64) slot=x86_64 ;;
    i386|i486|i586|i686) slot=i386 ;;
    *) echo 'CPU не поддерживается'; exit 1 ;;
esac

# Read only the size hints before installing a JSON tool. The download still
# requires full metadata validation with the platform's JSON tool below.
sv_preview_sizes() {
	awk -v platform="$1" -v cpu="$2" '
		{ gsub(/[[:space:]]/, ""); doc = doc $0 }
		function enter(key,    marker, pos) {
			marker = "\"" key "\":{"
			pos = index(doc, marker)
			if (!pos) exit 1
			doc = substr(doc, pos + length(marker))
		}
		END {
			enter(platform)
			# The per-architecture records are flat objects. Stop at this
			# platform before selecting the CPU shared with another platform.
			sub(/}}.*/, "", doc)
			enter("arches"); enter(cpu)
			sub(/}.*/, "", doc)
			n = split(doc, fields, ",")
			for (i = 1; i <= n; i++) {
				if (fields[i] ~ /^"size":[1-9][0-9]*$/) size = substr(fields[i], 8) + 0
				if (fields[i] ~ /^"unpacked_size":[1-9][0-9]*$/) unpacked = substr(fields[i], 17) + 0
			}
			if (size <= 0 || size > 67108864 || unpacked <= 0 || unpacked > 268435456) exit 1
			printf "%.0f %.0f\n", size, unpacked
		}' "$3"
}

sv_require_memory() {
	local label="$1" free="$2" needed="$3"
	case "$free" in ''|*[!0-9]*) echo "Не удалось проверить объём памяти ($label). Установка остановлена." >&2; return 1 ;; esac
	if [ "$free" -lt "$needed" ]; then
		LC_ALL=C awk -v label="$label" -v free="$free" -v need="$needed" 'BEGIN {
			printf "Недостаточно %s. Сейчас свободно %.1f МБ, нужно %.1f МБ. Установка остановлена.\n",
				label, int(free * 10 / 1024) / 10, int((need * 10 + 1023) / 1024) / 10
		}' >&2
		return 1
	fi
}

sv_ram() {
	local available
	available="$(awk '/^MemAvailable:/ {a=$2; found=1} /^MemFree:/ {f=$2} END {print found ? a : f}' /proc/meminfo)" || available=""
	sv_require_memory 'оперативной памяти' "$available" "$1"
}

sv_preflight() {
    local needed free
    needed=$(( ($1 + $2 * 2 + 1023) / 1024 + 8192 ))
    free=$(df -Pk "$STAGE" | awk 'END {print $4}')
    sv_require_memory 'места на накопителе Entware (/opt)' "$free" "$needed" || return 1
    sv_ram 32768
}

echo 'Проверяем место на накопителе Entware и оперативную память…'
mkdir -p /opt/share
STAGE=$(mktemp -d /opt/share/silent-keenetic-install.XXXXXX)
cleanup() { [ -z "${STAGE:-}" ] || rm -rf "$STAGE"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
wget -q -O "$STAGE/releases.json" https://silentvpn3.github.io/releases.json || {
    echo 'Не удалось скачать список сборок. Проверьте интернет, дату и сертификаты Entware.' >&2; exit 1
}
sizes=$(sv_preview_sizes keenetic "$slot" "$STAGE/releases.json") || {
    echo "Не удалось определить размер пакета Keenetic для $slot." >&2; exit 1
}
sv_preflight "${sizes% *}" "${sizes#* }"
echo 'Памяти достаточно. Начинаем установку.'
/opt/bin/opkg update
/opt/bin/opkg install jq ca-bundle wget-ssl ip-full ipset iptables
for cmd in jq wget sha256sum tar; do command -v "$cmd" >/dev/null || { echo "Не найдена команда $cmd"; exit 1; }; done
jq -e --arg arch "$slot" '.keenetic.arches[$arch]' "$STAGE/releases.json" > "$STAGE/info.json"
version=$(jq -r '.version' "$STAGE/info.json")
sha=$(jq -r '.sha256' "$STAGE/info.json")
size=$(jq -r '.size' "$STAGE/info.json")
unpacked=$(jq -r '.unpacked_size' "$STAGE/info.json")
printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || exit 1
printf '%s\n' "$sha" | grep -Eq '^[0-9a-f]{64}$' || exit 1
# Entware jq may omit Oniguruma. Validate the hex alphabet in ash.
build=$(jq -r '.build_id' "$STAGE/info.json")
case "$build" in
    *[!0123456789abcdef]*|'') echo 'Некорректный build_id пакета Keenetic.' >&2; exit 1 ;;
esac
[ "${#build}" -eq 64 ] || { echo 'Некорректная длина build_id пакета Keenetic.' >&2; exit 1; }
jq -e --arg arch "$slot" --arg build "$build" '.platform=="keenetic" and .arch==$arch and .build_id==$build and (.size|type)=="number" and .size>0 and .size<=67108864 and (.unpacked_size|type)=="number" and .unpacked_size>0 and .unpacked_size<=268435456' "$STAGE/info.json" >/dev/null
sv_preflight "$size" "$unpacked"
fetch_verified_package() {
    local url="$1" file="$2"
    if wget -T 15 -O "$file" "$url"; then
        if [ "$(wc -c < "$file" | tr -d ' ')" != "$size" ]; then
            echo 'Размер пакета не совпал.' >&2
        elif [ "$(sha256sum "$file" | awk '{print $1}')" != "$sha" ]; then
            echo 'SHA256 пакета не совпал.' >&2
        else
            return 0
        fi
    fi
    rm -f "$file"
    return 1
}

filename="silent-vpn-keenetic-$version-$slot.tar.gz"
archive="$STAGE/package.tar.gz"
echo "Keenetic: скачивание $slot, версия $version"
if ! fetch_verified_package "https://silentvpn3.github.io/keenetic/$filename" "$archive"; then
    echo 'Пробуем скачать пакет из GitHub Releases.'
    fetch_verified_package "https://github.com/silentvpn3/silentvpn3.github.io/releases/download/v$version/$filename" "$archive" || {
        echo 'Не удалось скачать и проверить пакет Keenetic.' >&2
        exit 1
    }
fi
prefix="silent-vpn-keenetic-$version"
# Reject links, devices, traversal and foreign roots before extracting anything.
tar -tzf "$STAGE/package.tar.gz" > "$STAGE/members"
awk -v prefix="$prefix/" 'index($0,prefix)!=1 || /(^|\/)\.\.?(\/|$)/ || /\\/ {bad=1} END {exit bad}' "$STAGE/members"
tar -tvzf "$STAGE/package.tar.gz" > "$STAGE/modes"
awk 'substr($0,1,1)!="-" {bad=1} END {exit bad}' "$STAGE/modes"
tar -xzf "$STAGE/package.tar.gz" -C "$STAGE"
work="$STAGE/$prefix"
[ "$(cat "$work/ARCH")" = "$slot" ] && [ "$(cat "$work/VERSION")" = "$version" ] || { echo 'Неверный ARCH/VERSION'; exit 1; }
jq -e --arg arch "$slot" --arg version "$version" --arg build "$build" '.schema_version==1 and .platform=="keenetic" and .arch==$arch and .version==$version and .build_id==$build' "$work/PACKAGE.json" >/dev/null
sh "$work/install.sh" --no-deps
echo 'Готово. Временные файлы установки удаляются.'
