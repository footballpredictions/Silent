# Summarize only recognized events. Never forward raw process output.
BEGIN { ready = -1; last_ready = -2; last_active = -1 }
/./ {
    line = $0
    sub(/^[0-9\/:. ]+/, "", line)
    if (line ~ /^\[ДИСП\] Воркер #[0-9]+ (зарегистрирован \(всего:|отключён \(осталось:) [0-9]+\)$/) {
        n = line
        sub(/^.*: /, "", n)
        sub(/\)$/, "", n)
        if (n + 0 <= target) ready = n + 0
    } else if (line ~ /^\[ДИСП\] Пакетная запись: до [0-9]+ датаграмм$/) {
        sub(/^\[ДИСП\] /, "", line)
        print line
        fflush()
    } else if (line == "[ДИСП] Пакетная запись недоступна") {
        print "Пакетная запись недоступна. Передача по одной датаграмме"
        fflush()
    } else if (line ~ /^\[ДИСП\] Приёмный буфер: [0-9]+ КиБ$/) {
        sub(/^.*: /, "", line)
        printf "Буфер сокета 9000 — %.0f КиБ\n", line + 0
        fflush()
    } else if (line ~ /^\[ДИСП\] Переполнение очереди: [0-9]+$/) {
        sub(/^.*: /, "", line)
        printf "Очередь VPN — отброшено пакетов %.0f\n", line + 0
        fflush()
    } else if (line ~ /^\[СТАТИСТИКА\] Активных: [0-9]+ \| Трафик: /) {
        sub(/^\[СТАТИСТИКА\] Активных: /, "", line)
        sub(/ .*/, "", line)
        active = line + 0
        if (active > target) next
        if (ready != last_ready || active != last_active) {
            if (ready >= 0)
                printf "Потоки — готово %d/%d, соединений %d\n", ready, target, active
            else
                printf "Потоки — соединений %d/%d\n", active, target
            last_ready = ready
            last_active = active
        }
        report_retries()
        if (iface != "") sample_traffic()
        fflush()
    } else if (line ~ /^\[ВОРКЕР #[0-9]+\] /) {
        sub(/^\[ВОРКЕР #[0-9]+\] /, "", line)
        if (line ~ /^(\[DTLS\] Реле не ответило|DTLS handshake — повтор)/) dtls++
        else if (line ~ /^\[TURN\] (Квота|Все серверы на паузе)/) quota++
        else if (line ~ /^\[TURN\] (Allocate вернул неполный ответ|Ошибка allocation\/кредов)/) allocate++
        else if (line ~ /^(Ошибка конфига:|Сервер ещё не выдал WireGuard-конфиг)/) config++
    }
}
END { report_retries() }
function report_retries() {
    if (dtls || quota || allocate || config)
        printf "Повторы транспорта — DTLS %d, квота TURN %d, TURN Allocate %d, GETCONF %d\n", dtls, quota, allocate, config
    dtls = quota = allocate = config = 0
}

# The WDTT tick is a trigger, not a clock. Use monotonic uptime and only the
# WireGuard interface counters. Never copy a line from procfs into the log.
function sample_traffic(    file, row, fields, now, rx, tx, elapsed, down, up, cpu, errors, drops) {
    file = root "/uptime"
    if ((getline row < file) <= 0) { close(file); return }
    close(file)
    split(row, fields)
    now = fields[1] + 0
    file = root "/net/dev"
    rx = tx = -1
    while ((getline row < file) > 0) {
        sub(/^[ \t]+/, "", row)
        if (split(row, fields) >= 17 && fields[1] == iface ":") {
            rx = fields[2] + 0
            tx = fields[10] + 0
            break
        }
    }
    close(file)
    if (rx < 0 || tx < 0) return
    cpu = busiest_core()
    errors = udp_errors()
    drops = transport_drops()
    elapsed = now - previous_time
    if (previous_time > 0 && elapsed >= 1 && elapsed <= 10 && rx >= previous_rx && tx >= previous_tx) {
        down = (rx - previous_rx) / (elapsed * 125000)
        up = (tx - previous_tx) / (elapsed * 125000)
        # A new burst after a quiet period can have a lower peak than the last one.
        if (down >= 1 || up >= 1) last_activity = now
        else if (now - last_activity >= 12) peak_down = peak_up = 0
        if (down >= peak_down * 1.1 + 1 || up >= peak_up * 1.1 + 1) {
            printf "Замер VPN — ↓ %.1f ↑ %.1f Мбит/с%s%s%s\n", down, up, cpu, errors, drops
            if (down > peak_down) peak_down = down
            if (up > peak_up) peak_up = up
        }
    }
    previous_time = now
    previous_rx = rx
    previous_tx = tx
}

function busiest_core(    file, row, fields, core, total, idle, delta, busy, peak, name, i) {
    file = root "/stat"
    peak = -1
    while ((getline row < file) > 0) {
        if (row !~ /^cpu[0-9]+ /) continue
        split(row, fields)
        core = fields[1]
        total = 0
        for (i = 2; i <= 9; i++) total += fields[i]
        idle = fields[5] + fields[6]
        delta = total - cpu_total[core]
        if (core in cpu_total && delta > 0) {
            busy = 100 * (1 - (idle - cpu_idle[core]) / delta)
            if (busy >= 0 && busy <= 100 && busy > peak) {
                peak = busy
                name = substr(core, 4) + 0
            }
        }
        cpu_total[core] = total
        cpu_idle[core] = idle
    }
    close(file)
    return peak < 0 ? "" : sprintf(", CPU%d %.0f%%", name, peak)
}

function udp_errors(    file, row, fields, count, i, rx, tx, errors, result) {
    file = root "/net/snmp"
    while ((getline row < file) > 0) {
        if (row !~ /^Udp: /) continue
        count = split(row, fields)
        for (i = 2; i <= count; i++) {
            if (fields[i] == "RcvbufErrors") rx = i
            if (fields[i] == "SndbufErrors") tx = i
        }
        if (rx && tx && (getline row < file) > 0 && row ~ /^Udp: / && split(row, fields) == count) {
            errors = fields[rx] + fields[tx]
            if (have_udp && errors >= previous_udp)
                result = sprintf(", ошибки буферов датаграмм %.0f", errors - previous_udp)
            previous_udp = errors
            have_udp = 1
        }
        break
    }
    close(file)
    return result
}

# The IPv4 listener in cloak.sh binds 127.0.0.1:9000. The socket inode
# distinguishes a restarted listener from a new loss on the same socket.
function transport_drops(    file, row, fields, count, inode, drops, result) {
    file = root "/net/udp"
    if ((getline row < file) <= 0 || row !~ /drops[ \t]*$/) { close(file); return "" }
    while ((getline row < file) > 0) {
        sub(/^[ \t]+/, "", row)
        count = split(row, fields)
        if (fields[2] != "0100007F:2328" || count < 13 || fields[count] !~ /^[0-9]+$/) continue
        inode = fields[10]
        drops = fields[count] + 0
        if (inode == previous_inode && drops >= previous_drops)
            result = sprintf(", потери сокета 9000 — %.0f", drops - previous_drops)
        previous_inode = inode
        previous_drops = drops
        break
    }
    close(file)
    return result
}
