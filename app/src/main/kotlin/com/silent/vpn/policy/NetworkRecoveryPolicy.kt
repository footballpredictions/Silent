package com.silent.vpn.policy

import com.silent.vpn.policy.VpnNetworkConstants.MIN_TRANSPORT_RESTART_INTERVAL_MS

object NetworkRecoveryPolicy {
    const val VK_STARTUP_NETWORK_STALLED = "vk_startup_network_stalled"

    /** Карман/doze: radio на секунды теряет INTERNET — не убиваем libclient сразу. */
    const val PAUSE_AFTER_NO_INTERNET_MS = 8_000L

    /** VALIDATED мигает в doze <2с; дыра между вышками обычно длиннее. */
    const val VALIDATED_GAP_RECOVER_MS = 3_500L

    /** Окно, в котором возврат того же wifi/cell после blackout = реальное восстановление. */
    const val TRANSPORT_GAP_MAX_MS = 60_000L

    /**
     * Короче этого — OEM/vivo мигание INTERNET на лежащем телефоне, не дыра между вышками.
     * Раньше 400 мс давало cell_gap_restored и полный restart транспорта.
     */
    const val TRANSPORT_GAP_MIN_MS = VALIDATED_GAP_RECOVER_MS

    enum class SameTransportGap {
        NONE,
        RESTORE,
        DISCARD,
    }

    /**
     * Событие пришло по сети, на которой мы реально живём?
     *
     * Колбэк слушает все не-VPN сети, поэтому при живом Wi‑Fi прилетают события
     * соты, которую Android поднимает и гасит сам (IMS, MMS, чужие приложения).
     * Считать их дырой нашей сети нельзя — иначе получаем «восстановление»
     * и полный рестарт транспорта на неподвижном телефоне.
     */
    fun isOurUnderlyingNetwork(eventFp: String, currentFp: String, lastFp: String): Boolean {
        if (eventFp.isEmpty()) return false
        val ours = currentFp.ifEmpty { lastFp }
        return ours.isNotEmpty() && eventFp == ours
    }

    /**
     * Ставить lastBlackoutAtMs на onLosing?
     *
     * Шире, чем [isOurUnderlyingNetwork]: при умирающем Wi‑Fi Android часто уже
     * переключил default на cell — событие wifi≠current, но last ещё wifi.
     * Без метки дыры потом нет gap_restored / надёжного recover.
     * Чужая сота при живом Wi‑Fi (current=wifi, event=cell) по-прежнему игнор.
     */
    fun shouldMarkUnderlyingBlackout(eventFp: String, currentFp: String, lastFp: String): Boolean {
        if (eventFp.isEmpty()) return false
        if (isOurUnderlyingNetwork(eventFp, currentFp, lastFp)) return true
        // Handover: гаснет предыдущий транспорт, default уже новый.
        return lastFp.isNotEmpty() && eventFp == lastFp && currentFp.isNotEmpty() && currentFp != eventFp
    }

    /**
     * После паузы/чёрной дыры нельзя только reapply WG — UDP/WG сокеты уже мертвы.
     * Иначе «сеть вернулась», UI зелёный, а трафика нет до рубильника.
     */
    fun needsFullRestartAfterNetworkEvent(reason: String, wasPausedOrBlackout: Boolean): Boolean {
        if (needsUnderlyingWaitRestart(reason)) return true
        if (!wasPausedOrBlackout) return false
        val base = reason.substringBefore(':')
        return base == "available" ||
            base == "capabilities" ||
            base == "available_restored" ||
            base == "capabilities_restored" ||
            base == "lost_restored" ||
            base == "restored" ||
            base == "validated" ||
            base == "internet_restored" ||
            base == "phone_call_end"
    }

    /** Во время звонка не теряем recover — кладём в очередь до phone_call_end. */
    fun shouldQueueRecoveryDuringCall(phoneCallActive: Boolean, reason: String): Boolean {
        if (!phoneCallActive) return false
        val base = reason.substringBefore(':')
        return base != "phone_call_end"
    }

    /**
     * Несколько событий за звонок: не затирать switch/gap слабым available.
     * Чем выше rank — тем важнее для полного reconnect после звонка.
     */
    fun preferDeferredRecoveryReason(current: String?, incoming: String): String {
        val inc = incoming.trim()
        if (inc.isEmpty()) return current?.trim().orEmpty()
        val cur = current?.trim().orEmpty()
        if (cur.isEmpty()) return inc
        fun rank(r: String): Int = when (r.substringBefore(':')) {
            "transport_switch",
            "rat_switch",
            "link_handover",
            "wifi_gap_restored",
            "cell_gap_restored",
            "internet_restored",
            "underlying_blackout",
            "data_path_stalled",
            -> 3
            "available_restored",
            "capabilities_restored",
            "lost_restored",
            "restored",
            "phone_call_end",
            -> 2
            else -> 1
        }
        return if (rank(inc) >= rank(cur)) inc else cur
    }

    fun recoveryReasonAfterCallEnd(deferred: String?): String {
        val d = deferred?.trim().orEmpty()
        if (d.isEmpty()) return "phone_call_end"
        if (d.substringBefore(':') == "phone_call_end") return "phone_call_end"
        return d
    }

    fun wifiCellTransportTarget(oldFp: String, newFp: String): String? = when {
        oldFp == "cell" && newFp == "wifi" -> "wifi"
        oldFp == "wifi" && newFp == "cell" -> "mobile"
        else -> null
    }

    fun isRealNetworkRecoveryReason(reason: String): Boolean {
        val base = reason.substringBefore(':')
        return base == "available" ||
            base == "capabilities" ||
            base == "capabilities_restored" ||
            base == "available_restored" ||
            base == "lost_restored" ||
            base == "restored" ||
            base == "transport_switch" ||
            base == "validated" ||
            base == "validated_after_gap" ||
            base == "internet_restored" ||
            base == "phone_call_end" ||
            base == "underlying_blackout" ||
            base == "rat_switch" ||
            base == "cell_gap_restored" ||
            base == "wifi_gap_restored" ||
            base == "link_handover"
    }

    /**
     * Полный restart libclient + ожидание underlying.
     * Fast-path (только reapply WG) эти причины ломают: сокеты уже мертвы.
     */
    fun needsUnderlyingWaitRestart(reason: String): Boolean {
        val base = reason.substringBefore(':')
        return base == "transport_switch" ||
            base == "rat_switch" ||
            base == "cell_gap_restored" ||
            base == "wifi_gap_restored" ||
            base == "link_handover" ||
            base == "validated_after_gap" ||
            base == "internet_restored" ||
            base == "phone_call_end"
    }

    /**
     * TelephonyManager.NETWORK_TYPE_* без android-зависимости (JVM-тесты).
     * 4G и 5G (NR/LTE_CA) в одном ведре — NSA часто мигает LTE↔NR.
     */
    fun ratBucketFromNetworkType(type: Int): String = when (type) {
        1, 2, 4, 7, 11, 16 -> "2g" // GPRS/EDGE/CDMA/1xRTT/IDEN/GSM
        3, 5, 6, 8, 9, 10, 12, 14, 15, 17 -> "3g" // UMTS/EVDO/HSPA/EHRPD/TD-SCDMA
        13, 18, 19, 20 -> "4g" // LTE / IWLAN / LTE_CA / NR
        else -> ""
    }

    fun shouldRecoverOnRatChange(oldBucket: String, newBucket: String): Boolean =
        oldBucket.isNotEmpty() && newBucket.isNotEmpty() && oldBucket != newBucket

    fun shouldRecoverAfterTransportGap(
        lastBlackoutAtMs: Long,
        nowMs: Long,
        validated: Boolean,
        minGapMs: Long = TRANSPORT_GAP_MIN_MS,
        maxGapMs: Long = TRANSPORT_GAP_MAX_MS,
    ): Boolean = classifySameTransportGap(
        lastBlackoutAtMs = lastBlackoutAtMs,
        nowMs = nowMs,
        validated = validated,
        minGapMs = minGapMs,
        maxGapMs = maxGapMs,
    ) == SameTransportGap.RESTORE

    /**
     * Когда fp снова wifi/cell после пустого fingerprint:
     * RESTORE — реальная дыра (вышка/обрыв) → cell/wifi_gap_restored;
     * DISCARD — короткий blip, метку blackout надо сбросить, иначе через 3.5 с
     * та же метка превратится в «дыру» на уже живой сети.
     */
    fun classifySameTransportGap(
        lastBlackoutAtMs: Long,
        nowMs: Long,
        validated: Boolean,
        minGapMs: Long = TRANSPORT_GAP_MIN_MS,
        maxGapMs: Long = TRANSPORT_GAP_MAX_MS,
    ): SameTransportGap {
        if (lastBlackoutAtMs <= 0L) return SameTransportGap.NONE
        if (!validated) return SameTransportGap.NONE
        val dt = nowMs - lastBlackoutAtMs
        if (dt in minGapMs..maxGapMs) return SameTransportGap.RESTORE
        return SameTransportGap.DISCARD
    }

    /**
     * Полный restart из-за «дыры» только если туннель реально ставили на паузу
     * (8 с без INTERNET) или blackout длился как вышка, не 400 мс OEM-мигания.
     * Wi‑Fi↔LTE / звонок идут через needsUnderlyingWaitRestart без этой метки.
     */
    fun wasRealPauseOrBlackout(
        pausedForNetwork: Boolean,
        isTunnelPaused: Boolean,
        lastBlackoutAtMs: Long,
        nowMs: Long,
        minBlackoutMs: Long = TRANSPORT_GAP_MIN_MS,
        maxBlackoutMs: Long = TRANSPORT_GAP_MAX_MS,
    ): Boolean {
        if (pausedForNetwork || isTunnelPaused) return true
        if (lastBlackoutAtMs <= 0L) return false
        val dt = nowMs - lastBlackoutAtMs
        return dt in minBlackoutMs..maxBlackoutMs
    }

    fun shouldRecoverAfterValidatedGap(
        unvalidatedSinceMs: Long,
        nowMs: Long,
        minGapMs: Long = VALIDATED_GAP_RECOVER_MS,
    ): Boolean {
        if (unvalidatedSinceMs <= 0L) return false
        return nowMs - unvalidatedSinceMs >= minGapMs
    }

    fun shouldAcceptLinkHandover(
        lastHandoverMs: Long,
        nowMs: Long,
        dedupMs: Long = 30_000L,
    ): Boolean = lastHandoverMs <= 0L || nowMs - lastHandoverMs >= dedupMs

    fun shouldRecoverOnLinkAddrsChange(prev: String?, next: String): Boolean =
        !prev.isNullOrEmpty() && next.isNotEmpty() && prev != next

    /** AudioManager.MODE_RINGTONE/IN_CALL/IN_COMMUNICATION/CALL_SCREENING. */
    fun isPhoneCallAudioMode(mode: Int): Boolean = mode == 1 || mode == 2 || mode == 3 || mode == 4

    fun shouldFirePhoneCallEnd(wasActive: Boolean, callModeNow: Boolean): Boolean =
        wasActive && !callModeNow

    fun isSpuriousRecoveryReason(reason: String): Boolean {
        val base = reason.substringBefore(':')
        return base == "unhealthy" || base == "stale" || base == "watchdog_down"
    }

    /**
     * События, где UDP/WG сокеты почти наверняка мертвы — kill даже при живом процессе.
     * OEM-мигание той же соты / смена IPv4 сюда не входит.
     */
    fun mustRestartHealthyTransport(reason: String): Boolean {
        val base = reason.substringBefore(':')
        return base == "transport_switch" ||
            base == "rat_switch" ||
            base == "cell_gap_restored" ||
            base == "wifi_gap_restored" ||
            base == "link_handover" ||
            base == "data_path_stalled" ||
            base == VK_STARTUP_NETWORK_STALLED ||
            base == "phone_call_end" ||
            base == "internet_restored"
    }

    /**
     * VALIDATED alone is a system probe result, not a failed VPN data path.
     * A confirmed lost network or failed data probes cannot use process liveness.
     */
    fun shouldKeepHealthyTransport(reason: String, transportHealthy: Boolean): Boolean {
        if (!transportHealthy) return false
        return !mustRestartHealthyTransport(reason)
    }

    /** A live process and an installed WG interface can survive a failed VK startup. */
    fun shouldRetryVkStartup(
        bootstrap: Boolean,
        live: Boolean,
        activeWorkers: Int,
        dialFailed: Boolean,
        elapsedMs: Long,
        attempted: Boolean,
        authChallenge: Boolean,
    ): Boolean = !bootstrap && live && activeWorkers == 0 && dialFailed &&
        elapsedMs >= 30_000L && !attempted && !authChallenge

    fun isVkStartupDialFailure(line: String): Boolean =
        line.contains("kind=network", ignoreCase = true) &&
            line.contains("dial tcp", ignoreCase = true) &&
            (line.contains("i/o timeout", ignoreCase = true) ||
                line.contains("no route to host", ignoreCase = true) ||
                line.contains("network is unreachable", ignoreCase = true))

    /** A failed VPN server does not invalidate working physical DIRECT sockets. */
    fun shouldRecoverDirectNetwork(reason: String, wasPaused: Boolean): Boolean =
        reason.substringBefore(':') != "data_path_stalled" &&
            reason.substringBefore(':') != VK_STARTUP_NETWORK_STALLED &&
            (wasPaused || mustRestartHealthyTransport(reason))

    data class TransportRestartInput(
        val bootstrapMode: Boolean,
        val reason: String,
        val transportHealthy: Boolean,
        val workerRampUpActive: Boolean,
        val activeWorkers: Int,
        val totalWorkers: Int?,
        val lastTransportRestartMs: Long,
        val nowMs: Long,
        val minRestartIntervalMs: Long = MIN_TRANSPORT_RESTART_INTERVAL_MS,
    )

    fun shouldSkipTransportRestart(input: TransportRestartInput): Boolean {
        if (input.bootstrapMode) return true
        if (isRealNetworkRecoveryReason(input.reason)) return false
        if (!input.transportHealthy) return false
        if (input.workerRampUpActive) return true
        if (input.activeWorkers < 1) return false
        val total = input.totalWorkers ?: return isSpuriousRecoveryReason(input.reason)
        if (input.activeWorkers < total / 2) return false
        val sinceRestart = input.nowMs - input.lastTransportRestartMs
        if (isSpuriousRecoveryReason(input.reason)) {
            if (input.lastTransportRestartMs > 0L && sinceRestart < input.minRestartIntervalMs) return true
            return true
        }
        if (input.reason.startsWith("restart:") &&
            input.lastTransportRestartMs > 0L &&
            sinceRestart < input.minRestartIntervalMs
        ) {
            return true
        }
        return false
    }

    fun shouldDeferRecoveryForPhoneCall(phoneCallActive: Boolean): Boolean = phoneCallActive

    /** Пауза только после устойчивой дыры, не по миганию VALIDATED. */
    fun shouldPauseForLostInternet(
        anyOnline: Boolean,
        alreadyPaused: Boolean,
        noInternetSinceMs: Long,
        nowMs: Long,
        pauseAfterMs: Long = PAUSE_AFTER_NO_INTERNET_MS,
    ): Boolean {
        if (alreadyPaused || anyOnline) return false
        if (noInternetSinceMs <= 0L) return false
        return nowMs - noInternetSinceMs >= pauseAfterMs
    }

    fun shouldRestoreAfterInternet(
        wasOnline: Boolean?,
        pausedForNetwork: Boolean,
        anyOnline: Boolean,
        validatedOnline: Boolean,
    ): Boolean = (wasOnline == false || pausedForNetwork) && (anyOnline || validatedOnline)

    /**
     * Флаг «сеть была»: INTERNET на underlying, без требования VALIDATED.
     * Иначе doze на LTE каждые 2 с шлёт internet_restored и рвёт туннель.
     */
    fun nextUnderlyingOnlineFlag(validatedOnline: Boolean, anyOnline: Boolean): Boolean =
        validatedOnline || anyOnline

    data class UnderlyingReadySample(
        val elapsedMs: Long,
        val fingerprint: String,
        val validated: Boolean,
        val anyInternet: Boolean,
        val preferTransport: String?,
        val preferHoldMs: Long = 3_500L,
    )

    fun preferTransportFromReason(reason: String): String? = when {
        reason.startsWith("transport_switch:wifi") ||
            reason.startsWith("wifi_gap") ||
            reason.startsWith("link_handover:wifi") -> "wifi"
        reason.startsWith("transport_switch:mobile") ||
            reason.startsWith("cell_gap") ||
            reason.startsWith("rat_switch") ||
            reason.startsWith("link_handover:cell") -> "cell"
        else -> null
    }

    /** Нормализация prefer для awaitUnderlyingReady. */
    fun normalizePreferTransport(preferTransport: String?): String? = when (preferTransport) {
        "wifi", "eth" -> "wifi"
        "mobile", "cell" -> "cell"
        else -> null
    }

    /**
     * Решение «сеть готова» без Android API — для тестов LTE/airplane/preferHold.
     * Зеркалит VpnNetworkHelper.awaitUnderlyingReady.
     */
    fun shouldAcceptUnderlyingReady(sample: UnderlyingReadySample): Boolean {
        val want = normalizePreferTransport(sample.preferTransport)
        if (sample.validated) {
            val match = when (want) {
                "wifi" -> sample.fingerprint == "wifi" || sample.fingerprint == "eth"
                "cell" -> sample.fingerprint == "cell"
                else -> sample.fingerprint.isNotEmpty()
            }
            if (match || want == null || sample.elapsedMs >= sample.preferHoldMs) {
                return true
            }
        }
        // LTE после airplane часто без VALIDATED — any INTERNET после 1.2с + preferHold.
        if (
            sample.anyInternet &&
            sample.elapsedMs >= 1_200L &&
            (want == null || sample.elapsedMs >= sample.preferHoldMs)
        ) {
            return true
        }
        return false
    }

    fun shouldAcceptUnderlyingReadyOnTimeout(anyInternet: Boolean): Boolean = anyInternet
}
