package com.silent.vpn.vpn

import com.silent.vpn.util.isAliveCompat
import com.silent.vpn.util.waitForCompat
import com.silent.vpn.util.destroyForciblyCompat
import android.content.Context
import androidx.compose.runtime.Stable
import com.silent.vpn.BuildConfig
import com.silent.vpn.data.DnsSettings
import com.silent.vpn.data.HashChannelHelper
import com.silent.vpn.data.SilentPrefs
import com.silent.vpn.data.SilentRepository
import com.silent.vpn.di.AppEntryPoint
import com.silent.vpn.policy.ApiOverlayLease
import com.silent.vpn.service.VpnSessionState
import com.silent.vpn.util.DebugLog
import com.silent.vpn.util.DevicePlatform
import com.silent.vpn.vpn.captcha.CaptchaWebViewManager
import com.silent.vpn.vpn.captcha.ManlCaptchaWebViewManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.CancellationException
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import dagger.hilt.android.EntryPointAccessors

/**
 * WDTT-туннель — логика как в [proxy-turn-vk-android](https://github.com/amurcanov/proxy-turn-vk-android):
 * libclient → box WireGuard → сразу UP; воркеры набираются в том же процессе.
 */
@Stable
data class LogEntry(
    val key: String,
    val message: String,
    val count: Int = 1,
    val priority: Int = 99,
    val isError: Boolean = false,
)

object WdttTunnelManager {
    private const val TAG = "WdttTunnelManager"
    private const val NETWORK_RESTART_GRACE_MS = 30_000L
    /** GETCONF в libclient ждёт ответ до 15 с — кеш раньше даёт устаревший WG и 0 трафика. */
    private const val MAIN_WG_CACHE_FALLBACK_MS = 22_000L
    private const val MAIN_WG_CACHE_FALLBACK_AFTER_ERR_MS = 28_000L
    /** После первого старта не дёргаем фоновый site-bypass reapply (иначе OFF/ON иконки). */
    private const val SITE_BYPASS_REAPPLY_GRACE_MS = 60_000L
    /** QS-плитка: libclient уже слушает :9000, WG можно поднять до ramp-up воркеров. */
    private const val TILE_WG_CACHE_FALLBACK_MS = 3_000L
    private const val TILE_WG_CACHE_FALLBACK_AFTER_ERR_MS = 5_000L
    private const val ZERO_TRAFFIC_RESTART_MS = 35_000L
    private const val ZERO_TRAFFIC_MB_THRESHOLD = 0.08

    private enum class WgConfigSource { NONE, API_CACHE, GETCONF }

    val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile var isLoggingEnabled = true

    @Volatile private var process: Process? = null
    private var readerJob: Job? = null
    private var watchdogJob: Job? = null
    private var russianPolicyJob: Job? = null
    private var bootstrapFallbackJob: Job? = null
    private var mainWgFallbackJob: Job? = null
    private var confPollJob: Job? = null
    private var wgConfigRetryJob: Job? = null
    private var wgHelper: WireGuardHelper? = null
    private var deferredApiWgConfig: String? = null
    private var wgApplyJob: Job? = null
    @Volatile private var wgApplyScheduled = false
    private var lastWgApplyAttemptMs = 0L
    private var pendingWgConfigOverride: String? = null
    private var pendingWgConfigSource: WgConfigSource = WgConfigSource.GETCONF
    @Volatile private var wgConfigPending = false
    private var appliedWgConfigSource = WgConfigSource.NONE
    private var lastGetconfErrorMs = 0L
    private val startStopMutex = Mutex()
    private val wgApplyMutex = Mutex()

    private var floodCount = 0
    @Volatile
    private var floodEscalatePending = false

    fun consumeFloodEscalate(): Boolean {
        val v = floodEscalatePending
        floodEscalatePending = false
        return v
    }

    fun noteFloodEscalateFromLog(line: String) {
        if (VkAuthLogPolicy.shouldEscalateFromLog(line)) {
            floodCount++
            floodEscalatePending = true
        }
    }
    private var mismatchCount = 0
    private var refusedCount = 0
    private var currentHashErrorCount = 0
    private var wrapAuthTimeoutCount = 0
    @Volatile var processStartedAtMs = 0L
    @Volatile private var lastActiveAtMs = 0L

    private var lastParams: Params? = null
    private var lastContext: Context? = null
    private var lastWgConfig: String? = null
    private var isBootstrapMode = false
    /** Splash уже показал отзыв: WG только из GETCONF, кеш не поднимает интернет. */
    @Volatile var requireGetconfAccess = false
        private set
    private val wgExcludeIps = java.util.concurrent.CopyOnWriteArraySet<String>()
    /** CIDR/IP из пользовательских исключений сайтов (PREF_BYPASS_ROUTES). */
    private val siteBypassCidrs = linkedSetOf<String>()
    private var lastBootstrapRouteReloadMs = 0L
    private var lastSiteBypassRefreshMs = 0L
    @Volatile private var siteBypassResolving = false
    private var sessionVkHashes: List<String> = emptyList()
    private val groupHashPrefix = mutableMapOf<Int, String>()

    @Volatile private var apiOverlayActive = false
    private var overlayLease = ApiOverlayLease.State()
    @Volatile private var suppressNetworkRecovery = false
    private var overlayRestoreSuppressed = false
    private var lastOverlayEndedMs = 0L
    private var lastWgApplyAtMs = 0L
    private var wgApplySettleJob: Job? = null
    private val minOverlayIntervalMs = 60_000L
    private val overlayEnterDelayMs = 800L

    private var captchaSolveJob: Job? = null
    private val captchaSession = AtomicInteger(0)
    @Volatile private var captchaInProgress = false
    @Volatile private var captchaManualInProgress = false
    @Volatile private var captchaQueueProcessing = false
    private val captchaQueue = java.util.concurrent.ConcurrentLinkedQueue<CaptchaQueueEntry>()
    private var lastCaptchaRedirectUri: String? = null
    private var lastCaptchaScheduledMs = 0L
    private var libclientCrashRestarts = 0
    private val libclientStderrRing = ArrayDeque<String>(128)

    private data class CaptchaQueueEntry(
        val requestMode: String,
        val redirectUri: String,
        val sessionToken: String,
    )

    val running = MutableStateFlow(false)
    val tunnelReady = MutableStateFlow(false)
    val logs = MutableStateFlow<List<LogEntry>>(emptyList())
    val unreadErrorCount = MutableStateFlow(0)
    val stats = MutableStateFlow("Ожидание данных…")
    val activeWorkers = MutableStateFlow(0)
    val lastError = MutableStateFlow<String?>(null)
    /** Живой GETCONF по DTLS (не вчерашний wg-turn.conf). Второй канал сверки подписки. */
    val liveGetconfApplied = MutableStateFlow(false)

    data class Params(
        val serverIp: String,
        val serverPort: Int,
        val vkHashes: List<String>,
        val wdttPassword: String,
        val deviceId: String,
        val listenPort: Int = 9000,
        val workers: Int = 12,
        val activeHashCount: Int = HashChannelHelper.MAX_HASHES,
        val captchaMode: String = "auto",
        val vkAuthMode: String = "vkcalls",
        val adaptiveRelays: Boolean = false,
        val apiWgConfig: String? = null,
        val isBootstrap: Boolean = false,
        val payment: Boolean = false,
        val paymentApiOnly: Boolean = false,
        val paymentBankIps: List<String> = emptyList(),
        /** Быстрый WG из кеша конфига (плитка QS, холодный старт). */
        val fastWgCache: Boolean = false,
        /** Подписка отозвана локально — не применять API_CACHE, ждать GETCONF. */
        val requireGetconfAccess: Boolean = false,
    )

    fun isGetconfWgUp(): Boolean =
        tunnelReady.value &&
            appliedWgConfigSource == WgConfigSource.GETCONF &&
            liveGetconfApplied.value

    class ApiOverlayBlockedException(message: String) : Exception(message)

    fun clearUnreadErrors() {
        unreadErrorCount.value = 0
    }

    fun clearLogs() {
        logs.value = emptyList()
        if (!running.value) activeWorkers.value = 0
    }

    /**
     * UI «Лог VPN» + logcat. Для olcrtc/диагностики — всегда в панель.
     * (Ранее traceApp писал только logcat → лог в приложении пустой.)
     */
    fun logUi(key: String, message: String, priority: Int = 2, isError: Boolean = false) {
        updateLog(key, message, priority, isError)
        if (isError) android.util.Log.w("App", message) else android.util.Log.i("App", message)
        // Все olcrtc-* события → единый фильтр Logcat: tag:SVPN_OLC
        if (key.startsWith("olcrtc") || key.contains("olcrtc", ignoreCase = true)) {
            com.silent.vpn.util.OlcrtcDiag.fromUiKey(key, message, isError)
        }
    }

    /** Совместимость: то же, что [logUi]. */
    fun traceApp(key: String, message: String, isError: Boolean = false) {
        logUi(key, message, priority = if (isError) 99 else 2, isError = isError)
    }

    private fun mirrorErrorToAppLog(message: String) {
        android.util.Log.w("libclient", message)
    }

    private fun ingestTurnHostsFromLine(line: String): Boolean {
        if (!isBootstrapMode) return false
        val match = Regex("""TURN:\s*\[([^\]]+)\]""").find(line) ?: return false
        var added = false
        match.groupValues[1].trim().split(Regex("\\s+")).forEach { hostPort ->
            val ip = hostPort.substringBefore(':').trim()
            if (ip.isNotBlank() && wgExcludeIps.add(ip)) {
                added = true
            }
        }
        return added
    }

    /**
     * Пересобрать IP/CIDR исключений сайтов из prefs.
     * Резолв доменов — только в фоне: вызовы startTunnel идут из Dispatchers.Main и под
     * wgApplyMutex, сетевой запрос там блокирует поднятие туннеля.
     */
    private fun refreshSiteBypassExcludes(context: Context?, force: Boolean = false) {
        val ctx = context ?: lastContext ?: return
        val now = System.currentTimeMillis()
        if (!force && now - lastSiteBypassRefreshMs < 30_000L) return
        lastSiteBypassRefreshMs = now
        val raw = com.silent.vpn.data.SiteExclusionsStore.load(SilentPrefs.open(ctx)).activeRules
        if (raw.isBlank()) {
            val changed = synchronized(siteBypassCidrs) {
                val had = siteBypassCidrs.isNotEmpty()
                siteBypassCidrs.clear()
                had
            }
            if (changed) DebugLog.i(TAG, "Site bypass: правил нет")
            return
        }
        if (siteBypassResolving) return
        siteBypassResolving = true
        scope.launch {
            try {
                val dnsNet = siteDnsNetwork(ctx)
                val result = SiteBypassRoutes.resolveExcludeTargets(raw, dnsNet)
                val changed = synchronized(siteBypassCidrs) {
                    if (siteBypassCidrs.toList() == result.excludeCidrs) {
                        false
                    } else {
                        siteBypassCidrs.clear()
                        siteBypassCidrs.addAll(result.excludeCidrs)
                        true
                    }
                }
                if (changed) {
                    DebugLog.i(
                        TAG,
                        "Site bypass: ${result.excludeCount} hole(s), unresolved=${result.unresolved.size}",
                    )
                    // DNS мог завершиться после первого WG apply — добить дыры в AllowedIPs.
                    reapplyMainTunnelForSiteBypass()
                }
            } finally {
                siteBypassResolving = false
            }
        }
    }

    /** Резолв с ожиданием результата — только из корутины (сохранение правил в UI). */
    private suspend fun resolveSiteBypassExcludes(context: Context) = withContext(Dispatchers.IO) {
        lastSiteBypassRefreshMs = System.currentTimeMillis()
        val raw = com.silent.vpn.data.SiteExclusionsStore.load(SilentPrefs.open(context)).activeRules
        val next = if (raw.isBlank()) {
            emptyList()
        } else {
            val dnsNet = siteDnsNetwork(context)
            SiteBypassRoutes.resolveExcludeTargets(raw, dnsNet).excludeCidrs
        }
        synchronized(siteBypassCidrs) {
            siteBypassCidrs.clear()
            siteBypassCidrs.addAll(next)
        }
        DebugLog.i(TAG, "Site bypass: ${next.size} hole(s)")
    }

    /** Снимок разрешённых адресов сайтов; DNS выполняется до применения WG. */
    internal fun resolvedSiteTargets(): List<String> =
        synchronized(siteBypassCidrs) { siteBypassCidrs.toList() }

    private fun siteDnsNetwork(context: Context) =
        (if (!isBootstrapMode && tunnelReady.value) VpnNetworkHelper.getSilentVpnNetwork(context) else null)
            ?: VpnNetworkHelper.findUnderlyingNetwork(context)

    /**
     * TURN/VK excludes + пользовательские сайты (кэш, без сетевых вызовов).
     * Сайты — только на main VPN (как на PC: bootstrap без user site-bypass).
     * mobileApiRoute после patch гарантирует 10.66.66.0/24 в AllowedIPs.
     */
    private fun effectiveExcludeIps(context: Context? = lastContext): List<String> {
        refreshSiteBypassExcludes(context)
        // Site destinations belong to the browser flow policy, never to the
        // common application's routes (in either blacklist or whitelist mode).
        return com.silent.vpn.policy.PaymentTunnelPolicy.withPaymentBankExclusions(
            wgExcludeIps.toList(), lastParams?.paymentBankIps.orEmpty(),
        )
    }

    /** Мягкий reapply AllowedIPs после фонового DNS site-bypass (без полного stop). */
    private fun reapplyMainTunnelForSiteBypass() {
        if (!tunnelReady.value || isBootstrapMode || apiOverlayActive) return
        if (WireGuardHelper.isWgTransitionActive()) return
        val sinceWgApply = System.currentTimeMillis() - lastWgApplyAtMs
        if (lastWgApplyAtMs > 0L && sinceWgApply < SITE_BYPASS_REAPPLY_GRACE_MS) {
            DebugLog.i(TAG, "site bypass reapply deferred: settle ${sinceWgApply}ms")
            return
        }
        val config = lastWgConfig ?: return
        val ctx = lastContext ?: return
        scope.launch {
            wgApplyMutex.withLock {
                if (!tunnelReady.value || isBootstrapMode || apiOverlayActive) return@withLock
                try {
                    withContext(Dispatchers.Main) {
                        wgHelper?.startTunnel(
                            config,
                            effectiveExcludeIps(ctx),
                            isBootstrap = false,
                            mobileApiRoute = mobileApiRouteEnabled(),
                        )
                    }
                    updateLog("site_bypass", "Сайты: маршруты обхода обновлены", 2)
                } catch (e: Exception) {
                    DebugLog.w(TAG, "site bypass reapply: ${e.message}")
                }
            }
        }
    }

    private fun appendStderrLine(line: String) {
        if (line.isBlank()) return
        synchronized(libclientStderrRing) {
            libclientStderrRing.addLast(line)
            while (libclientStderrRing.size > 128) libclientStderrRing.removeFirst()
        }
    }

    private fun dumpStderrRingOnCrash() {
        val tail = synchronized(libclientStderrRing) { libclientStderrRing.takeLast(48) }
        if (tail.isEmpty()) return
        mirrorErrorToAppLog("stderr (последние ${tail.size} строк):\n${tail.joinToString("\n")}")
    }

    private fun appendLibclientCrashLog(context: Context?) {
        val dir = context?.filesDir ?: return
        val crash = File(dir, "libclient-crash.log")
        if (!crash.exists() || crash.length() == 0L) return
        val tail = runCatching { crash.readText().lines().takeLast(24).joinToString("\n") }.getOrNull()
            ?: return
        if (tail.isNotBlank()) {
            mirrorErrorToAppLog("libclient-crash.log:\n$tail")
        }
    }

    private fun trimLogEntries(entries: List<LogEntry>): List<LogEntry> {
        val max = 200
        if (entries.size <= max) return entries
        val errors = entries.filter { it.isError }
        val normal = entries.filter { !it.isError }
        val errorBudget = errors.size.coerceAtMost(30)
        val normalBudget = (max - errorBudget).coerceAtLeast(40)
        val keptErrors = if (errors.size <= errorBudget) errors else errors.takeLast(errorBudget)
        val keptNormal = normal.takeLast(normalBudget)
        return (keptErrors + keptNormal).sortedWith(
            compareBy({ it.priority }, { if (it.isError) 1 else 0 }, { it.key }),
        )
    }

    private fun updateLog(key: String, message: String, priority: Int, isError: Boolean = false) {
        if (!isLoggingEnabled) return
        if (isError && logs.value.none { it.key == key }) {
            unreadErrorCount.value++
        }
        logs.update { currentList ->
            val current = currentList.toMutableList()
            val index = current.indexOfFirst { it.key == key }
            if (index != -1) {
                val entry = current[index]
                current[index] = entry.copy(
                    count = entry.count + 1,
                    message = message,
                    priority = priority,
                    isError = isError,
                )
            } else {
                current.add(LogEntry(key, message, 1, priority, isError))
            }
            val sorted = current.sortedWith(
                compareBy({ it.priority }, { if (it.isError) 1 else 0 }, { it.key }),
            )
            trimLogEntries(sorted)
        }
    }

    fun start(
        context: Context,
        params: Params,
        isSwitching: Boolean = false,
        expectedSession: Params? = null,
        bindCurrentPhysicalNetwork: Boolean = false,
    ) {
        scope.launch {
            startStopMutex.withLock {
                try {
                    if (expectedSession != null && (lastParams !== expectedSession || overlayRestoreSuppressed)) return@withLock
                    if (running.value && !isSwitching) return@withLock

                    val appContext = context.applicationContext
                    if (!isSwitching) {
                        overlayRestoreSuppressed = false
                        clearLogs()
                        libclientStderrRing.clear()
                        tunnelReady.value = false
                        liveGetconfApplied.value = false
                        stats.value = "Ожидание данных…"
                        activeWorkers.value = 0
                        lastError.value = null
                        floodCount = 0
                        floodEscalatePending = false
                        mismatchCount = 0
                        refusedCount = 0
                        currentHashErrorCount = 0
                        wrapAuthTimeoutCount = 0
                        processStartedAtMs = 0L
                        lastActiveAtMs = 0L
                        vkStartupNetworkRetryUsed = false
                        libclientCrashRestarts = 0
                        lastParams = params
                        lastContext = appContext
                        isBootstrapMode = params.isBootstrap
                        requireGetconfAccess = params.requireGetconfAccess
                        // GETCONF — основной путь; apiWgConfig — ранний подъём (1.0.160) + fallback.
                        deferredApiWgConfig = params.apiWgConfig?.trim()?.takeIf { it.contains("[Interface]") }
                        sessionVkHashes = emptyList()
                        groupHashPrefix.clear()
                        wgExcludeIps.clear()
                        siteBypassCidrs.clear()
                        lastSiteBypassRefreshMs = 0L
                        refreshSiteBypassExcludes(appContext, force = true)
                        wgConfigPending = false
                        appliedWgConfigSource = WgConfigSource.NONE
                        lastGetconfErrorMs = 0L
                        CaptchaWebViewManager.onTunnelStart(context)
                    } else {
                        killProcess()
                        activeWorkers.value = 0
                        stats.value = "Ожидание данных…"
                        liveGetconfApplied.value = false
                    }

                    wgHelper = WireGuardHelper(appContext).also {
                        it.profileMtu = WireGuardConfigBuilder.profileMtuFromApiConfig(params.apiWgConfig)
                    }

                    val workers = if (params.isBootstrap) {
                        params.workers.coerceIn(HashChannelHelper.WORKERS_PER_GROUP, 9)
                    } else if (params.vkAuthMode.equals("legacy", ignoreCase = true)) {
                        HashChannelHelper.LEGACY_CAPTCHA_WORKERS
                    } else {
                        HashChannelHelper.workersForLibclient(
                            params.workers,
                            params.activeHashCount.coerceIn(1, HashChannelHelper.MAX_HASHES),
                        )
                    }
                    val teamsMode = params.vkAuthMode.equals("teams", ignoreCase = true)
                    val accountMode = params.vkAuthMode.equals("vk-account", ignoreCase = true)
                    val hashList = HashChannelHelper.hashesForLibclient(params.vkHashes, workers)
                    if (hashList.isEmpty() && !teamsMode) {
                        updateLog("hash_error", "Ошибка: хеш не указан", 99, true)
                        lastError.value = "Нет VK-хешей"
                        running.value = false
                        return@withLock
                    }
                    // В режиме teams ссылка на звонок не нужна: libclient сам подставит слот.
                    val launchHashes = hashList.ifEmpty { listOf(com.silent.vpn.data.SilentRepository.VK_TEAMS_SLOT_BOOTSTRAP) }
                    if (params.wdttPassword.isBlank()) {
                        updateLog("password_error", "Ошибка: пароль WDTT не указан", 99, true)
                        lastError.value = "Пароль WDTT не задан"
                        running.value = false
                        return@withLock
                    }

                    sessionVkHashes = launchHashes
                    updateLog(
                        "config_info",
                        "[${if (isBootstrapMode) "Bootstrap" else "Основной"}] " +
                            when {
                                teamsMode -> "VK Teams: слотов=${launchHashes.size}"
                                accountMode -> "Аккаунт VK: звонок=${launchHashes.firstOrNull()?.take(8)}…"
                                else -> "Хешей=${launchHashes.size}"
                            } +
                            ", Потоков=$workers",
                        1,
                    )
                    updateLog(
                        "device_id",
                        "libclient device-id: ${params.deviceId.take(4)}… (${params.deviceId.length} симв.)",
                        1,
                    )

                    val primaryPath = LibClientBinary.resolvePrimary(appContext)
                    if (!File(primaryPath).exists()) {
                        val abi = DevicePlatform.primaryAbi()
                        updateLog("binary_error", "Ошибка: libclient.so не найден (ABI $abi)", 99, true)
                        lastError.value = "WDTT-клиент не найден для $abi"
                        running.value = false
                        return@withLock
                    }
                    updateLog(
                        "device_info",
                        "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL} hw=${android.os.Build.HARDWARE} " +
                            "ABI=${DevicePlatform.primaryAbi()} ABIs=${android.os.Build.SUPPORTED_ABIS.joinToString()}",
                        1,
                    )

                    deleteOldConf(appContext)

                    val physicalNetwork = if (bindCurrentPhysicalNetwork) VpnNetworkHelper.findUnderlyingNetwork(appContext) else null
                    vkStartupDialFailedProcess = null
                    val cmd = buildList {
                        add(primaryPath)
                        addAll(
                            listOf(
                                "-peer", "${params.serverIp}:${params.serverPort}",
                                "-vk", launchHashes.joinToString(","),
                                "-n", workers.toString(),
                                "-listen", "127.0.0.1:${params.listenPort}",
                                "-device-id", params.deviceId,
                                "-password", params.wdttPassword,
                                "-captcha-mode", sanitizeCaptchaMode(params.captchaMode),
                                "-vk-auth-mode", sanitizeVkAuthMode(params.vkAuthMode),
                            ),
                        )
                        if (params.adaptiveRelays && !params.isBootstrap) add("-adaptive-relays")
                        if (params.vkAuthMode.equals("teams", ignoreCase = true)) {
                            // Креды живут ~8 ч: переподключение берёт их из файла, без нового гостя.
                            add("-teams-cache")
                            add(appContext.filesDir.absolutePath)
                        }
                        if (accountMode) {
                            // Запасной путь: токен аккаунта VK. Один его звонок даёт до 15 наборов TURN.
                            val token = runCatching {
                                EntryPointAccessors.fromApplication(appContext, AppEntryPoint::class.java)
                                    .silentRepository().getVkAccessToken()
                            }.getOrNull().orEmpty()
                            if (token.isBlank()) {
                                updateLog("account_token_error", "Нет токена аккаунта VK — войдите через CALL IN", 99, true)
                                lastError.value = "Нет токена аккаунта VK"
                                running.value = false
                                return@withLock
                            }
                            add("-vk-access-token")
                            add(token)
                        }
                        systemDnsForLibclient(appContext, physicalNetwork).let { dns ->
                            add("-sys-dns")
                            add(dns)
                        }
                        add("-fingerprint")
                        add("chrome")
                        add("-client-ids")
                        add("6287487,8202606")
                    }

                    val libDir = appContext.applicationInfo.nativeLibraryDir
                    process = LibClientBinary.startLibclientProcess(
                        appContext, cmd, libDir, appContext.filesDir, physicalNetwork?.networkHandle,
                    )
                    processStartedAtMs = System.currentTimeMillis()
                    russianPolicyJob?.cancel()
                    val policyProcess = process
                    if (!isBootstrapMode) russianPolicyJob = scope.launch {
                        var nextRefreshAt = 0L
                        while (isActive && process === policyProcess && policyProcess?.isAliveCompat() == true) {
                            val changeVersion = com.silent.vpn.data.RussianServices.changes.value
                            var waitMs = 1_000L
                            if (!com.silent.vpn.data.RussianServices.enabled(appContext)) {
                                nextRefreshAt = 0L
                                waitMs = 300_000L
                            } else if (tunnelReady.value && !apiOverlayActive && !WireGuardHelper.isWgTransitionActive() &&
                                BrowserScopedTunnel.isRunning() && android.os.SystemClock.elapsedRealtime() >= nextRefreshAt) {
                                // Fetch only after the native encrypted API relay is ready. Never
                                // replace WG or enter a payment/bootstrap overlay for this read.
                                com.silent.vpn.data.RussianServices.refresh(appContext)
                                if (!isActive || process !== policyProcess || policyProcess?.isAliveCompat() != true) break
                                val applied = com.silent.vpn.data.RussianServices.hasReceivedPolicy() &&
                                    com.silent.vpn.data.RussianServices.enabled(appContext) &&
                                    BrowserScopedTunnel.applyRussianPolicy(appContext)
                                if (!applied && changeVersion == com.silent.vpn.data.RussianServices.changes.value)
                                    com.silent.vpn.data.RussianServices.applicationFailed()
                                nextRefreshAt = android.os.SystemClock.elapsedRealtime() + if (applied) 300_000L else 10_000L
                                waitMs = if (applied) 300_000L else 10_000L
                            }
                            kotlinx.coroutines.withTimeoutOrNull(waitMs) {
                                com.silent.vpn.data.RussianServices.changes.first { it != changeVersion }
                            }?.let { nextRefreshAt = 0L }
                        }
                    }
                    wrapAuthTimeoutCount = 0
                    lastActiveAtMs = 0L
                    running.value = true
                    updateLog("libclient_start", "libclient запущен (n=$workers)", 1)
                    startLogReader()
                    startConfFilePoller(appContext)
                    startWatchdog(appContext, params)
                    scheduleBootstrapApiFallback(params)
                    scheduleMainApiWgFallback(params)
                    if (
                        params.fastWgCache &&
                        !params.requireGetconfAccess &&
                        deferredApiWgConfig != null
                    ) {
                        scheduleWireGuardApply(deferredApiWgConfig, WgConfigSource.API_CACHE)
                    }
                    scheduleWgConfigRetry()
                } catch (e: Exception) {
                    val msg = "Критическая ошибка: ${e.message}"
                    updateLog("critical_start_error", msg, 99, true)
                    mirrorErrorToAppLog(msg)
                    lastError.value = e.message ?: "Ошибка запуска WDTT"
                    running.value = false
                }
            }
        }
    }

    private fun sanitizeCaptchaMode(mode: String): String = when (mode.lowercase()) {
        "auto", "rjs", "rjs-only", "wv", "manual" -> mode.lowercase()
        else -> "auto"
    }

    private fun sanitizeVkAuthMode(mode: String): String = when (mode.lowercase()) {
        "legacy" -> "legacy"
        "teams" -> "teams"
        "vk-account" -> "vk-account"
        else -> "vkcalls"
    }

    private fun systemDnsForLibclient(context: Context, network: android.net.Network?): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager
            ?: return DEFAULT_LIBCLIENT_DNS
        val linkDns = cm.getLinkProperties(network ?: cm.activeNetwork)?.dnsServers
            ?.mapNotNull { addr ->
                addr.hostAddress?.takeIf { it.isNotBlank() }?.let { host ->
                    if (host.contains(':')) host else "$host:53"
                }
            }
            ?.distinct()
            ?.joinToString(",")
            ?.takeIf { it.isNotBlank() }
        return linkDns ?: DEFAULT_LIBCLIENT_DNS
    }

    private const val DEFAULT_LIBCLIENT_DNS = "1.1.1.1:53,77.88.8.8:53"

    private fun deleteOldConf(context: Context) {
        listOf("wg-turn.conf", "wg.conf").forEach { name ->
            runCatching { File(context.filesDir, name).delete() }
        }
    }

    private fun wgSourceRank(source: WgConfigSource): Int = when (source) {
        WgConfigSource.NONE -> 0
        WgConfigSource.API_CACHE -> 1
        WgConfigSource.GETCONF -> 2
    }

    private fun needsConfFilePoll(): Boolean =
        !tunnelReady.value || appliedWgConfigSource == WgConfigSource.API_CACHE

    private fun parseTrafficMb(statsStr: String): Double =
        Regex("""Трафик:\s*([\d.]+)""").find(statsStr)?.groupValues?.getOrNull(1)?.toDoubleOrNull() ?: 0.0

    /** Сетевой шум при ramp-up — libclient сам ретраит, VPN не ломается. */
    private fun isTransientNetworkGlitch(message: String): Boolean {
        val lower = message.lowercase()
        return lower.contains("connection abort") ||
            lower.contains("connection reset") ||
            lower.contains("broken pipe") ||
            lower.contains("ошибка reader: eof") ||
            lower.contains("ошибка writer:") ||
            lower.contains(": eof") ||
            lower.contains("i/o timeout") ||
            lower.contains("network is unreachable") ||
            lower.contains("no route to host") ||
            lower.contains("context deadline exceeded")
    }

    private fun isVkAuthFatal(message: String): Boolean =
        message.contains("error_code", true) ||
            message.contains("call not found", true) ||
            message.contains("FATAL", true) ||
            message.contains("хеш мёртв", true) ||
            message.contains("CAPTCHA", true) ||
            message.contains("Rate limit", true)

    /** Скрываем ретраи VK/DTLS, когда туннель уже живёт (воркеры или WG UP). */
    private fun shouldSuppressTransientLibclientNoise(message: String): Boolean {
        if (activeWorkers.value <= 0 && !tunnelReady.value) return false
        if (isVkAuthFatal(message)) return false
        return isTransientNetworkGlitch(message) ||
            message.contains("WRAP_AUTH_TIMEOUT", true) ||
            (message.contains("[VK Auth] Failed", true) && isTransientNetworkGlitch(message))
    }

    private fun isCaptchaSuccessMessage(message: String): Boolean {
        val lower = message.lowercase()
        return lower.contains("решил капчу") ||
            lower.contains("решила капчу") ||
            lower.contains("smart captcha решена") ||
            lower.contains("wbv auto решил") ||
            message.contains("Решена ✓")
    }

    /** Промежуточные шаги AUTO/v2/WBV — цепочка сама переключается на следующий метод. */
    private fun isCaptchaChainIntermediateNoise(message: String): Boolean {
        if (!message.contains("[КАПЧА]", true) &&
            !message.contains("[КАПЧА AUTO]", true) &&
            !message.contains("CAPTCHA_RESULT|error", true)
        ) {
            return false
        }
        if (isCaptchaSuccessMessage(message)) return false
        val lower = message.lowercase()
        return lower.contains("rate limit reached") ||
            lower.contains("error_limit") ||
            lower.contains("не решил за 2 попытки") ||
            lower.contains("wbv auto timeout") ||
            lower.contains("wbv auto попытка") ||
            lower.contains("финальная go v2 попытка после wbv") ||
            lower.contains("старт цепочки") ||
            lower.contains("fallback на wbv") ||
            (lower.contains("v2 попытка") && lower.contains("ошибка")) ||
            lower.contains("v2 check status=") ||
            lower.contains("captcha timeout") ||
            lower.contains("captcha_result|error") ||
            lower.contains("финальная go v2 ошибка")
    }

    private fun isCaptchaRampUpActive(): Boolean =
        activeWorkers.value > 0 || tunnelReady.value || isWorkerRampUpActive()

    private fun shouldSuppressCaptchaLog(message: String): Boolean {
        if (!isCaptchaChainIntermediateNoise(message)) return false
        val lower = message.lowercase()
        if (lower.contains("captcha timeout") || lower.contains("captcha_result|error")) {
            return isCaptchaRampUpActive()
        }
        return true
    }

    /** Опрос wg-turn.conf — libclient часто пишет только в файл, без box в stdout. */
    private fun startConfFilePoller(context: Context) {
        confPollJob?.cancel()
        confPollJob = scope.launch {
            while (isActive && running.value && needsConfFilePoll()) {
                readLiveGetconfFile(context)?.let { conf ->
                    wgConfigPending = true
                    updateLog("wg_file", "WireGuard конфиг из GETCONF-файла", 2)
                    scheduleWireGuardApply(conf, WgConfigSource.GETCONF)
                    if (appliedWgConfigSource == WgConfigSource.GETCONF && liveGetconfApplied.value) {
                        return@launch
                    }
                }
                delay(150)
            }
        }
    }

    /** Bootstrap: API-конфиг (bootstrap-config), если GETCONF ещё не вернул файл. */
    private fun scheduleBootstrapApiFallback(params: Params) {
        bootstrapFallbackJob?.cancel()
        val fallback = deferredApiWgConfig ?: return
        if (!params.isBootstrap) return
        bootstrapFallbackJob = scope.launch {
            delay(2_000)
            if (!running.value || tunnelReady.value) return@launch
            updateLog("wg_api_fallback", "WireGuard из bootstrap-config API", 2)
            scheduleWireGuardApply(fallback, WgConfigSource.API_CACHE)
        }
    }

    /** Main VPN: WG из кеша только после таймаута GETCONF (15 с в libclient) и появления воркеров. */
    private fun scheduleMainApiWgFallback(params: Params) {
        mainWgFallbackJob?.cancel()
        val fallback = deferredApiWgConfig ?: return
        if (params.isBootstrap || params.requireGetconfAccess) return
        mainWgFallbackJob = scope.launch {
            if (params.fastWgCache) {
                if (!running.value) return@launch
                if (readLiveGetconfFile(lastContext) != null) return@launch
                if (appliedWgConfigSource == WgConfigSource.GETCONF) return@launch
                if (tunnelReady.value && appliedWgConfigSource != WgConfigSource.NONE) return@launch
                updateLog("wg_cache_early", "WireGuard из кеша (как 1.0.160)", 2)
                scheduleWireGuardApply(fallback, WgConfigSource.API_CACHE)
                return@launch
            }
            val recentGetconfErr =
                lastGetconfErrorMs > 0L &&
                    System.currentTimeMillis() - lastGetconfErrorMs < 30_000L
            val delayMs = when {
                recentGetconfErr -> MAIN_WG_CACHE_FALLBACK_AFTER_ERR_MS
                else -> MAIN_WG_CACHE_FALLBACK_MS
            }
            delay(delayMs)
            if (!running.value) return@launch
            if (readLiveGetconfFile(lastContext) != null) return@launch
            if (appliedWgConfigSource == WgConfigSource.GETCONF) return@launch
            if (activeWorkers.value < 1) {
                delay(5_000L)
                if (activeWorkers.value < 1) return@launch
            }
            if (tunnelReady.value && appliedWgConfigSource != WgConfigSource.NONE) return@launch
            updateLog("wg_cache_fallback", "WireGuard из кеша (GETCONF timeout)", 2)
            scheduleWireGuardApply(fallback, WgConfigSource.API_CACHE)
        }
    }

    private fun shouldAcceptWgApply(source: WgConfigSource, configOverride: String?): Boolean {
        if (requireGetconfAccess && source != WgConfigSource.GETCONF) return false
        if (!tunnelReady.value) return true
        if (wgSourceRank(source) > wgSourceRank(appliedWgConfigSource)) return true
        val normalized = configOverride?.trim()
            ?: if (source == WgConfigSource.GETCONF) {
                readLiveGetconfFile(lastContext)?.trim()
            } else {
                readConfFile(lastContext)?.trim()
            }
        return source == WgConfigSource.GETCONF &&
            !normalized.isNullOrBlank() &&
            normalized != lastWgConfig
    }

    /** Как reference: WG когда libclient выдал GETCONF (файл/stdout). */
    private fun tryApplyWireGuardUp() {
        if (tunnelReady.value && appliedWgConfigSource == WgConfigSource.GETCONF && liveGetconfApplied.value) return
        readLiveGetconfFile(lastContext)?.let {
            scheduleWireGuardApply(it, WgConfigSource.GETCONF)
            return
        }
        if (isBootstrapMode && !requireGetconfAccess) {
            scheduleWireGuardApply(source = WgConfigSource.API_CACHE)
        }
    }

    private fun scheduleWireGuardApply(
        configOverride: String? = null,
        source: WgConfigSource = WgConfigSource.GETCONF,
    ) {
        if (!shouldAcceptWgApply(source, configOverride)) return
        configOverride?.trim()?.takeIf { it.contains("[Interface]") }?.let {
            pendingWgConfigOverride = it
            pendingWgConfigSource = source
        }
        val now = System.currentTimeMillis()
        if (now - lastWgApplyAttemptMs < 400L && wgApplyScheduled) return
        lastWgApplyAttemptMs = now
        if (wgApplyScheduled) return
        wgApplyScheduled = true
        scope.launch {
            delay(350L)
            wgApplyScheduled = false
            if (!running.value) return@launch
            val conf = pendingWgConfigOverride
                ?: if (source == WgConfigSource.GETCONF) {
                    readLiveGetconfFile(lastContext)
                } else {
                    readConfFile(lastContext)
                }
                ?: if (isBootstrapMode && source == WgConfigSource.API_CACHE) {
                    deferredApiWgConfig?.trim()?.takeIf { it.contains("[Interface]") }
                } else {
                    null
                }
            val applySource = if (pendingWgConfigOverride != null) pendingWgConfigSource else source
            pendingWgConfigOverride = null
            if (conf.isNullOrBlank()) {
                if (!wgConfigPending) {
                    updateLog("wg_wait", "Ожидание WireGuard-конфига от сервера (GETCONF)…", 50)
                }
                return@launch
            }
            if (!shouldAcceptWgApply(applySource, conf)) return@launch
            val force = tunnelReady.value && wgSourceRank(applySource) > wgSourceRank(appliedWgConfigSource)
            applyWireGuard(conf, applySource, forceReapply = force)
        }
    }

    /**
     * Первый старт после смены сервера идёт из API cache.
     * Когда чуть позже приходит GETCONF с тем же WG-содержимым, повторный startTunnel
     * даёт видимое "иконка VPN пропала/появилась". В этом случае просто подтверждаем
     * источник GETCONF без второго re-apply.
     */
    private fun isEquivalentMainWgConfig(oldConf: String?, newConf: String): Boolean {
        val old = oldConf?.trim().orEmpty()
        if (old.isBlank()) return false
        fun pick(conf: String, key: String): String? =
            conf.lineSequence()
                .map { it.substringBefore("#").trim() }
                .firstOrNull { it.startsWith("$key =", ignoreCase = true) }
                ?.substringAfter("=")
                ?.trim()
                ?.lowercase()
        fun digest(conf: String): String {
            val parts = listOf(
                pick(conf, "Address"),
                pick(conf, "PrivateKey"),
                pick(conf, "DNS"),
                pick(conf, "PublicKey"),
                pick(conf, "Endpoint"),
                pick(conf, "AllowedIPs"),
            )
            return parts.joinToString("|") { it.orEmpty() }
        }
        val oldDigest = digest(old)
        val newDigest = digest(newConf)
        return oldDigest.isNotBlank() && oldDigest == newDigest
    }

    /** Пока WG не поднят или висит устаревший кеш — опрашиваем GETCONF после появления воркеров. */
    private fun scheduleWgConfigRetry() {
        wgConfigRetryJob?.cancel()
        wgConfigRetryJob = scope.launch {
            repeat(90) {
                if (!running.value) return@launch
                if (tunnelReady.value && appliedWgConfigSource == WgConfigSource.GETCONF && liveGetconfApplied.value) {
                    return@launch
                }
                if (activeWorkers.value >= 1) {
                    readLiveGetconfFile(lastContext)?.let {
                        scheduleWireGuardApply(it, WgConfigSource.GETCONF)
                    }
                }
                if (tunnelReady.value && appliedWgConfigSource == WgConfigSource.GETCONF && liveGetconfApplied.value) {
                    return@launch
                }
                delay(500)
            }
        }
    }

    private fun startLogReader() {
        readerJob?.cancel()
        val owner = process ?: return
        readerJob = scope.launch {
            val reader = owner.inputStream.bufferedReader()
            var collectingConfig = false
            val configBuilder = StringBuilder()
            try {
                var lastResetTime = System.currentTimeMillis()
                reader.forEachLine { line ->
                    if (!isActive || process !== owner) return@forEachLine
                    val now = System.currentTimeMillis()
                    if (now - lastResetTime > 60_000) {
                        refusedCount = 0
                        floodCount = 0
                        mismatchCount = 0
                        currentHashErrorCount = 0
                        lastResetTime = now
                    }

                    val lineTrim = line
                        .replace(Regex("^\\d{4}/\\d{2}/\\d{2}\\s\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?\\s"), "")
                        .trim()
                    appendStderrLine(lineTrim)
                    if (com.silent.vpn.policy.NetworkRecoveryPolicy.isVkStartupDialFailure(lineTrim)) {
                        vkStartupDialFailedProcess = owner
                    }

                    noteFloodEscalateFromLog(lineTrim)

                    if (
                        lineTrim.contains("panic:", true) ||
                        lineTrim.contains("fatal error:", true) ||
                        lineTrim.startsWith("goroutine ") ||
                        lineTrim.contains("[FATAL]") ||
                        (lineTrim.contains(".go:") && lineTrim.contains("wdtt-go"))
                    ) {
                        mirrorErrorToAppLog(lineTrim.take(320))
                    }

                    if (isBootstrapMode && lineTrim.contains("Креды OK", true) && lineTrim.contains("TURN:")) {
                        if (ingestTurnHostsFromLine(lineTrim)) {
                            updateLog(
                                "bootstrap_turn_early",
                                "Bootstrap: TURN IP до WireGuard (${wgExcludeIps.size})",
                                1,
                            )
                            reloadBootstrapAllowedIps()
                        }
                    }

                    if (lineTrim.startsWith("CAPTCHA_SOLVE|")) {
                        val payload = lineTrim.substringAfter("CAPTCHA_SOLVE|")
                        scheduleCaptchaSolve(payload.split("|", limit = 3))
                        return@forEachLine
                    }

                    if (lineTrim.contains("FATAL_AUTH")) {
                        val isWrapTimeout = lineTrim.contains("DTLS timeout", true) ||
                            lineTrim.contains("WRAP_AUTH_TIMEOUT", true)
                        if (isWrapTimeout) {
                            if (activeWorkers.value > 0) {
                                wrapAuthTimeoutCount = 0
                                updateLog(
                                    "wrap_timeout_recovered",
                                    "[WRAP] Handshake на одном потоке, активных=${activeWorkers.value}",
                                    50,
                                    true,
                                )
                            } else {
                                wrapAuthTimeoutCount++
                                updateLog(
                                    "wrap_timeout_wait",
                                    "[WRAP] Handshake не подтвердился ($wrapAuthTimeoutCount)",
                                    50,
                                    true,
                                )
                            }
                            return@forEachLine
                        }
                        val reason = when {
                            lineTrim.contains("неверный пароль", true) -> "Неверный пароль WDTT"
                            lineTrim.contains("истёк", true) ||
                                lineTrim.contains("no_subscription", true) ||
                                lineTrim.contains("доступ запрещён", true) ->
                                "Подписка недействительна"
                            lineTrim.contains("другому устройству", true) -> "Пароль привязан к другому устройству"
                            else -> "Ошибка авторизации WDTT"
                        }
                        lastError.value = reason
                        handleCriticalError("🔒 $reason")
                        return@forEachLine
                    }

                    if (lineTrim.contains("[СТАТИСТИКА]")) {
                        val msg = lineTrim.substringAfter("[СТАТИСТИКА]").trim()
                        stats.value = msg
                        val prevActive = activeWorkers.value
                        Regex("Активных:\\s*(\\d+)").find(msg)?.groupValues?.getOrNull(1)?.toIntOrNull()?.let {
                            activeWorkers.value = it
                            if (it > 0) {
                                lastActiveAtMs = now
                                wrapAuthTimeoutCount = 0
                                if (prevActive < 1) tryApplyWireGuardUp()
                            }
                        }
                        updateLog("stats", "[СТАТИСТИКА] $msg", 3)
                        return@forEachLine
                    }

                    Regex("""TURN UDP \(([\d.]+):\d+\)""").find(lineTrim)?.groupValues?.getOrNull(1)?.let { turnIp ->
                        if (isBootstrapMode && wgExcludeIps.add(turnIp)) {
                            reloadBootstrapAllowedIps()
                        }
                    }

                    if (lineTrim.contains("Конфиг получен") ||
                        lineTrim.contains("Ошибка конфига") ||
                        lineTrim.contains("Сервер ещё не выдал") ||
                        lineTrim.contains("[КОНФИГ]")
                    ) {
                        val isErr = lineTrim.contains("Ошибка", true)
                        val isNoconf = lineTrim.contains("Сервер ещё не выдал")
                        val msg = if (isNoconf) {
                            "$lineTrim (GETCONF через TURN — HTTPS не нужен; если повторяется: пул IP на VPS или нужен boot: device-id)"
                        } else {
                            lineTrim
                        }
                        updateLog("getconf_${lineTrim.take(20).hashCode()}", msg, 2, isErr || isNoconf)
                        if (isErr && lineTrim.contains("Ошибка конфига", true)) {
                            lastGetconfErrorMs = now
                            mainWgFallbackJob?.cancel()
                            lastParams?.let { scheduleMainApiWgFallback(it) }
                        }
                        if (lineTrim.contains("Конфиг получен") || lineTrim.contains("Сохранён")) {
                            wgConfigPending = true
                        }
                        if (lineTrim.contains("Конфиг получен")) {
                            scope.launch {
                                delay(300)
                                readLiveGetconfFile(lastContext)?.let {
                                    scheduleWireGuardApply(it, WgConfigSource.GETCONF)
                                }
                            }
                        }
                    }

                    if (!isBootstrapMode) {
                        Regex("""\[ГРУППА #(\d+)\] Запрос кредов \(хеш: (\S+)""").find(lineTrim)?.let { m ->
                            groupHashPrefix[m.groupValues[1].toIntOrNull() ?: return@let] =
                                VkAuthLogPolicy.cleanHashPrefix(m.groupValues[2])
                        }
                        Regex("""\[ГРУППА #(\d+)\] Ошибка кредов: (.+)""").find(lineTrim)?.let { m ->
                            if (tunnelReady.value) {
                                resolveHashForGroup(m.groupValues[1].toIntOrNull() ?: return@let)?.let { hash ->
                                    HashFailureReporter.report(scope, hash, "creds_failed", m.groupValues[2])
                                }
                            }
                        }
                        if (lineTrim.contains("[VK Auth] Failed")) {
                            if (!shouldSuppressTransientLibclientNoise(lineTrim)) {
                                Regex("""\[STREAM (\d+)\]""").find(lineTrim)?.let { m ->
                                    val gid = (m.groupValues[1].toIntOrNull() ?: return@let) / 100
                                    if (gid > 0) {
                                        resolveHashForGroup(gid)?.let { hash ->
                                            HashFailureReporter.report(scope, hash, "vk_auth_failed", lineTrim)
                                        }
                                    }
                                }
                            } else {
                                return@forEachLine
                            }
                        }
                        if (
                            tunnelReady.value &&
                            (lineTrim.contains("хеш мёртв", true) ||
                                lineTrim.contains("call not found", true))
                        ) {
                            val hashHint = Regex("""(?:хеш|hash):\s*(\S+)""", RegexOption.IGNORE_CASE)
                                .find(lineTrim)?.groupValues?.getOrNull(1)
                                ?: sessionVkHashes.firstOrNull()
                            hashHint?.let { h ->
                                HashFailureReporter.report(scope, h, "hash_dead", lineTrim)
                            }
                        }
                    }

                    // Ретраи воркеров / DTLS — шум при ramp-up, не ошибка VPN (как PC libclientLogParser).
                    if (lineTrim.contains("[ВОРКЕР #") &&
                        !lineTrim.contains("[READY]") &&
                        !lineTrim.contains("зарегистрирован") &&
                        !lineTrim.contains("Конфиг получен") &&
                        !lineTrim.contains("Фатальная ошибка")
                    ) {
                        if (shouldSuppressTransientLibclientNoise(lineTrim) ||
                            lineTrim.contains("Ошибка Reader:", true) ||
                            lineTrim.contains("Ошибка Writer:", true) ||
                            lineTrim.contains("WRAP_AUTH_TIMEOUT", true) ||
                            (lineTrim.contains("DTLS timeout", true) && lineTrim.contains("WRAP", true))
                        ) {
                            if (lineTrim.contains("WRAP_AUTH_TIMEOUT", true) ||
                                (lineTrim.contains("DTLS timeout", true) && lineTrim.contains("WRAP", true))
                            ) {
                                if (activeWorkers.value > 0 || tunnelReady.value) {
                                    wrapAuthTimeoutCount = 0
                                } else {
                                    wrapAuthTimeoutCount++
                                    if (wrapAuthTimeoutCount <= 3) {
                                        updateLog(
                                            "wrap_timeout_wait",
                                            "[WRAP] Handshake не подтвердился ($wrapAuthTimeoutCount)",
                                            50,
                                        )
                                    }
                                }
                            }
                            return@forEachLine
                        }
                        if (activeWorkers.value > 0 || tunnelReady.value) {
                            return@forEachLine
                        }
                    }
                    if (lineTrim.contains("[СЕССИЯ #")) {
                        return@forEachLine
                    }
                    if (lineTrim.contains("[ГРУППА #")) {
                        if (isBootstrapMode && !tunnelReady.value) {
                            val notable = lineTrim.contains("Запрос кредов", true) ||
                                lineTrim.contains("Креды", true) ||
                                lineTrim.contains("Ошибка", true) ||
                                lineTrim.contains("капч", true)
                            if (notable) {
                                updateLog(
                                    "boot_grp_${lineTrim.take(24).hashCode()}",
                                    lineTrim.take(180),
                                    2,
                                    lineTrim.contains("Ошибка", true),
                                )
                            }
                        }
                        return@forEachLine
                    }

                    if (lineTrim.contains("[STDIN]") && lineTrim.contains("CAPTCHA_RESULT|error", true)) {
                        if (shouldSuppressCaptchaLog(lineTrim)) return@forEachLine
                    }
                    if (shouldSuppressCaptchaLog(lineTrim)) {
                        return@forEachLine
                    }

                    val isError = lineTrim.contains("Ошибка", true) ||
                        lineTrim.contains("error", true) ||
                        lineTrim.contains("FAIL", true) ||
                        lineTrim.contains("timeout", true) ||
                        lineTrim.contains("refused", true)

                    when {
                        lineTrim.contains("[FATAL]") -> {
                            updateLog("libclient_fatal", lineTrim, 99, true)
                            mirrorErrorToAppLog(lineTrim)
                            lastError.value = lineTrim
                        }
                        lineTrim.contains("[КЛИЕНТ] go") -> {
                            updateLog("libclient_runtime", lineTrim, 1)
                        }
                        lineTrim.contains("[КАПЧА] AUTO:") -> {
                            val text = lineTrim.substringAfter("[КАПЧА] AUTO:").trim()
                            updateLog(
                                "captcha_auto_${text.take(12).hashCode()}",
                                "[КАПЧА AUTO] $text",
                                5,
                                isError = false,
                            )
                        }
                        lineTrim.contains("[КАПЧА] RJS:") -> {
                            val text = lineTrim.substringAfter("[КАПЧА] RJS:").trim()
                            updateLog(
                                "captcha_rjs_${text.take(12).hashCode()}",
                                "[КАПЧА RJS] $text",
                                5,
                                isError = !isCaptchaSuccessMessage(text) && isError,
                            )
                        }
                        lineTrim.contains("[КАПЧА] WBV:") -> {
                            val text = lineTrim.substringAfter("[КАПЧА] WBV:").trim()
                            updateLog(
                                "captcha_wv_${text.take(12).hashCode()}",
                                "[КАПЧА WBV] $text",
                                5,
                                isError = !isCaptchaSuccessMessage(text) && isError,
                            )
                        }
                        lineTrim.contains("[КАПЧА] Go v3") -> {
                            val text = lineTrim.substringAfter("[КАПЧА] Go v3").trim()
                            val err = text.contains("ошибка", true) || isError
                            updateLog(
                                "captcha_v3_${text.take(12).hashCode()}",
                                "[КАПЧА Go v3] $text",
                                5,
                                isError = err,
                            )
                        }
                        lineTrim.contains("[КАПЧА] v2 check") -> {
                            val msg = Regex("""\[КАПЧА\] v2 check[^\n]*""").find(lineTrim)?.value ?: lineTrim
                            updateLog(
                                "captcha_v2check_${msg.hashCode()}",
                                msg,
                                5,
                                isError = msg.contains("BOT", true),
                            )
                        }
                        lineTrim.contains("[КАПЧА] v2 попытка") && lineTrim.contains("ошибка") -> {
                            val text = lineTrim.substringAfter("[КАПЧА] ").trim()
                            updateLog(
                                "captcha_v2err_${text.take(12).hashCode()}",
                                "[КАПЧА] $text",
                                5,
                                isError = true,
                            )
                        }
                        lineTrim.contains("[КАПЧА] v2 slider") -> {
                            val msg = Regex("""\[КАПЧА\] v2 slider[^\n]*""").find(lineTrim)?.value ?: lineTrim
                            updateLog(
                                "captcha_slider_${msg.hashCode()}",
                                msg,
                                5,
                                isError = msg.contains("exhausted", true) || msg.contains("status=bot", true),
                            )
                        }
                        lineTrim.contains("Старт") || lineTrim.contains("Ожидайте") ->
                            updateLog("creds_start", "[ВК] Получение учётных данных…", 2)
                        lineTrim.contains("Креды OK") || lineTrim.contains("Первые креды") ->
                            updateLog("creds_ok", "[ВК] Учётные данные проверены ✓", 2)
                        lineTrim.contains("Решаю VK Smart Captcha") ->
                            updateLog("captcha_start", "[КАПЧА] Решение капчи…", 5)
                        lineTrim.contains("Smart Captcha решена") ->
                            updateLog("captcha_done", "[КАПЧА] Капча решена ✓", 5)
                        lineTrim.contains("[WRAP]") ->
                            updateLog("wrap_status", "[WRAP] ${lineTrim.substringAfter("[WRAP]").trim()}", 1)
                        lineTrim.contains("[TURN]") -> {
                            val text = lineTrim.substringAfter("[TURN]").trim()
                            updateLog("turn_${text.take(24).hashCode()}", "[TURN] $text", 2, isError)
                        }
                        lineTrim.contains("Relay:") || lineTrim.contains("[DTLS] Рукопожатие") ->
                            updateLog("dtls_start", "[DTLS] Рукопожатие…", 1)
                        lineTrim.contains("DTLS ОК") || lineTrim.contains("Соединение установлено ✓") ->
                            updateLog("dtls_ok", "[DTLS] Соединение установлено ✓", 1)
                        lineTrim.contains("[READY]") || lineTrim.contains("Активна ✓") -> {
                            updateLog("ready_line", "[READY] Туннель готов ✓", 2)
                            if (!tunnelReady.value) tryApplyWireGuardUp()
                        }
                        isError -> {
                            val errorKey = when {
                                lineTrim.contains("connection refused") -> "err_conn_refused"
                                lineTrim.contains("timeout") -> "err_timeout"
                                else -> "general_error_${lineTrim.take(12).hashCode()}"
                            }
                            updateLog(errorKey, lineTrim, 99, true)
                        }
                    }

                    if (line.contains("╔") && line.contains("WireGuard")) {
                        collectingConfig = true
                        configBuilder.clear()
                        return@forEachLine
                    }
                    if (collectingConfig) {
                        if (line.contains("╚")) {
                            collectingConfig = false
                            val configStr = configBuilder.toString().trim()
                            if (configStr.isNotBlank()) scheduleWireGuardApply(configStr, WgConfigSource.GETCONF)
                        } else if (line.contains("║")) {
                            val content = line.replace("║", "").trim()
                            if (content.isNotEmpty()) configBuilder.appendLine(content)
                        }
                        return@forEachLine
                    }

                    if (lineTrim.contains("[КОНФИГ]") && lineTrim.contains("Сохранён")) {
                        wgConfigPending = true
                        scope.launch {
                            delay(400)
                            readLiveGetconfFile(lastContext)?.let {
                                scheduleWireGuardApply(it, WgConfigSource.GETCONF)
                            }
                        }
                        return@forEachLine
                    }
                }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                val msg = e.message.orEmpty()
                if (process?.isAliveCompat() == true && msg.contains("Stream closed", true)) {
                    return@launch
                }
                if (!msg.contains("interrupted", true)) {
                    updateLog("sys_error", "Системная ошибка: $msg", 99, true)
                }
            } finally {
                val proc = process
                val alive = proc?.isAliveCompat() == true
                if (!alive) {
                    val code = runCatching { proc?.exitValue() }.getOrNull()
                    if (code != null) {
                        val hint = when (code) {
                            1 -> " (часто старый libclient / NDK API29 на Android 9 — нужна сборка с API 24)"
                            159 -> " (SIGSYS: Go <1.26.3 на 32-bit Android 8–10)"
                            else -> ""
                        }
                        val msg = "libclient завершился (код $code)$hint"
                        updateLog("libclient_exit", msg, 99, true)
                        dumpStderrRingOnCrash()
                        appendLibclientCrashLog(lastContext)
                        if (code != 0) mirrorErrorToAppLog(msg)
                    }
                }
                if (!alive && !tunnelReady.value) {
                    running.value = false
                }
                if (!alive) process = null
            }
        }
    }

    private fun readConfFile(context: Context?, onlyAfterProcessStart: Boolean = false): String? {
        if (context == null) return null
        for (name in listOf("wg-turn.conf", "wg.conf")) {
            val f = File(context.filesDir, name)
            if (!f.exists() || f.length() <= 20) continue
            if (onlyAfterProcessStart && processStartedAtMs > 0L && f.lastModified() <= processStartedAtMs) {
                continue
            }
            val text = runCatching { f.readText().trim() }.getOrNull()
            if (!text.isNullOrBlank() && text.contains("[Interface]")) return text
        }
        return null
    }

    /** Живой GETCONF: файл только после старта libclient, не вчерашний кеш. */
    private fun readLiveGetconfFile(context: Context?): String? =
        readConfFile(context, onlyAfterProcessStart = true)

    private fun resolveHashForGroup(groupId: Int): String? {
        return VkAuthLogPolicy.resolveGroupHash(groupId, groupHashPrefix[groupId], sessionVkHashes)
    }

    private fun mobileApiRouteEnabled(): Boolean {
        val ctx = lastContext ?: return false
        return !isBootstrapMode &&
            SilentRepository.APP_EXCLUDED_FROM_VPN &&
            VpnNetworkHelper.isOnMobileData(ctx)
    }

    /** После Wi‑Fi↔LTE / восстановления сети — обновить AllowedIPs (mobile API route). */
    fun reapplyWireGuardForNetworkChange(context: Context) {
        if (!tunnelReady.value || isBootstrapMode || apiOverlayActive) return
        val sinceApply = System.currentTimeMillis() - lastWgApplyAtMs
        if (lastWgApplyAtMs > 0L && sinceApply < 15_000L) {
            DebugLog.i("WdttTunnel", "wg network reload skip — settle ${sinceApply}ms")
            return
        }
        val config = lastWgConfig ?: return
        lastContext = context.applicationContext
        scope.launch {
            wgApplyMutex.withLock {
                if (!tunnelReady.value || isBootstrapMode || apiOverlayActive) return@withLock
                runCatching {
                    withContext(NonCancellable + Dispatchers.Main) {
                        wgHelper?.startTunnel(
                            config,
                            effectiveExcludeIps(),
                            isBootstrap = false,
                            mobileApiRoute = mobileApiRouteEnabled(),
                        )
                    }
                    updateLog("wg_network_reload", "WireGuard: маршруты после смены сети", 2)
                }.onFailure { e ->
                    DebugLog.w("WdttTunnel", "wg network reload: ${e.message}")
                }
            }
        }
    }

    private fun applyWireGuard(
        configStr: String,
        source: WgConfigSource = WgConfigSource.GETCONF,
        forceReapply: Boolean = false,
    ) {
        val normalized = configStr.trim()
        if (normalized.isBlank()) return
        val upgrade = wgSourceRank(source) > wgSourceRank(appliedWgConfigSource)
        if (!forceReapply && !upgrade && tunnelReady.value) return
        if (!forceReapply && normalized == lastWgConfig && tunnelReady.value && source == appliedWgConfigSource) {
            return
        }
        bootstrapFallbackJob?.cancel()
        if (source == WgConfigSource.GETCONF) {
            mainWgFallbackJob?.cancel()
        }
        wgApplyJob = scope.launch {
            wgApplyMutex.withLock {
                val upgradeNow = wgSourceRank(source) > wgSourceRank(appliedWgConfigSource)
                if (!forceReapply && !upgradeNow && tunnelReady.value) return@withLock
                if (!forceReapply && normalized == lastWgConfig && tunnelReady.value && source == appliedWgConfigSource) {
                    return@withLock
                }
                if (
                    source == WgConfigSource.GETCONF &&
                    tunnelReady.value &&
                    appliedWgConfigSource == WgConfigSource.API_CACHE &&
                    isEquivalentMainWgConfig(lastWgConfig, normalized)
                ) {
                    appliedWgConfigSource = WgConfigSource.GETCONF
                    liveGetconfApplied.value = true
                    wgConfigPending = false
                    updateLog("wg_getconf_confirm", "GETCONF подтверждён без re-apply", 2)
                    return@withLock
                }
                lastWgConfig = normalized
                lastContext?.let { updateLog("dns", "DNS: ${DnsSettings.describe(it)}", 1) }
                try {
                    if (!isBootstrapMode) {
                        lastContext?.let { ctx ->
                            val raw = com.silent.vpn.data.SiteExclusionsStore.load(SilentPrefs.open(ctx)).activeRules
                            if (raw.isNotBlank()) {
                                resolveSiteBypassExcludes(ctx.applicationContext)
                            }
                        }
                    }
                    withContext(NonCancellable + Dispatchers.Main) {
                        wgHelper?.startTunnel(
                            normalized,
                            effectiveExcludeIps(),
                            isBootstrap = isBootstrapMode,
                            apiOverlayMode = lastParams?.paymentApiOnly == true,
                            mobileApiRoute = mobileApiRouteEnabled(),
                        )
                    }
                    appliedWgConfigSource = source
                    if (source == WgConfigSource.GETCONF) {
                        requireGetconfAccess = false
                        liveGetconfApplied.value = true
                    }
                    tunnelReady.value = true
                    wgConfigPending = false
                    lastWgApplyAtMs = System.currentTimeMillis()
                    suppressNetworkRecovery = true
                    wgApplySettleJob?.cancel()
                    wgApplySettleJob = scope.launch {
                        delay(15_000L)
                        if (isActive) suppressNetworkRecovery = false
                    }
                    if (source == WgConfigSource.GETCONF) {
                        confPollJob?.cancel()
                        wgConfigRetryJob?.cancel()
                    } else if (needsConfFilePoll()) {
                        lastContext?.let { startConfFilePoller(it) }
                    }
                    val upMsg = if (source == WgConfigSource.API_CACHE && upgradeNow) {
                        "WireGuard UP ✓ (кеш, ожидаем GETCONF)"
                    } else if (upgradeNow && source == WgConfigSource.GETCONF) {
                        "WireGuard UP ✓ (GETCONF)"
                    } else {
                        "WireGuard UP ✓"
                    }
                    updateLog("wg_up", upMsg, 2)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val rawMsg = e.message.orEmpty()
                    val keyFormatFail =
                        rawMsg.contains("KeyFormatException", ignoreCase = true) ||
                            e.javaClass.name.contains("KeyFormatException", ignoreCase = true)
                    if (source == WgConfigSource.GETCONF && keyFormatFail && tunnelReady.value) {
                        DebugLog.w("WdttTunnel", "GETCONF KeyFormatException — оставляем текущий WG")
                        return@withLock
                    }
                    if (source == WgConfigSource.API_CACHE && keyFormatFail) {
                        // Первый старт после апдейта/смены сервера может поймать битый stale WG-cache.
                        // Не падаем: ждём GETCONF и пробуем нормальный серверный конфиг.
                        deferredApiWgConfig = null
                        lastWgConfig = null
                        appliedWgConfigSource = WgConfigSource.NONE
                        wgConfigPending = true
                        updateLog("wg_cache_skip", "Кеш WG пропущен — ждём GETCONF", 50)
                        scheduleWireGuardApply(source = WgConfigSource.GETCONF)
                        scheduleWgConfigRetry()
                        return@withLock
                    }
                    if (tunnelReady.value) return@withLock
                    lastError.value = "WireGuard: ${e.message}"
                    updateLog("vpn_start_error", "Ошибка WireGuard: ${e.message}", 99, true)
                    stop()
                }
            }
        }
    }

    private fun handleCriticalError(message: String) {
        updateLog("circuit_breaker", "[СТОП] $message", 99, true)
        lastError.value = message
        stop()
    }

    private fun startWatchdog(context: Context, params: Params) {
        watchdogJob?.cancel()
        watchdogJob = scope.launch {
            var zeroWorkersSince = 0L
            var lastRampWorkers = -1
            var rampStuckSince = 0L
            var zeroTrafficSince = 0L
            var lastWatchdogSkipLogAt = 0L
            delay(10_000)
            while (isActive && running.value) {
                val proc = process
                if (proc == null || !proc.isAliveCompat()) {
                    libclientCrashRestarts++
                    dumpStderrRingOnCrash()
                    appendLibclientCrashLog(lastContext)
                    val exitCode = runCatching { proc?.exitValue() }.getOrNull()
                    val label = if (isBootstrapMode) "libclient (bootstrap VPN)" else "libclient (VPN)"
                    val codeSuffix = exitCode?.let { " код=$it" }.orEmpty()
                    updateLog(
                        "watchdog",
                        "⚠ $label упал — перезапуск $libclientCrashRestarts$codeSuffix",
                        50,
                        true,
                    )
                    val maxRestarts = if (isBootstrapMode) {
                        if (DevicePlatform.isTv(context)) 10 else 6
                    } else {
                        4
                    }
                    if (libclientCrashRestarts >= maxRestarts) {
                        val hint = if (DevicePlatform.isTv(context)) {
                            " На TV/приставке перезапустите приложение и проверьте интернет."
                        } else {
                            ""
                        }
                        handleCriticalError("VPN-клиент завершился ($libclientCrashRestarts раз).$hint")
                        return@launch
                    }
                    activeWorkers.value = 0
                    killProcess()
                    delay(if (isBootstrapMode) {
                        if (DevicePlatform.isTv(context)) 6_000L else 4_000L
                    } else {
                        2_000L
                    })
                    if (running.value) start(context, params, isSwitching = true)
                    return@launch
                }
                val workers = activeWorkers.value
                val totalWorkers = params.workers
                if (
                    totalWorkers > workers &&
                    workers > 0 &&
                    tunnelReady.value &&
                    !ManlCaptchaWebViewManager.isCaptchaPending
                ) {
                    if (workers != lastRampWorkers) {
                        lastRampWorkers = workers
                        rampStuckSince = System.currentTimeMillis()
                    } else if (
                        rampStuckSince > 0L &&
                        System.currentTimeMillis() - rampStuckSince > 75_000L
                    ) {
                        if (captchaInProgress && captchaSolveJob?.isActive != true) {
                            updateLog("captcha_stale", "[КАПЧА] Сброс зависшей капчи — повтор", 5, true)
                            captchaInProgress = false
                            captchaManualInProgress = false
                            captchaSolveJob?.cancel()
                            CaptchaWebViewManager.cancelCurrentSolve()
                            rampStuckSince = System.currentTimeMillis()
                        } else if (!captchaInProgress && !captchaManualInProgress) {
                            // В VK Teams капчи нет: группы 2+ добирают каналы дольше первой
                            // (каскад, очередь TURN). Это не ошибка — туннель уже работает.
                            val mode = params.vkAuthMode.orEmpty()
                            if (mode.equals("teams", ignoreCase = true) || mode.equals("vk-account", ignoreCase = true)) {
                                // Капчи в этих режимах нет: группы 2+ добирают каналы дольше первой.
                                updateLog(
                                    "ramp_wait",
                                    "ℹ Воркеры $workers/$totalWorkers — добор каналов",
                                    3,
                                    false,
                                )
                            } else {
                                updateLog(
                                    "ramp_stuck",
                                    "⚠ Воркеры $workers/$totalWorkers — ждём капчу VK (группы 2+)",
                                    50,
                                    true,
                                )
                            }
                            rampStuckSince = System.currentTimeMillis()
                        }
                    }
                } else {
                    lastRampWorkers = workers
                    rampStuckSince = 0L
                }
                if (workers <= 0) {
                    if (zeroWorkersSince == 0L) zeroWorkersSince = System.currentTimeMillis()
                    else if (
                        wrapAuthTimeoutCount >= 3 &&
                        processStartedAtMs > 0L &&
                        System.currentTimeMillis() - processStartedAtMs > 30_000 &&
                        lastActiveAtMs == 0L &&
                        !ManlCaptchaWebViewManager.isCaptchaPending
                    ) {
                        handleCriticalError("🔒 Неверный пароль или несовместимый WRAP")
                        return@launch
                    } else if (
                        System.currentTimeMillis() - zeroWorkersSince >
                            (
                                if (isBootstrapMode) {
                                    120_000L
                                } else if (
                                    processStartedAtMs > 0L &&
                                    System.currentTimeMillis() - processStartedAtMs < 120_000
                                ) {
                                    60_000L
                                } else {
                                    180_000L
                                }
                                ) &&
                        !ManlCaptchaWebViewManager.isCaptchaPending
                    ) {
                        val trafficMb = parseTrafficMb(stats.value)
                        if (tunnelReady.value && process?.isAliveCompat() == true) {
                            val skipNow = System.currentTimeMillis()
                            if (skipNow - lastWatchdogSkipLogAt > 60_000L) {
                                lastWatchdogSkipLogAt = skipNow
                                updateLog(
                                    "watchdog_skip",
                                    "0 воркеров, WG жив (трафик ${"%.2f".format(trafficMb)} МБ) — не рвём VPN",
                                    50,
                                )
                            }
                        } else {
                            sessionVkHashes.firstOrNull()?.let { h ->
                                HashFailureReporter.report(
                                    scope,
                                    h,
                                    "no_connections",
                                    "0 active workers for 180s",
                                )
                            }
                            updateLog("watchdog_zombie", "⚠ 0 воркеров — перезапуск", 50, true)
                            tunnelReady.value = false
                            appliedWgConfigSource = WgConfigSource.NONE
                            killProcess()
                            delay(2000)
                            if (running.value) start(context, params, isSwitching = true)
                            return@launch
                        }
                    }
                } else {
                    zeroWorkersSince = 0L
                }
                if (
                    tunnelReady.value &&
                    workers >= 1 &&
                    !isBootstrapMode &&
                    appliedWgConfigSource == WgConfigSource.API_CACHE
                ) {
                    val trafficMb = parseTrafficMb(stats.value)
                    if (trafficMb < ZERO_TRAFFIC_MB_THRESHOLD) {
                        if (zeroTrafficSince == 0L) zeroTrafficSince = System.currentTimeMillis()
                        else if (System.currentTimeMillis() - zeroTrafficSince > ZERO_TRAFFIC_RESTART_MS) {
                            val freshConf = readLiveGetconfFile(context)
                            if (freshConf != null) {
                                updateLog("wg_getconf_upgrade", "WireGuard: GETCONF вместо кеша", 2)
                                applyWireGuard(freshConf, WgConfigSource.GETCONF, forceReapply = true)
                                zeroTrafficSince = 0L
                            } else {
                                updateLog("zero_traffic_restart", "⚠ Нет трафика с кеш-WG — перезапуск", 50, true)
                                tunnelReady.value = false
                                appliedWgConfigSource = WgConfigSource.NONE
                                killProcess()
                                delay(2000)
                                if (running.value) start(context, params, isSwitching = false)
                                return@launch
                            }
                        }
                    } else {
                        zeroTrafficSince = 0L
                    }
                } else {
                    zeroTrafficSince = 0L
                }
                delay(5_000)
            }
        }
    }

    @Volatile private var networkRestartJob: Job? = null
    @Volatile private var vkStartupDialFailedProcess: Process? = null
    @Volatile private var vkStartupNetworkRetryUsed = false

    fun isNetworkRestartInFlight(): Boolean = networkRestartJob?.isActive == true

    fun shouldRetryVkStartup(): Boolean = com.silent.vpn.policy.NetworkRecoveryPolicy.shouldRetryVkStartup(
        bootstrap = isBootstrapMode,
        live = running.value && process?.isAliveCompat() == true,
        activeWorkers = activeWorkers.value,
        dialFailed = process != null && process === vkStartupDialFailedProcess &&
            lastActiveAtMs == 0L && processStartedAtMs > 0L,
        elapsedMs = System.currentTimeMillis() - processStartedAtMs,
        attempted = vkStartupNetworkRetryUsed,
        authChallenge = floodEscalatePending || captchaInProgress ||
            captchaManualInProgress || ManlCaptchaWebViewManager.isCaptchaPending,
    )

    @Synchronized
    fun restartTransport(
        forceNetwork: Boolean = false,
        reason: String = "",
        bindCurrentPhysicalNetwork: Boolean = false,
    ): Boolean {
        if (isBootstrapMode && forceNetwork) {
            updateLog("network_restart_skip", "[СЕТЬ] Bootstrap — мягкое восстановление", 50)
            if (!running.value || process?.isAliveCompat() != true) {
                val params = lastParams ?: return false
                val ctx = lastContext ?: return false
                scope.launch { start(ctx, params, isSwitching = true) }
            }
            return true
        }
        if (!forceNetwork) {
            val elapsed = System.currentTimeMillis() - processStartedAtMs
            if (processStartedAtMs > 0L && elapsed < NETWORK_RESTART_GRACE_MS) return false
        }
        if (overlayRestoreSuppressed || isNetworkRecoverySuppressed()) return false
        if (networkRestartJob?.isActive == true) return true
        if (bindCurrentPhysicalNetwork) {
            if (!shouldRetryVkStartup()) return false
        } else if (!tunnelReady.value) return false
        val params = lastParams ?: return false
        val ctx = lastContext ?: return false
        if (forceNetwork) vkStartupNetworkRetryUsed = bindCurrentPhysicalNetwork
        val why = reason.trim().takeIf { it.isNotEmpty() }?.let { " ($it)" }.orEmpty()
        val message = if (bindCurrentPhysicalNetwork) "[СЕТЬ] VK не отвечает — повтор через текущую сеть"
            else "[СЕТЬ] Перезапуск транспорта$why"
        updateLog("network_restart", message, 50)
        killProcess()
        activeWorkers.value = 0
        networkRestartJob = scope.launch {
            delay(1500)
            start(ctx, params, isSwitching = true, expectedSession = params,
                bindCurrentPhysicalNetwork = bindCurrentPhysicalNetwork)
        }
        return true
    }

    /** Явное восстановление после смены сети / звонка — без grace libclient. */
    fun restartTransportAfterNetwork(reason: String = "", bindCurrentPhysicalNetwork: Boolean = false) =
        restartTransport(forceNetwork = true, reason = reason, bindCurrentPhysicalNetwork = bindCurrentPhysicalNetwork)

    /**
     * «Обновить канал Telegram»: перезапуск libclient (новые TURN), WG не снимаем.
     * Эффект как после переключения debug↔release — свежий путь без двух APK.
     */
    fun refreshTelegramPath(): Boolean {
        if (isBootstrapMode) return false
        if (!tunnelReady.value) return false
        val params = lastParams ?: return false
        val ctx = lastContext ?: return false
        if (isCaptchaInProgress() || ManlCaptchaWebViewManager.isCaptchaPending) return false
        updateLog("tg_boost", "Telegram: обновление канала (новые TURN)…", 1)
        DebugLog.i("WdttTunnel", "refreshTelegramPath n=${params.workers}")
        killProcess()
        activeWorkers.value = 0
        scope.launch {
            delay(1_200)
            if (!tunnelReady.value && lastWgConfig == null) return@launch
            start(ctx, params, isSwitching = true)
            // Прогрев DC после набора воркеров
            delay(2_500)
            if (tunnelReady.value && !isBootstrapMode) {
                TelegramPathWarmup.kick(scope)
            }
            delay(6_000)
            if (tunnelReady.value && activeWorkers.value >= 9 && !isBootstrapMode) {
                TelegramPathWarmup.kick(scope)
            }
        }
        return true
    }

    /**
     * Новые хеши с сервера — перезапуск libclient без снятия WireGuard.
     * Только при стабильном туннеле, не во время капчи/ramp-up.
     */
    fun applyUpdatedVkHashes(context: Context, hashes: List<String>): Boolean {
        if (isBootstrapMode) return false
        // Хеши задаёт приложение (слоты VK Teams или звонок аккаунта VK):
        // серверных хешей нет, туннель по обновлению с сервера не перезапускаем.
        val mode = lastParams?.vkAuthMode.orEmpty()
        if (mode.equals("teams", ignoreCase = true) || mode.equals("vk-account", ignoreCase = true)) return false
        if (!tunnelReady.value || !running.value) return false
        if (isWorkerRampUpActive()) return false
        if (isCaptchaInProgress() || ManlCaptchaWebViewManager.isCaptchaPending) return false
        if (activeWorkers.value <= 0) return false
        val params = lastParams ?: return false
        val normalized = hashes.map { it.trim() }.filter { it.isNotBlank() }.distinct()
            .take(HashChannelHelper.MAX_HASHES)
        if (normalized.isEmpty()) return false
        val current = params.vkHashes.map { it.trim() }.filter { it.isNotBlank() }
        if (normalized.toSet() == current.toSet()) return false
        val workers = HashChannelHelper.workersForLibclient(
            params.workers,
            normalized.size.coerceIn(1, HashChannelHelper.MAX_HASHES),
        )
        val newParams = params.copy(
            vkHashes = normalized,
            activeHashCount = normalized.size,
            workers = workers,
        )
        lastParams = newParams
        updateLog("hash_update", "Обновление хешей с сервера (${normalized.size})", 2)
        killProcess()
        scope.launch {
            delay(2000)
            if (running.value || tunnelReady.value) {
                start(context.applicationContext, newParams, isSwitching = true)
            }
        }
        return true
    }

    fun pause() {
        if (!running.value) return
        killProcess()
        activeWorkers.value = 0
    }

    fun resume() {
        if (overlayRestoreSuppressed) return
        val params = lastParams ?: return
        val ctx = lastContext ?: return
        if (running.value && process?.isAliveCompat() == true) return
        running.value = true
        scope.launch { start(ctx, params, isSwitching = true, expectedSession = params) }
    }

    fun isCaptchaInProgress(): Boolean = captchaInProgress
    fun isCaptchaManualInProgress(): Boolean = captchaManualInProgress

    fun lastWgAddress(): String? {
        val cfg = lastWgConfig ?: return null
        return Regex("""(?m)^Address\s*=\s*(\S+)""").find(cfg)?.groupValues?.getOrNull(1)
    }

    fun tunnelApiBase(): String = "http://${SilentRepository.WG_TUNNEL_GATEWAY}:8000"

    fun isBootstrapMode(): Boolean = isBootstrapMode
    fun lastParams(): Params? = lastParams

    fun paymentConnectionId(): Long = processStartedAtMs

    /** Retarget the transport in the existing service. Android reapplies the WG routes as needed. */
    suspend fun switchPaymentExit(ip: String, port: Int, keepBrowserRoutes: Boolean = false): Boolean = startStopMutex.withLock {
        val previous = lastParams ?: return@withLock false
        val context = lastContext ?: return@withLock false
        if (!previous.payment || !isBootstrapMode || overlayRestoreSuppressed) return@withLock false
        if (previous.serverIp == ip && previous.serverPort == port && tunnelReady.value) return@withLock true
        // A physically bound replacement can start with the current TUN in place.
        val bindTransport = keepBrowserRoutes && VpnNetworkHelper.findUnderlyingNetwork(context) != null
        if (!bindTransport) {
            val oldConfig = lastWgConfig
            wgApplyMutex.withLock {
                if (oldConfig != null) withContext(Dispatchers.IO) {
                    wgHelper?.startTunnel(oldConfig, effectiveExcludeIps(), isBootstrap = true, apiOverlayMode = true)
                }
            }
        }
        val reader = readerJob
        killProcess()
        reader?.join()
        wgApplyJob?.cancel()
        wgApplyJob?.join()
        val next = previous.copy(serverIp = ip, serverPort = port, apiWgConfig = null)
        wgApplyMutex.withLock {
            deleteOldConf(context)
            lastParams = next
            deferredApiWgConfig = null
            appliedWgConfigSource = WgConfigSource.NONE
            tunnelReady.value = false
            liveGetconfApplied.value = false
            wgConfigPending = false
        }
        updateLog("payment_exit", "Оплата: меняем выход внутри временного VPN", 1)
        start(context, next, isSwitching = true, expectedSession = next, bindCurrentPhysicalNetwork = bindTransport)
        true
    }

    fun wgConfigSettled(): Boolean = tunnelReady.value
    suspend fun awaitWgConfigSettled(timeoutMs: Long = 8000L) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (tunnelReady.value) return
            delay(100)
        }
    }

    fun isWorkerRampUpActive(): Boolean {
        if (!running.value || !tunnelReady.value) return false
        val total = lastParams?.workers ?: return false
        return activeWorkers.value in 1 until total
    }

    fun isApiOverlayActive(): Boolean = apiOverlayActive
    fun isNetworkRecoverySuppressed(): Boolean {
        if (apiOverlayActive || suppressNetworkRecovery || WireGuardHelper.isWgTransitionActive()) {
            return true
        }
        if (wgApplyJob?.isActive == true || wgApplyScheduled) return true
        val sinceOverlay = System.currentTimeMillis() - lastOverlayEndedMs
        if (lastOverlayEndedMs > 0L && sinceOverlay < 4_000L) return true
        return false
    }

    fun isWgApplySettling(): Boolean {
        if (lastWgApplyAtMs <= 0L) return false
        return System.currentTimeMillis() - lastWgApplyAtMs < 15_000L
    }

    fun prepareForShutdown() {
        overlayRestoreSuppressed = true
        networkRestartJob?.cancel()
    }

    /** WG поднят — VPN включён; воркеры могут ещё набираться. */
    fun isInternetReady(): Boolean = tunnelReady.value && running.value

    /** Совместимость со слоями, ожидающими strict-проверку транспорта. */
    fun isTransportReadyStrict(): Boolean = isTransportHealthy()

    fun isTransportHealthy(): Boolean {
        if (!tunnelReady.value) return false
        val proc = process ?: return false
        // Воркеры могут мигать (VK flood) при живом WG — не считаем туннель мёртвым.
        return proc.isAliveCompat()
    }

    /** Долго нет активных воркеров при живом процессе — вероятно «завис» после doze/смены сети. */
    fun isTransportStale(thresholdMs: Long): Boolean {
        if (!tunnelReady.value || !running.value) return false
        val proc = process ?: return false
        if (!proc.isAliveCompat()) return false
        val last = lastActiveAtMs
        if (last <= 0L) return false
        return activeWorkers.value <= 0 && System.currentTimeMillis() - last > thresholdMs
    }

    private fun needsWgOverlayReload(): Boolean = com.silent.vpn.policy.PaymentTunnelPolicy.needsApiOverlay(
        SilentRepository.APP_EXCLUDED_FROM_VPN, lastParams?.payment == true,
    )

    suspend fun <T> withApiOverlay(block: suspend () -> T): T {
        if (overlayRestoreSuppressed) error("VPN API overlay suppressed")
        if (!needsWgOverlayReload()) {
            return block()
        }
        if (!isBootstrapMode) return withApiOverlayBrief(block, allowDuringRampUp = false)
        if (!running.value) return block()
        val config = lastWgConfig ?: return block()
        val helper = wgHelper ?: return block()
        wgApplyMutex.withLock {
            val (next, hardwareEnter) = ApiOverlayLease.begin(overlayLease)
            overlayLease = next
            apiOverlayActive = true
            if (hardwareEnter) {
                suppressNetworkRecovery = true
                updateLog("overlay_on", "API overlay ON (bootstrap)", 50)
                helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = true)
                delay(overlayEnterDelayMs)
            }
        }
        try {
            return block()
        } finally {
            withContext(NonCancellable) {
                wgApplyMutex.withLock {
                    val (next, hardwareRestore) = ApiOverlayLease.end(overlayLease)
                    overlayLease = next
                    if (hardwareRestore) {
                        updateLog("overlay_off", "API overlay OFF", 50)
                        runCatching {
                            helper.startTunnel(
                                config,
                                effectiveExcludeIps(),
                                isBootstrapMode,
                                apiOverlayMode = false,
                                mobileApiRoute = mobileApiRouteEnabled(),
                            )
                        }
                        apiOverlayActive = false
                        lastOverlayEndedMs = System.currentTimeMillis()
                        suppressNetworkRecovery = false
                    } else {
                        apiOverlayActive = next.active
                    }
                }
            }
        }
    }

    suspend fun <T> withApiOverlayForDownload(block: suspend () -> T): T {
        if (!needsWgOverlayReload()) return block()
        if (!running.value) return block()
        val config = lastWgConfig ?: return block()
        val helper = wgHelper ?: return block()
        return wgApplyMutex.withLock {
            if (apiOverlayActive) return@withLock block()
            suppressNetworkRecovery = true
            helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = true)
            apiOverlayActive = true
            delay(overlayEnterDelayMs)
            try {
                block()
            } finally {
                if (apiOverlayActive) {
                    helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = false, mobileApiRoute = mobileApiRouteEnabled())
                    apiOverlayActive = false
                    lastOverlayEndedMs = System.currentTimeMillis()
                }
                suppressNetworkRecovery = false
            }
        }
    }

    suspend fun <T> withApiOverlayBrief(
        block: suspend () -> T,
        allowDuringRampUp: Boolean = false,
        skipIntervalThrottle: Boolean = false,
    ): T {
        if (!isBootstrapMode) {
            updateLog("overlay_skip", "main VPN: overlay off (access via GETCONF/DTLS)", 50)
            return block()
        }
        if (overlayRestoreSuppressed) error("VPN API overlay suppressed")
        if (!needsWgOverlayReload()) return block()
        if (!running.value) return block()
        if (isWorkerRampUpActive() && !allowDuringRampUp) {
            throw ApiOverlayBlockedException("overlay blocked during ramp-up")
        }
        if (
            !skipIntervalThrottle &&
            VpnSessionState.initialOverlaySyncActive &&
            !apiOverlayActive
        ) {
            throw ApiOverlayBlockedException("initial overlay sync in progress")
        }
        if (!skipIntervalThrottle && !allowDuringRampUp && !apiOverlayActive) {
            val since = System.currentTimeMillis() - lastOverlayEndedMs
            if (lastOverlayEndedMs > 0L && since < minOverlayIntervalMs) {
                val waitMs = minOverlayIntervalMs - since
                updateLog("overlay_throttle", "API overlay throttled (${since}ms), wait ${waitMs}ms", 50)
                delay(waitMs)
            }
        }
        val config = lastWgConfig ?: return block()
        val helper = wgHelper ?: return block()
        return wgApplyMutex.withLock {
            if (apiOverlayActive) return@withLock block()
            suppressNetworkRecovery = true
            updateLog("overlay_on", "API overlay brief ON (10.66.66.0/24)", 50)
            helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = true)
            apiOverlayActive = true
            delay(overlayEnterDelayMs)
            try {
                block()
            } finally {
                // NonCancellable: restore overlay даже при таймауте/отмене вызова (иначе флаги залипнут).
                withContext(NonCancellable) {
                    if (apiOverlayActive) {
                        updateLog("overlay_off", "API overlay brief OFF", 50)
                        runCatching {
                            helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = false, mobileApiRoute = mobileApiRouteEnabled())
                        }
                        apiOverlayActive = false
                        lastOverlayEndedMs = System.currentTimeMillis()
                    }
                    suppressNetworkRecovery = false
                }
            }
        }
    }

    /**
     * Overlay на живом main VPN запрещён: startTunnel меняет excludeApplications,
     * GoBackend пересобирает tun → иконка мигает, handshake падает, интернет мёртв.
     * Промокод при включённом VPN идёт через TunnelApiProxy (см. withPromoCheckApi).
     */
    suspend fun <T> withPromoCheckOverlay(block: suspend () -> T): T {
        updateLog("promo_overlay_skip", "promo: overlay off, keep main VPN", 50)
        return block()
    }

    fun ensureApiOverlayOff() {
        if (overlayRestoreSuppressed || !apiOverlayActive || !needsWgOverlayReload()) {
            apiOverlayActive = false
            overlayLease = ApiOverlayLease.State()
            return
        }
        val config = lastWgConfig ?: run {
            apiOverlayActive = false
            overlayLease = ApiOverlayLease.State()
            return
        }
        val helper = wgHelper ?: run {
            apiOverlayActive = false
            overlayLease = ApiOverlayLease.State()
            return
        }
        scope.launch {
            wgApplyMutex.withLock {
                if (!apiOverlayActive) return@withLock
                helper.startTunnel(config, effectiveExcludeIps(), isBootstrapMode, apiOverlayMode = false, mobileApiRoute = mobileApiRouteEnabled())
                apiOverlayActive = false
                overlayLease = ApiOverlayLease.State()
            }
        }
    }

    /**
     * Payment must await applied browser routes, not just a WireGuard interface/API.
     * Reapply synchronously under the same lock as overlays; do not rely on the
     * best-effort, throttled reload triggered by native log messages.
     */
    suspend fun prepareBootstrapInternetForPayment(directBankIps: List<String> = emptyList()): Boolean = wgApplyMutex.withLock {
        if (overlayRestoreSuppressed || lastParams?.let { it.payment && !it.paymentApiOnly } != true) {
            return@withLock false
        }
        val exclusions = effectiveExcludeIps().filter {
            com.silent.vpn.policy.PaymentTunnelPolicy.isIpv4Host(it)
        }
        if (!com.silent.vpn.policy.PaymentTunnelPolicy.canPrepareBrowser(
                bootstrap = isBootstrapMode,
                running = running.value,
                tunnelReady = tunnelReady.value,
                activeWorkers = activeWorkers.value,
                overlayActive = apiOverlayActive,
                hasTurnExclusions = exclusions.isNotEmpty(),
            )
        ) {
            return@withLock false
        }
        val config = lastWgConfig ?: return@withLock false
        val helper = wgHelper ?: return@withLock false
        val paymentExclusions = (exclusions + directBankIps).distinct()
        withContext(NonCancellable + Dispatchers.Main) {
            helper.startTunnel(config, paymentExclusions, isBootstrap = true)
            if (wgExcludeIps.addAll(directBankIps)) {
                DebugLog.i(TAG, "Оплата: прямой маршрут Т-Банка, адресов=${directBankIps.size}")
            }
        }
        updateLog("payment_routes", "Payment: browser routes applied, TURN outside VPN", 2)
        true
    }

    /** После появления TURN IP — расширить маршруты bootstrap (0.0.0.0/0 − TURN) для браузеров/почты. */
    private fun reloadBootstrapAllowedIps() {
        if (!isBootstrapMode || !tunnelReady.value || apiOverlayActive || lastParams?.paymentApiOnly == true) return
        if (WireGuardHelper.isWgTransitionActive()) return
        val now = System.currentTimeMillis()
        if (now - lastBootstrapRouteReloadMs < 1_500L) return
        val config = lastWgConfig ?: return
        if (wgApplyJob?.isActive == true) return
        lastBootstrapRouteReloadMs = now
        wgApplyJob = scope.launch {
            wgApplyMutex.withLock {
                if (!isBootstrapMode || !tunnelReady.value || apiOverlayActive) return@withLock
                try {
                    withContext(NonCancellable + Dispatchers.Main) {
                        wgHelper?.startTunnel(config, effectiveExcludeIps(), isBootstrap = true)
                    }
                    updateLog("bootstrap_routes", "Bootstrap: маршруты обновлены (TURN вне VPN)", 2)
                } catch (e: Exception) {
                    DebugLog.w("WdttTunnel", "bootstrap route reload: ${e.message}")
                }
            }
        }
    }

    fun reloadWireGuard(context: Context) {
        if (!tunnelReady.value) return
        val params = lastParams
        lastContext = context.applicationContext
        scope.launch {
            SiteBypassRoutes.clearResolveCache()
            resolveSiteBypassExcludes(context.applicationContext)
            wgApplyMutex.withLock {
                if (!tunnelReady.value || lastParams !== params) return@withLock
                // Overlay restoration reads the latest saved mode itself. Do not
                // replace a short API/payment tunnel with the main tunnel here.
                if (apiOverlayActive) return@withLock
                val config = lastWgConfig ?: return@withLock
                withContext(Dispatchers.Main) {
                    wgHelper?.startTunnel(
                        config,
                        effectiveExcludeIps(context.applicationContext),
                        isBootstrap = isBootstrapMode,
                        apiOverlayMode = params?.paymentApiOnly == true,
                        mobileApiRoute = mobileApiRouteEnabled(),
                    )
                }
            }
        }
    }

    private fun killProcess() {
        russianPolicyJob?.cancel()
        russianPolicyJob = null
        bootstrapFallbackJob?.cancel()
        mainWgFallbackJob?.cancel()
        confPollJob?.cancel()
        watchdogJob?.cancel()
        readerJob?.cancel()
        val proc = process
        process = null
        vkStartupDialFailedProcess = null
        if (proc != null) {
            runCatching {
                proc.outputStream.write("STOP\n".toByteArray(Charsets.UTF_8))
                proc.outputStream.flush()
            }
            runCatching { proc.waitForCompat(2, java.util.concurrent.TimeUnit.SECONDS) }
            if (proc.isAliveCompat()) {
                runCatching { proc.destroy() }
                runCatching { proc.waitForCompat(500, java.util.concurrent.TimeUnit.MILLISECONDS) }
            }
            if (proc.isAliveCompat()) runCatching { proc.destroyForciblyCompat() }
        }
    }

    fun stop() {
        scope.launch {
            startStopMutex.withLock { stopInternal() }
        }
    }

    suspend fun stopAndAwait() {
        startStopMutex.withLock { stopInternal() }
    }

    fun clearStaleSession() {
        running.value = false
        tunnelReady.value = false
        liveGetconfApplied.value = false
        activeWorkers.value = 0
        stats.value = ""
        lastError.value = null
        isBootstrapMode = false
        requireGetconfAccess = false
    }

    private suspend fun stopInternal() {
        overlayRestoreSuppressed = true
        networkRestartJob?.cancel()
        networkRestartJob = null
        apiOverlayActive = false
        overlayLease = ApiOverlayLease.State()
        suppressNetworkRecovery = false
        wgApplySettleJob?.cancel()
        wgApplySettleJob = null
        lastWgApplyAtMs = 0L
        // После login bootstrap флаг иначе залипает → isMainVpnSessionForUi=false → экран входа.
        isBootstrapMode = false
        requireGetconfAccess = false
        wgApplyJob?.cancel()
        wgApplyScheduled = false
        cancelAllCaptchaSolvers()
        withContext(NonCancellable + Dispatchers.IO) {
            TunnelApiProxy.stopAndAwait()
            killProcess()
            wgHelper?.stopTunnel()
            CaptchaWebViewManager.onTunnelStop()
            ManlCaptchaWebViewManager.cancelCaptcha()
            lastContext = null
            lastParams = null
            lastWgConfig = null
            deferredApiWgConfig = null
            appliedWgConfigSource = WgConfigSource.NONE
            lastGetconfErrorMs = 0L
            wgApplyJob?.cancel()
            running.value = false
            tunnelReady.value = false
            liveGetconfApplied.value = false
            activeWorkers.value = 0
            stats.value = ""
            lastError.value = null
        }
    }

    private fun scheduleCaptchaSolve(parts: List<String>) {
        if (captchaManualInProgress || ManlCaptchaWebViewManager.isCaptchaPending) {
            lastContext?.let { ManlCaptchaWebViewManager.checkAndShowPendingCaptcha(it) }
            return
        }
        val requestMode = when (parts.size) {
            3 -> parts[0].lowercase()
            else -> "selected"
        }
        val redirectUri = when (parts.size) {
            3 -> parts[1]
            2 -> parts[0]
            else -> return
        }
        val sessionToken = when (parts.size) {
            3 -> parts[2]
            2 -> parts[1]
            else -> return
        }
        val now = System.currentTimeMillis()
        if (requestMode == "auto" &&
            redirectUri == lastCaptchaRedirectUri &&
            now - lastCaptchaScheduledMs < 30_000L
        ) {
            return
        }
        lastCaptchaRedirectUri = redirectUri
        lastCaptchaScheduledMs = now
        captchaQueue.add(CaptchaQueueEntry(requestMode, redirectUri, sessionToken))
        drainCaptchaQueue()
    }

    private fun drainCaptchaQueue() {
        if (captchaQueueProcessing || captchaQueue.isEmpty()) return
        captchaQueueProcessing = true
        captchaSolveJob = scope.launch {
            try {
                while (true) {
                    val entry = captchaQueue.poll() ?: break
                    val session = captchaSession.incrementAndGet()
                    try {
                        val queueTimeoutMs = when (entry.requestMode) {
                            "manual" -> 95_000L
                            "auto" -> 32_000L
                            else -> 90_000L
                        }
                        withTimeout(queueTimeoutMs) {
                            handleCaptchaSolve(session, entry.requestMode, entry.redirectUri, entry.sessionToken)
                        }
                    } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
                        if (session == captchaSession.get()) {
                            if (!shouldSuppressCaptchaLog("CAPTCHA_RESULT|error:captcha timeout")) {
                                updateLog("captcha_timeout", "[КАПЧА] Таймаут 90с — повтор", 5, true)
                            }
                            writeCaptchaResult(session, "error:captcha timeout")
                        }
                    }
                }
            } finally {
                captchaQueueProcessing = false
                captchaInProgress = false
                captchaManualInProgress = false
                if (captchaQueue.isNotEmpty()) drainCaptchaQueue()
            }
        }
    }

    private fun cancelAllCaptchaSolvers() {
        captchaSession.incrementAndGet()
        captchaInProgress = false
        captchaManualInProgress = false
        lastContext?.let { com.silent.vpn.service.VpnTileHelper.requestUpdate(it) }
        captchaQueue.clear()
        captchaQueueProcessing = false
        captchaSolveJob?.cancel()
        CaptchaWebViewManager.cancelCurrentSolve()
        ManlCaptchaWebViewManager.cancelCaptcha()
    }

    private suspend fun handleCaptchaSolve(
        session: Int,
        requestMode: String,
        redirectUri: String,
        sessionToken: String,
    ) {
        val ctx = lastContext ?: run {
            writeCaptchaResult(session, "error:context is null")
            return
        }
        captchaInProgress = true
        captchaManualInProgress = requestMode == "manual"
        com.silent.vpn.service.VpnTileHelper.requestUpdate(ctx)
        try {
            val token = when (requestMode) {
                "manual" -> ManlCaptchaWebViewManager.solveCaptchaAsync(ctx, redirectUri, sessionToken)
                else -> solveAutoWebViewCaptcha(ctx, redirectUri, sessionToken)
            }
            if (session != captchaSession.get()) return
            updateLog("captcha_solved", "[КАПЧА] Решена ✓", 5)
            writeCaptchaResult(session, token)
        } catch (e: CancellationException) {
            if (session == captchaSession.get()) {
                writeCaptchaResult(session, "error:cancelled")
            }
        } catch (e: Exception) {
            if (session == captchaSession.get()) {
                updateLog("captcha_err", "[КАПЧА] ${e.message}", 5, true)
                writeCaptchaResult(session, "error:${e.message ?: "unknown"}")
            }
        } finally {
            if (session == captchaSession.get()) {
                captchaInProgress = false
                captchaManualInProgress = false
                com.silent.vpn.service.VpnTileHelper.requestUpdate(ctx)
            }
        }
    }

    private suspend fun solveAutoWebViewCaptcha(
        ctx: Context,
        redirectUri: String,
        sessionToken: String,
    ): String {
        try {
            return CaptchaWebViewManager.solveCaptchaAsync(redirectUri, sessionToken)
        } catch (e: IllegalStateException) {
            if (e.message == CaptchaWebViewManager.ERROR_SLIDER_DETECTED) {
                captchaManualInProgress = true
                return ManlCaptchaWebViewManager.solveCaptchaAsync(ctx, redirectUri, sessionToken)
            }
            throw e
        }
    }

    private fun writeCaptchaResult(session: Int, result: String) {
        if (session != captchaSession.get()) return
        val proc = process ?: return
        if (!proc.isAliveCompat()) return
        runCatching {
            proc.outputStream.write("CAPTCHA_RESULT|$result\n".toByteArray(Charsets.UTF_8))
            proc.outputStream.flush()
        }
    }
}
