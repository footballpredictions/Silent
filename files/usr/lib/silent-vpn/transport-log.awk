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
    } else if (line == "[ДИСП] Запись в WireGuard: 8 горутин") {
        print "Запись в WireGuard: 8 горутин"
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
