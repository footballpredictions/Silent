package com.silent.vpn

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.gson.Gson
import com.silent.vpn.BuildConfig
import com.silent.vpn.policy.PaymentRequest
import com.silent.vpn.policy.PaymentTunnelPolicy
import com.silent.vpn.auth.CredentialHelper
import com.silent.vpn.data.BootstrapConfigRequest
import com.silent.vpn.data.BootstrapVpnConfig
import com.silent.vpn.data.ConnectRequest
import com.silent.vpn.data.DeviceRegisterRequest
import com.silent.vpn.data.DeviceInfo
import com.silent.vpn.data.DisconnectRequest
import com.silent.vpn.data.ForgotPasswordRequest
import com.silent.vpn.data.ConfigSyncCoordinator
import com.silent.vpn.data.HashItemDto
import com.silent.vpn.data.LoginDeviceInfo
import com.silent.vpn.data.LoginRequest
import com.silent.vpn.data.QrApproveRequest
import com.silent.vpn.data.QrApproveResponse
import com.silent.vpn.data.QrRedeemRequest
import com.silent.vpn.data.QrStartRequest
import com.silent.vpn.data.parseQrPayload
import com.silent.vpn.data.interpretQrPoll
import com.silent.vpn.data.QrPollDecision
import com.silent.vpn.data.qrApproveKeepsExistingVpn
import com.silent.vpn.data.shouldReuseQrWaitingSession
import com.silent.vpn.data.HashChannelHelper
import com.silent.vpn.data.activeServerHashes
import com.silent.vpn.data.toHashItems
import com.silent.vpn.data.PromoCheckRequest
import com.silent.vpn.data.ReachabilityReportRequest
import com.silent.vpn.data.ReferralInfo
import com.silent.vpn.data.RegisterRequest
import com.silent.vpn.data.SilentRepository
import com.silent.vpn.data.ThemeData
import com.silent.vpn.data.UserProfile
import com.silent.vpn.data.VpnConfig
import com.silent.vpn.data.VpnServerInfo
import com.silent.vpn.data.VpnHashesResponse
import com.silent.vpn.policy.ApiRoutePolicy
import com.silent.vpn.policy.BootstrapOverlayPolicy
import com.silent.vpn.policy.ConfigSyncSkipPolicy
import com.silent.vpn.policy.ConnectConfigFetchPolicy
import com.silent.vpn.policy.EmailConfirmationPolicy
import com.silent.vpn.policy.OlcrtcSessionPolicy
import com.silent.vpn.policy.OtaCheckPolicy
import com.silent.vpn.update.OtaUpdateDiscovery
import com.silent.vpn.update.OtaCheckGate
import com.silent.vpn.policy.SessionsSyncPolicy
import com.silent.vpn.policy.UpdateUrlResolver
import com.silent.vpn.security.AppIntegrity
import com.silent.vpn.service.SilentVpnService
import com.silent.vpn.service.VpnBackendSync
import com.silent.vpn.service.VpnServiceTracker
import com.silent.vpn.service.VpnConnectHelper
import com.silent.vpn.service.VpnSessionState
import com.silent.vpn.service.VpnTileConnect
import com.silent.vpn.ui.screens.VpnState
import com.silent.vpn.vk.HashParser
import com.silent.vpn.vk.VkAccountCalls
import com.silent.vpn.util.DebugLog
import com.silent.vpn.vk.VkCallApi
import com.silent.vpn.util.DevicePlatform
import com.silent.vpn.util.SessionTrace
import com.silent.vpn.vpn.TelegramPathWarmup
import com.silent.vpn.vpn.VpnNetworkHelper
import com.silent.vpn.vpn.HashFailureReporter
import com.silent.vpn.vpn.ReachabilityReporter
import com.silent.vpn.vpn.OlcrtcTunnelManager
import com.silent.vpn.vpn.WdttTunnelManager
import com.silent.vpn.sync.MobileSyncLog
import com.silent.vpn.sync.TunnelSyncResult
import com.silent.vpn.update.AppUpdateManager
import com.silent.vpn.data.UpdateCheckResponse
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import java.util.concurrent.ConcurrentLinkedQueue
import kotlinx.coroutines.delay
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.isActive
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import javax.inject.Inject
import retrofit2.Response

private const val EPHEMERAL_TUNNEL_WAIT_ITER = 120
/** Splash/LTE: быстрее выходим к /me после tunnelReady (данные те же, меньше пустых кругов). */
private const val EPHEMERAL_LAUNCH_WAIT_ITER = 110
/** После первого CONNECT не перезапускаем libclient сразу из hash-sync (иначе мигает VPN-иконка). */
private const val HASH_HOT_APPLY_GRACE_MS = 45_000L
/** Пока открыт экран «Устройства/Сессии» и VPN ВЫКЛЮЧЕН — обновляем список по public API. */
private const val SESSIONS_POLL_MS = 10 * 1000L

enum class AppScreen { LOGIN, MAIN }

/** Единый флоу оплаты для всех клиентов: init → браузер → poll /payments/status/{label}. */
enum class PaymentUiState { IDLE, WAITING, COMPLETED, FAILED, TIMEOUT }

@HiltViewModel
class MainViewModel @Inject constructor(
    private val repo: SilentRepository,
    @ApplicationContext private val appContext: Context,
) : ViewModel() {

    private val _screen = MutableStateFlow(if (repo.isLoggedIn()) AppScreen.MAIN else AppScreen.LOGIN)
    val screen: StateFlow<AppScreen> = _screen

    private val _profile = MutableStateFlow<UserProfile?>(null)
    val profile: StateFlow<UserProfile?> = _profile

    private val _paymentState = MutableStateFlow(PaymentUiState.IDLE)
    val paymentState: StateFlow<PaymentUiState> = _paymentState
    private var paymentPollJob: Job? = null
    private var paymentInitJob: Job? = null
    private val _openSubscriptionMenu = MutableStateFlow(false)
    val openSubscriptionMenu: StateFlow<Boolean> = _openSubscriptionMenu

    data class ShopPlanUi(
        val id: String,
        val name: String,
        val priceLabel: String,
        val devices: Int = 3,
    )

    private val defaultShopPlans = listOf(
        ShopPlanUi("monthly", "Месяц", "199 ₽", 3),
        ShopPlanUi("two_months", "2 месяца", "359 ₽", 3),
        ShopPlanUi("quarterly", "3 месяца", "478 ₽", 3),
        ShopPlanUi("monthly_5", "Месяц", "330 ₽", 5),
        ShopPlanUi("two_months_5", "2 месяца", "594 ₽", 5),
        ShopPlanUi("quarterly_5", "3 месяца", "792 ₽", 5),
    )
    private val _shopPlans = MutableStateFlow(defaultShopPlans)
    val shopPlans: StateFlow<List<ShopPlanUi>> = _shopPlans
    private val _paymentProvider = MutableStateFlow("yumoney")
    val paymentProvider: StateFlow<String> = _paymentProvider
    private val _paymentBusyPlan = MutableStateFlow<String?>(null)
    val paymentBusyPlan: StateFlow<String?> = _paymentBusyPlan

    private val _vpnState = MutableStateFlow(VpnState.DISCONNECTED)
    val vpnState: StateFlow<VpnState> = _vpnState

    private val _theme = MutableStateFlow<ThemeData?>(null)
    val theme: StateFlow<ThemeData?> = _theme

    private val _authLoading = MutableStateFlow(false)
    val authLoading: StateFlow<Boolean> = _authLoading

    private val _authError = MutableStateFlow<String?>(null)
    val authError: StateFlow<String?> = _authError

    private val _vpnError = MutableStateFlow<String?>(null)
    val vpnError: StateFlow<String?> = _vpnError
    private val _subscriptionProbeActive = MutableStateFlow(false)
    val subscriptionProbeActive: StateFlow<Boolean> = _subscriptionProbeActive

    private val _accountRefreshing = MutableStateFlow(false)
    val accountRefreshing: StateFlow<Boolean> = _accountRefreshing

    private val _regDone = MutableStateFlow(false)
    val regDone: StateFlow<Boolean> = _regDone

    private val _regEmail = MutableStateFlow("")
    val regEmail: StateFlow<String> = _regEmail

    private val _pendingReferralCode = MutableStateFlow("")
    val pendingReferralCode: StateFlow<String> = _pendingReferralCode

    private val _bootstrapHash = MutableStateFlow(repo.getBootstrapHash())
    val bootstrapHash: StateFlow<String?> = _bootstrapHash

    private val _hashReady = MutableStateFlow(isHashReady())
    val hashReady: StateFlow<Boolean> = _hashReady

    private val _statusMsg = MutableStateFlow("")
    val statusMsg: StateFlow<String> = _statusMsg

    private val _bootstrapConnecting = MutableStateFlow(false)
    val bootstrapConnecting: StateFlow<Boolean> = _bootstrapConnecting

    /** Секунд до конца bootstrap-сессии; null — таймер не идёт. */
    private val _bootstrapSecondsLeft = MutableStateFlow<Int?>(null)
    val bootstrapSecondsLeft: StateFlow<Int?> = _bootstrapSecondsLeft

    /** Bootstrap-сессия истекла — блокируем повторный VPN и показываем экран закрытия. */
    private val _bootstrapExpired = MutableStateFlow(false)
    val bootstrapExpired: StateFlow<Boolean> = _bootstrapExpired

    /** VPN для входа/регистрации/сброса пароля готов (сервис + туннель), единый источник для UI. */
    private val _bootstrapReady = MutableStateFlow(false)
    val bootstrapReady: StateFlow<Boolean> = _bootstrapReady

    /** 0..1 прогресс стартового bootstrap на splash (подписка + WG-кеш). */
    private val _launchBootstrapProgress = MutableStateFlow(0f)
    val launchBootstrapProgress: StateFlow<Float> = _launchBootstrapProgress

    private val _launchBootstrapActive = MutableStateFlow(false)
    val launchBootstrapActive: StateFlow<Boolean> = _launchBootstrapActive

    private fun setLaunchBootstrapProgress(value: Float) {
        val next = value.coerceIn(0f, 1f)
        if (next >= _launchBootstrapProgress.value) {
            _launchBootstrapProgress.value = next
        }
    }

    private val _sessionDeviceId = MutableStateFlow(repo.getSessionDeviceId())
    val sessionDeviceId: StateFlow<String?> = _sessionDeviceId

    private var bootstrapVpnMode = false
    private var bootstrapConnectingInternal = false
    private var bootstrapTimeoutJob: Job? = null
    private var bootstrapContext: Context? = null
    /** Дедлайн bootstrap — один на сессию, не сбрасывается при переходе шаг 2 → шаг 1. */
    private var bootstrapDeadlineMs = 0L
    private var silentBootstrapSync = false
    /** Serialize Apply + connect ensure — иначе второй вызов видит silentBootstrapSync и сразу false. */
    private val olcrtcConfigEnsureMutex = Mutex()
    private val paymentBootstrapMutex = Mutex()
    private var profilePollJob: Job? = null
    private var vpnProfilePollJob: Job? = null
    @Volatile private var sessionsFetchInFlight = false
    private var sessionsProfileVersion = 0L
    private val _sessionsError = MutableStateFlow<String?>(null)
    val sessionsError: StateFlow<String?> = _sessionsError
    /** One-shot: пользователь уже нажал CONNECT, ждём обновление подписки и повторяем автоматически. */
    private var pendingConnectAfterSubscriptionRefresh = false
    /** Splash отозвал подписку: CONNECTED только после GETCONF, не из WG-кеша. */
    @Volatile private var awaitingGetconfAccess = false
    /** GETCONF выдал WG — доступ с сервера есть. Stale /me и кеш «нет» эту сессию не гасят. */
    @Volatile private var getconfGrantedThisVpnSession = false
    @Volatile private var getconfConfirmStarted = false
    /** Временный bootstrap VPN для YuMoney, пока открыт браузер оплаты. */
    private var paymentBootstrapHeld = false
    private var paymentCleanupJob: Job? = null
    private val paymentRoutes = com.silent.vpn.policy.PaymentRouteFailover()
    private val paymentReservation = com.silent.vpn.policy.PaymentRouteSession<
        com.silent.vpn.data.SilentApi, com.silent.vpn.data.PaymentPreview, String>(
        { android.os.SystemClock.elapsedRealtime() })
    private var paymentApi: com.silent.vpn.data.SilentApi? = null
    private var paymentPlan: String? = null
    private var paymentRoutePreview: com.silent.vpn.data.PaymentPreview? = null
    private var paymentAttemptEndpoint: com.silent.vpn.policy.BootstrapOverlayEndpoint? = null
    private var paymentRouteJob: Job? = null
    private var paymentRouteEpoch = 0L
    private val paymentMainHandoff by lazy {
        val saved = repo.getPaymentMainConfig()?.let { json ->
            runCatching { Gson().fromJson(json, VpnConfig::class.java) }.getOrNull()
        }?.takeIf { it.device_id == repo.getSessionDeviceId() && isConfigConnectable(it) }
        com.silent.vpn.policy.PaymentVpnHandoff(saved) { config ->
            repo.savePaymentMainConfig(config?.let { Gson().toJson(it) })
        }
    }
    /** Короткий bootstrap только для промокода — после проверки поднимаем main VPN обратно. */
    private var promoBootstrapHeld = false
    private val promoBootstrapMutex = Mutex()
    private val connectPrefetchMutex = Mutex()
    private var launchPrefetchJob: Job? = null
    private val prefetchedConnectBySlot = mutableMapOf<String, ConnectFetchResult>()
    private var pendingGetconfProfile: UserProfile? = null
    @Volatile private var lastVpnConfigDenied = false
    /** Должен быть объявлен до init — tunnelReady.collect может сработать в конструкторе. */
    private val pendingHashFailures = ConcurrentLinkedQueue<Triple<String, String, String>>()
    private var hashFailureFlushJob: Job? = null
    /** Когда туннель поднялся — агенту доступности нужен возраст туннеля, чтобы отличить срыв на старте от смерти живого. */
    @Volatile private var tunnelUpAtMs = 0L

    private val configSyncListener = object : ConfigSyncCoordinator.Listener {
        override fun onTheme(theme: ThemeData) {
            _theme.value = theme
        }

        override fun onProfile(profile: UserProfile) {
            applyServerProfile(profile, force = true)
        }

        override fun onHashesUpdated(items: List<HashItemDto>, applyToTunnel: Boolean) {
            clearBootstrapIfServerHashesReady(items)
            refreshHashState()
            if (applyToTunnel) {
                val serverHashes = items.activeServerHashes().map { it.hash }
                if (serverHashes.isNotEmpty()) {
                    val stateNow = _vpnState.value
                    val tunnelAgeMs = if (tunnelUpAtMs > 0L) System.currentTimeMillis() - tunnelUpAtMs else -1L
                    val skipHotApply =
                        stateNow == VpnState.CONNECTING ||
                            (
                                stateNow == VpnState.CONNECTED &&
                                    (tunnelAgeMs < 0L || tunnelAgeMs < HASH_HOT_APPLY_GRACE_MS)
                                )
                    if (skipHotApply) {
                        DebugLog.i(
                            "MainViewModel",
                            "config sync hash apply deferred: state=$stateNow tunnelAge=${tunnelAgeMs}ms",
                        )
                        return
                    }
                    val applied = WdttTunnelManager.applyUpdatedVkHashes(appContext, serverHashes)
                    DebugLog.i("MainViewModel", "config sync hash apply tunnel=$applied")
                }
            }
        }

        override fun isPollAllowed(): Boolean =
            repo.isLoggedIn() &&
                !bootstrapVpnMode &&
                _screen.value == AppScreen.MAIN &&
                repo.allowsBackgroundConfigSync()

        override fun isWifiSubscriptionPollAllowed(): Boolean =
            repo.isLoggedIn() &&
                !bootstrapVpnMode &&
                _screen.value == AppScreen.MAIN &&
                ConfigSyncSkipPolicy.wifiSubscriptionPollAllowed(
                    onMobileData = repo.isOnMobileData(),
                )

        override fun onWifiSyncTickStart() {
            flushPendingHashFailures()
            ReachabilityReporter.flush(viewModelScope)
        }

        override fun vpnState(): VpnState = _vpnState.value
    }

    private fun startConfigSync() {
        ConfigSyncCoordinator.start(viewModelScope, repo, appContext, configSyncListener)
    }

    private fun stopConfigSync() {
        ConfigSyncCoordinator.stop()
    }

    private suspend fun seedConfigSyncRevision() {
        runCatching {
            repo.fetchSyncState().getOrNull()?.let { state ->
                // revision хешей — только после успешной загрузки (pull/tick), иначе sync «залипает»
                repo.saveSyncThemeRev(state.theme)
                repo.saveSyncProfileRev(state.profile)
            }
        }
        // olcrtc-config не тянем здесь — только login + sync при VK.
    }

    private val _updateInfo = MutableStateFlow<UpdateCheckResponse?>(null)
    val updateInfo: StateFlow<UpdateCheckResponse?> = _updateInfo
    private val otaCheckGate = OtaCheckGate()

    private val _updateProgress = MutableStateFlow(0)
    val updateProgress: StateFlow<Int> = _updateProgress

    private val _updateDownloading = MutableStateFlow(false)
    val updateDownloading: StateFlow<Boolean> = _updateDownloading

    private val _forgotSent = MutableStateFlow(false)
    val forgotSent: StateFlow<Boolean> = _forgotSent
    private val _qrPayload = MutableStateFlow("")
    val qrPayload: StateFlow<String> = _qrPayload
    private val _qrWaiting = MutableStateFlow(false)
    val qrWaiting: StateFlow<Boolean> = _qrWaiting
    private val _qrExpired = MutableStateFlow(false)
    val qrExpired: StateFlow<Boolean> = _qrExpired
    private val _qrStatusText = MutableStateFlow("")
    val qrStatusText: StateFlow<String> = _qrStatusText
    private val _qrPending = MutableStateFlow<com.silent.vpn.data.QrLoginPayload?>(null)
    val qrPending: StateFlow<com.silent.vpn.data.QrLoginPayload?> = _qrPending
    private val _qrConfirmBusy = MutableStateFlow(false)
    val qrConfirmBusy: StateFlow<Boolean> = _qrConfirmBusy
    private val _qrConfirmError = MutableStateFlow<String?>(null)
    val qrConfirmError: StateFlow<String?> = _qrConfirmError
    private var qrPollJob: Job? = null
    private var qrSessionToken: String = ""
    private var qrEphemeralBootstrap = false

    val lastEmail: String get() = repo.getLastEmail().orEmpty()
    val lastPassword: String get() = repo.getRememberedPassword().orEmpty()
    val rememberMe: Boolean get() = repo.getRememberMe()
    val repository: SilentRepository get() = repo

    private fun isHashReady(): Boolean = !repo.getBootstrapHash().isNullOrBlank()

    private fun refreshHashState() {
        _bootstrapHash.value = repo.getBootstrapHash()
        _hashReady.value = isHashReady()
    }

    // ─── CALL IN: запасной вход через аккаунт VK ───
    // Основной путь — VK Teams, без входа. CALL IN включает запасной: один звонок
    // аккаунта выдаёт до 15 наборов TURN. Выход из ВК возвращает основной путь.

    private val _vkAccountBusy = MutableStateFlow(false)
    val vkAccountBusy: StateFlow<Boolean> = _vkAccountBusy

    private val _vkAccountMsg = MutableStateFlow("")
    val vkAccountMsg: StateFlow<String> = _vkAccountMsg

    val vkAccountReady: Boolean get() = repo.isVkAccountReady()

    /** Интент входа в VK. VPN на время входа останавливается. */
    fun vkLoginIntent(context: Context): android.content.Intent {
        _vkAccountMsg.value = ""
        stopVpnLocally(context)
        val state = java.util.UUID.randomUUID().toString()
        return com.silent.vpn.vk.VkOAuthActivity.intent(
            context,
            com.silent.vpn.vk.VkOAuthUrls.buildAuthorizeUrl(state),
        )
    }

    fun onVkLoginFailed(message: String?, context: Context? = null) {
        _vkAccountBusy.value = false
        val reason = message?.trim().orEmpty()
        _vkAccountMsg.value = reason.ifBlank { "" }
        // Вход отменили или он не удался: аккаунт ВК не привязан, основной путь
        // (VK Teams) остаётся. Туннель был остановлен на время входа — поднимаем его.
        if (context != null && !repo.isLoggedIn() && !repo.isVkAccountMode()) {
            DebugLog.i("MainViewModel", "CALL IN: вход отменён (${reason.ifBlank { "назад" }}), возврат к основному пути")
            viewModelScope.launch { restartBootstrapClean(context) }
        }
    }

    /** Вход прошёл: сохраняем токен, создаём звонки аккаунта и переключаемся на запасной путь. */
    fun onVkAccountLinked(token: String?, userId: Long, context: Context? = null) {
        val access = token?.trim().orEmpty()
        if (access.isBlank()) {
            onVkLoginFailed("VK не вернул токен")
            return
        }
        repo.saveVkAccessToken(access)
        if (userId > 0L) repo.saveVkUserId(userId)
        _vkAccountMsg.value = ""
        viewModelScope.launch {
            _vkAccountBusy.value = true
            createAccountCalls(access)
                .onSuccess { hashes ->
                    repo.saveVkAccountCallHashes(hashes)
                    refreshHashState()
                    _vkAccountMsg.value = ""
                    // Авторизовался через ВК Звонок: «время вышло — закройте приложение»
                    // больше не блокирует вход. Таймер и надпись — как на основном пути.
                    DebugLog.i("MainViewModel", "CALL IN: аккаунт VK привязан, включён запасной путь (${hashes.size} звонков)")
                    // Сценарий: основной путь перестал работать, пользователь вышел из аккаунта
                    // и авторизовался через ВК на экране входа. Временный канал поднимаем
                    // заново — уже на звонке аккаунта.
                    if (context != null && !repo.isLoggedIn()) {
                        restartBootstrapClean(context)
                    }
                }
                .onFailure { _vkAccountMsg.value = it.message ?: "Не удалось создать звонок VK" }
            _vkAccountBusy.value = false
        }
    }

    /**
     * Звонки аккаунта — по одному на слот основного VPN, как слоты VK Teams.
     * Каждый звонок отдаёт наборы TURN только своим воркерам, поэтому основной
     * VPN набирает те же 63 воркера, что и на Teams, а не 27 на одном звонке.
     * Если создался хотя бы один — этого достаточно для временного VPN,
     * недостающие добавит [completeAccountCalls] при следующем подключении.
     */
    private suspend fun createAccountCalls(accessToken: String): Result<List<String>> {
        val want = accountCallTarget()
        VkCallApi.createCallHashes(accessToken, want)
            .onSuccess { return Result.success(it) }
            .onFailure { DebugLog.w("MainViewModel", "CALL IN: создано меньше ${want} звонков: ${it.message}") }
        return VkCallApi.createCallHash(accessToken).map(::listOf)
    }

    /** Сколько звонков аккаунта нужно: столько же, сколько слотов у основного пути. */
    private fun accountCallTarget(): Int = VkAccountCalls.TARGET

    /**
     * Аккаунт привязан в версии с одним звонком: дополняем набор до полного,
     * чтобы основной VPN набрал все воркеры. Уже созданные звонки не трогаем.
     */
    private suspend fun completeAccountCalls(): Boolean {
        if (!repo.isVkAccountReady()) return false
        val have = repo.getVkAccountCallHashes()
        val want = accountCallTarget()
        if (have.size >= want) return false
        val token = repo.getVkAccessToken()?.takeIf { it.isNotBlank() } ?: return false
        DebugLog.i("MainViewModel", "CALL IN: звонков аккаунта ${have.size} из $want — создаю недостающие")
        // Не через createCallHashes: тот сначала закрывает открытые звонки,
        // а сохранённый звонок уже работает и должен остаться.
        VkCallApi.createMoreCallHashes(token, want - have.size)
            .onSuccess { fresh ->
                if (fresh.isNotEmpty()) {
                    repo.saveVkAccountCallHashes(have + fresh)
                    DebugLog.i("MainViewModel", "CALL IN: звонков аккаунта теперь ${repo.getVkAccountCallHashes().size}")
                }
            }
            .onFailure { DebugLog.w("MainViewModel", "CALL IN: недостающие звонки не созданы: ${it.message}") }
        return true
    }

    /** Выход из ВК: убирает токен и звонок аккаунта, возвращает основной путь VK Teams. */
    fun vkAccountLogout(context: Context) {
        stopVpnLocally(context)
        repo.clearVkAccount()
        _vkAccountMsg.value = ""
        refreshHashState()
        _statusMsg.value = ""
        // Снова анонимный режим: таймер и «время вышло» возвращаются,
        // но отсчёт начинаем заново — иначе канал не поднимется за старым флагом.
        DebugLog.i("MainViewModel", "CALL IN: выход из VK, основной путь VK Teams")
        // Полный выход из ВК: куки и хранилище сайта. Экран входа уже закрыт,
        // следующий CALL IN идёт как первый раз.
        runCatching { com.silent.vpn.vk.VkOAuthActivity.signOutVk() }
            .onFailure { DebugLog.w("MainViewModel", "VK sign-out: ${it.message}") }
        // Временный канал основного пути поднимается заново, уже VK Teams.
        if (!repo.isLoggedIn()) {
            viewModelScope.launch { restartBootstrapClean(context) }
        }
    }

    /**
     * Перезапуск временного канала после смены способа получения кредов
     * (CALL IN включён или выключен). Сервис останавливается асинхронно:
     * ждём, пока он реально уйдёт, иначе ensureBootstrapVpn упирается в ворота
     * «уже подключается» и канал не поднимается.
     */
    private suspend fun restartBootstrapClean(context: Context) {
        stopVpnLocally(context)
        var waited = 0
        while (SilentVpnService.isRunning && waited < 40) {
            delay(100)
            waited++
        }
        bootstrapConnectingInternal = false
        bootstrapVpnMode = false
        _bootstrapConnecting.value = false
        _vpnState.value = VpnState.DISCONNECTED
        // Пока был открыт экран ВК, таймер мог истечь. Отсчёт начинаем заново,
        // иначе ensureBootstrapVpn уйдёт за воротами «сессия истекла».
        _bootstrapExpired.value = false
        resetBootstrapDeadline()
        _statusMsg.value = ""
        delay(300)
        ensureBootstrapVpn(context)
    }

    /** После login bootstrap VPN отключается; legacy prefs очищаем. */
    private fun clearBootstrapHashAfterLogin() {
        if (!repo.isLoggedIn()) return
        repo.clearBootstrapHash()
        refreshHashState()
        DebugLog.i("MainViewModel", "bootstrap session cleared after login")
    }

    private fun clearBootstrapIfServerHashesReady(items: List<HashItemDto>) {
        if (items.activeServerHashes().isEmpty()) return
        clearBootstrapHashAfterLogin()
    }

    init {
        ReachabilityReporter.install { item, ageSec ->
            if (!repo.isLoggedIn() || bootstrapVpnMode) return@install false
            repo.reportReachability(
                ReachabilityReportRequest(
                    stage = item.stage,
                    transport = if (repo.isOlcrtcBypass()) "olcrtc" else "udp",
                    network_type = repo.reportNetworkType(),
                    carrier = repo.reportCarrier(),
                    server_slot = repo.getPreferredServer(),
                    tunnel_uptime_sec = item.tunnelUptimeSec,
                    app_version = com.silent.vpn.BuildConfig.VERSION_NAME,
                    detail = item.detail,
                    age_sec = ageSec,
                ),
            ).isSuccess
        }
        HashFailureReporter.install { hash, errorType, message ->
            if (!repo.isLoggedIn() || bootstrapVpnMode) return@install
            if (repo.isOnMobileData() && !repo.allowsBackgroundConfigSync()) {
                pendingHashFailures.add(Triple(hash, errorType, message))
                DebugLog.i("MainViewModel", "hash failure queued (mobile, no VPN): ${hash.take(8)}…")
                return@install
            }
            if (WdttTunnelManager.isWorkerRampUpActive() ||
                !VpnSessionState.tunnelDataSyncCompleted ||
                (_vpnState.value == VpnState.CONNECTING && !WdttTunnelManager.tunnelReady.value)
            ) {
                pendingHashFailures.add(Triple(hash, errorType, message))
                DebugLog.i("MainViewModel", "hash failure queued (connect sync): ${hash.take(8)}…")
                return@install
            }
            viewModelScope.launch {
                repo.reportHashFailure(hash, errorType, message)
                    .onFailure { e -> DebugLog.w("MainViewModel", "hash failure report: ${e.message}") }
            }
        }
        if (repo.isLoggedIn()) {
            if (!repo.hasSessionFingerprint()) {
                runCatching { repo.startNewSession() }
                    .onFailure { e ->
                        DebugLog.w("MainViewModel", "restore session fingerprint failed: ${e.message}")
                        // Не clearTokens — пользователь остаётся авторизованным.
                    }
            }
            _screen.value = AppScreen.MAIN
            restoreCachedProfileToUi()
            restoreCachedThemeToUi()
            syncVpnStateFromSystem()
            restorePaymentBootstrapIfNeeded()
            DebugLog.i(
                "MainViewModel",
                "session restore bypass=${repo.getBypassFamily()} olcrtc=${repo.isOlcrtcBypass()} provider=${repo.getOlcrtcProvider()}",
            )
            viewModelScope.launch {
                runCatching { refreshSession() }
                    .onFailure { e ->
                        DebugLog.w("MainViewModel", "refreshSession: ${e.message}")
                    }
            }
            // При старте основной VPN не включается: его поднимает только тумблер.
            // Анимация получает конфиг, не трогая главный экран.
            repo.mergeSavedHashesIntoCachedConfig()
            startConfigSync()
            // После переустановки APK olcrtc-кеш пуст; раньше прогрев был только на login.
            // Тот же ephemeral/public путь — без «выйти и зайти».
            if (repo.isOlcrtcBypass()) {
                viewModelScope.launch {
                    val need = listOf("telemost", "wbstream").filter {
                        repo.getCachedOlcrtcConfigForProvider(it) == null
                    }
                    if (need.isEmpty()) return@launch
                    com.silent.vpn.util.OlcrtcDiag.i(
                        com.silent.vpn.util.OlcrtcDiag.CFG,
                        "cold-start warm olcrtc slots=$need (no re-login)",
                    )
                    runCatching { ensureOlcrtcConfigApi(appContext, *need.toTypedArray()) }
                        .onFailure { e ->
                            DebugLog.w("MainViewModel", "cold-start olcrtc warm: ${e.message}")
                        }
                }
            }
        } else {
            repo.getCachedTheme()?.let { _theme.value = it }
            viewModelScope.launch { loadTheme() }
            viewModelScope.launch {
                if (SilentVpnService.isRunning && isHashReady()) {
                    reconcileLoginBootstrapSession(appContext)
                }
            }
        }
        com.silent.vpn.sync.VpnDataSyncBridge.configSyncListener = configSyncListener
        com.silent.vpn.sync.VpnDataSyncBridge.onCycleCompleted = {
            applyCachedProfileAfterSync()
            viewModelScope.launch {
                ConfigSyncCoordinator.refreshWifiSubscriptionNow(repo, configSyncListener)
                // LTE in-band sync не зовёт OTA внутри внутри performFullSync — после анимации/sync.
                if (repo.isOnMobileData() && !otaCheckedThisVpnSession) {
                    checkForAppUpdate(inOverlaySession = true)
                }
            }
        }
        com.silent.vpn.sync.VpnDataSyncBridge.onOtaCheckInOverlaySession = {
            checkForAppUpdate(inOverlaySession = true)
        }
        viewModelScope.launch {
            delay(2_000)
            // На LTE OTA уже в overlay initial sync; не дублируем лишний overlay.
            if (!repo.isOnMobileData() || !SilentVpnService.isRunning) {
                checkForAppUpdate()
            }
        }
        viewModelScope.launch {
            WdttTunnelManager.lastError.collect { err ->
                if (!err.isNullOrBlank() &&
                    !isIgnoredVpnError(err) &&
                    (_vpnState.value == VpnState.CONNECTING || _vpnState.value == VpnState.CONNECTED)
                ) {
                    DebugLog.e("MainViewModel", "WDTT error: $err")
                    if (paymentBootstrapHeld) {
                        DebugLog.w("MainViewModel", "payment bootstrap WDTT: $err")
                        if (isBootstrapFatalError(err) && isAppForeground() && _paymentState.value == PaymentUiState.COMPLETED) {
                            paymentBootstrapHeld = false
                            bootstrapVpnMode = false
                            bootstrapContext?.let { stopVpnLocally(it) }
                        }
                    } else if (promoBootstrapHeld) {
                        DebugLog.w("MainViewModel", "promo bootstrap WDTT: $err")
                    } else if (bootstrapVpnMode) {
                        _statusMsg.value = err
                        if (isBootstrapFatalError(err)) {
                            VpnNetworkHelper.logConnectionDiagnostics(appContext)
                            _vpnState.value = VpnState.DISCONNECTED
                            bootstrapVpnMode = false
                            cancelBootstrapSessionTimeout()
                            bootstrapContext?.let { stopVpnLocally(it) }
                        }
                    } else if (isSubscriptionAccessError(err)) {
                        getconfGrantedThisVpnSession = false
                        markLocalSubscriptionInactive()
                        awaitingGetconfAccess = false
                        _vpnError.value = subscriptionRequiredMessage()
                        viewModelScope.launch { disconnect(appContext) }
                    } else {
                        _vpnError.value = err
                        reportReachabilityFailure(err)
                    }
                }
            }
        }
        viewModelScope.launch {
            WdttTunnelManager.tunnelReady.collect { ready ->
                if (logoutTransitionActive) {
                    _bootstrapReady.value = false
                    return@collect
                }
                if (!ready && bootstrapVpnMode && !repo.isLoggedIn()) {
                    refreshBootstrapCountdownNow()
                }
                if (promoBootstrapHeld) {
                    DebugLog.i("MainViewModel", "promo bootstrap tunnelReady=$ready")
                    return@collect
                }
                if (ready) {
                    if (_vpnState.value == VpnState.DISCONNECTING) return@collect
                    DebugLog.i("MainViewModel", "tunnel ready")
                    if (bootstrapVpnMode && WdttTunnelManager.isBootstrapMode()) {
                        if (paymentBootstrapHeld) {
                            repo.ensureBootstrapTunnelApi()
                            DebugLog.i("MainViewModel", "payment bootstrap tunnel ready")
                            return@collect
                        }
                        val workersOk = !bootstrapRequiresActiveWorkers() ||
                            WdttTunnelManager.activeWorkers.value >= 1
                        if (workersOk) {
                            _vpnState.value = VpnState.CONNECTED
                            onVpnTunnelReady()
                            val ctx = bootstrapContext
                            if (ctx != null) {
                                startBootstrapSessionTimeout(
                                    ctx,
                                    forceNewDeadline = bootstrapDeadlineMs <= System.currentTimeMillis(),
                                )
                            }
                        }
                        updateBootstrapReadyFlag()
                    } else if (silentBootstrapSync) {
                        // Ephemeral API sync — runEphemeralApiBootstrap polls tunnelReady itself.
                    } else if (SilentVpnService.isRunning) {
                        if (!repo.isLoggedIn() && _screen.value == AppScreen.LOGIN &&
                            !WdttTunnelManager.isBootstrapMode()
                        ) return@collect
                        if (!repo.isLoggedIn() && _screen.value == AppScreen.LOGIN) {
                            bootstrapVpnMode = true
                            bootstrapContext = bootstrapContext ?: appContext
                            startBootstrapSessionTimeout(
                                appContext,
                                forceNewDeadline = bootstrapDeadlineMs <= System.currentTimeMillis(),
                            )
                        }
                        _vpnState.value = VpnState.CONNECTED
                        markLocalDeviceOnline()
                        onVpnTunnelReady()
                        updateBootstrapReadyFlag()
                        if (!WdttTunnelManager.isBootstrapMode()) {
                            TelegramPathWarmup.schedule(viewModelScope)
                        }
                    }
                } else if (
                    _vpnState.value == VpnState.CONNECTED &&
                    !WdttTunnelManager.running.value &&
                    WdttTunnelManager.activeWorkers.value < 1
                ) {
                    TelegramPathWarmup.cancel()
                    // Туннель умер сам: при выключении с тумблера состояние уже DISCONNECTING.
                    reportReachabilityFailure("туннель оборван без запроса на отключение")
                    _vpnState.value = VpnState.DISCONNECTED
                    backendSyncCompleted = false
                    repo.clearTunnelApiBase()
                    markLocalDeviceOffline()
                }
            }
        }
        viewModelScope.launch {
            WdttTunnelManager.activeWorkers.collect {
                if (logoutTransitionActive) return@collect
                if (promoBootstrapHeld) return@collect
                if (
                    bootstrapRequiresActiveWorkers() &&
                    bootstrapVpnMode &&
                    WdttTunnelManager.isBootstrapMode()
                ) {
                    if (
                        it >= 1 &&
                        WdttTunnelManager.tunnelReady.value &&
                        _vpnState.value == VpnState.CONNECTING
                    ) {
                        _vpnState.value = VpnState.CONNECTED
                        onVpnTunnelReady()
                        bootstrapContext?.let { ctx ->
                            startBootstrapSessionTimeout(
                                ctx,
                                forceNewDeadline = bootstrapDeadlineMs <= System.currentTimeMillis(),
                            )
                        }
                    }
                    updateBootstrapReadyFlag()
                }
            }
        }
        viewModelScope.launch {
            OlcrtcTunnelManager.tunnelReady.collect { ready ->
                if (!repo.isOlcrtcBypass()) return@collect
                if (ready) {
                    if (_vpnState.value == VpnState.DISCONNECTING) return@collect
                    DebugLog.i("MainViewModel", "olcrtc tunnel ready")
                    _vpnState.value = VpnState.CONNECTED
                    markLocalDeviceOnline()
                    onVpnTunnelReady()
                    // olcrtc: API на публичном nip.io, не 10.66.66.1
                    repo.clearTunnelApiBase()
                    startOlcrtcHeartbeatLoop()
                    return@collect
                }
                // Peer closed / network recover: сервис ещё жив → CONNECTING, иначе DISCONNECTED.
                when (_vpnState.value) {
                    VpnState.CONNECTED -> {
                        if (SilentVpnService.isRunning) {
                            DebugLog.w("MainViewModel", "olcrtc ready=false — reconnecting")
                            _vpnState.value = VpnState.CONNECTING
                            WdttTunnelManager.logUi(
                                "olcrtc_ui",
                                "туннель оборван — переподключение…",
                                2,
                            )
                        } else {
                            leaveOlcrtcSessionAndStopHeartbeat()
                            _vpnState.value = VpnState.DISCONNECTED
                        }
                    }
                    else -> Unit
                }
            }
        }
    }

    private suspend fun refreshSession() {
        loadTheme()
        restoreCachedProfileToUi()
        repo.mergeSavedHashesIntoCachedConfig()
        if (SilentVpnService.isRunning && VpnSessionState.isActive()) {
            if (_profile.value == null) {
                fetchProfileNow(force = true)
            }
            ensureVpnConfigRestored(appContext)
            return
        }
        fetchProfileNow(force = _profile.value == null)
        if (!SilentVpnService.isRunning) {
            syncServerHashes(preferPublicOnly = true)
        }
        // WG-конфиг и подписка на LTE — prefetchConnectConfigAtLaunch на splash,
        // не второй bootstrap (он мигал тумблер при включении VPN).
    }

    /**
     * После OTA кеш WG мог быть сброшен — восстанавливаем через bootstrap по сохранённому хешу,
     * чтобы connect работал на мобильном интернете без Wi‑Fi.
     */
    private suspend fun ensureVpnConfigRestored(context: Context): Boolean {
        val cached = loadCachedVpnConfig()
        if (cached != null && isConfigConnectable(cached) && cachedConfigMatchesPreferred(cached)) {
            repo.mergeSavedHashesIntoCachedConfig()
            return true
        }
        if (!repo.isLoggedIn() || !repo.hasMainVpnServerHashes()) return false
        if (silentBootstrapSync || bootstrapVpnMode) return false
        if (SilentVpnService.isRunning || WdttTunnelManager.running.value) return false

        val bootHash = repo.mainVpnServerHashes().firstOrNull() ?: return false
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull() ?: return false

        silentBootstrapSync = true
        val prevBootstrap = bootstrapVpnMode
        try {
            var config = runCatching {
                val res = repo.getApi().bootstrapConfig(BootstrapConfigRequest(bootHash, repo.getApiDeviceType(), fp))
                if (res.isSuccessful) bootstrapLaunchConfig(res.body()!!) else null
            }.getOrNull()
            if (config == null || config.vk_hashes.isEmpty()) {
                config = bootstrapLaunchConfig(BootstrapVpnConfig.build(bootHash, fp))
            }
            if (config.vk_hashes.isEmpty()) return false
            DebugLog.i("MainViewModel", "restore VPN config via saved hash bootstrap")
            bootstrapVpnMode = true
            launchVpnService(context.applicationContext, config, forceBootstrap = true)
            repeat(75) {
                delay(200)
                if (WdttTunnelManager.tunnelReady.value) {
                    withBootstrapBackendApi { applyRefreshVpnConfigDirect(fp) }
                    val restored = loadCachedVpnConfig()
                    return restored != null && isConfigConnectable(restored) &&
                        cachedConfigMatchesPreferred(restored)
                }
            }
            return false
        } catch (e: Exception) {
            DebugLog.w("MainViewModel", "ensureVpnConfigRestored: ${e.message}")
            return false
        } finally {
            stopVpnLocally(context.applicationContext)
            repo.clearTunnelApiBase()
            bootstrapVpnMode = prevBootstrap
            silentBootstrapSync = false
        }
    }

    /** Профиль и хеши через bootstrap-туннель до отключения временного VPN. */
    private suspend fun syncLoginDataViaBootstrapTunnel(registerIfNeeded: Boolean = true): Boolean {
        if (!WdttTunnelManager.tunnelReady.value) return false
        val tunnel = WdttTunnelManager.tunnelApiBase()
        repo.useApiBase(tunnel)
        runCatching {
            val fp = repo.getDeviceFingerprint()
            var cfg = runCatching {
                val res = repo.getApi().getConfig(fp, repo.getPreferredServer())
                if (res.isSuccessful) res.body() else null
            }.getOrNull()
            if (cfg == null && registerIfNeeded) {
                val reg = repo.getApi().registerDevice(
                    DeviceRegisterRequest(
                        repo.getDeviceDisplayName(),
                        repo.getApiDeviceType(),
                        fp,
                        null,
                        repo.getBootstrapHash(),
                        repo.getPreferredServer(),
                    ),
                )
                if (reg.isSuccessful) cfg = reg.body()
            }
            if (cfg != null) {
                repo.saveSessionDeviceId(cfg.device_id)
                _sessionDeviceId.value = cfg.device_id
                repo.cacheVpnConfig(Gson().toJson(cfg))
                DebugLog.i("MainViewModel", "login cache device=${cfg.device_id.take(8)} hashes=${cfg.vk_hashes.size}")
                // Вход начинает новую сессию: конфиги остальных серверов, полученные
                // до входа, к ней не относятся. Пока временный туннель ещё работает,
                // получаем и сохраняем конфиги всех слотов заново — иначе смена
                // сервера на главном экране уйдёт в закрытый публичный API.
                runCatching {
                    prefetchAllServerSlotsAtLaunch(fp)
                }.onFailure { e ->
                    DebugLog.w("MainViewModel", "login slot configs: ${e.message}")
                }
            }
        }.onFailure { e ->
            DebugLog.w("MainViewModel", "login config sync: ${e.message}")
        }
        val items = runCatching {
            repo.fetchAndSaveHashItemsViaTunnel().getOrDefault(emptyList())
        }.getOrElse {
            DebugLog.w("MainViewModel", "login hash sync: ${it.message}")
            repo.getSavedHashItems()
        }
        clearBootstrapIfServerHashesReady(items)
        repo.mergeSavedHashesIntoCachedConfig()
        clearBootstrapHashAfterLogin()
        // olcrtc: оба слота (Telemost+WB) пока bootstrap-туннель жив — как 1.0.160 dual-cache.
        runCatching {
            repo.ensureBootstrapTunnelApi()
            val (tm, wb) = repo.prefetchOlcrtcBothProviders()
            DebugLog.i(
                "MainViewModel",
                "login olcrtc-config both tm=$tm wb=$wb selected=${repo.getOlcrtcProvider()}",
            )
        }.onFailure { e ->
            DebugLog.w("MainViewModel", "login olcrtc-config: ${e.message}")
        }
        // ВАЖНО: тянем профиль напрямую по tunnel-base, пока активен API-overlay.
        // fetchProfileNow() здесь нельзя — он сразу выходит при isApiOverlayActive()==true,
        // поэтому профиль не грузился, и пользователь видел «Включите главный тумблер».
        return tryFetchProfileOnBase(tunnel) || _profile.value != null
    }

    /** Главный экран только после входа; bootstrap/pre-login остаётся на LOGIN. */
    private fun isMainVpnSessionForUi(): Boolean {
        if (!repo.isLoggedIn() || bootstrapVpnMode) return false
        // Залипший WDTT bootstrap-флаг после входа не должен кидать на LOGIN при olcrtc.
        if (WdttTunnelManager.isBootstrapMode() && !repo.isOlcrtcBypass()) return false
        if (WdttTunnelManager.isBootstrapMode() && repo.isOlcrtcBypass()) {
            WdttTunnelManager.clearStaleSession()
        }
        return true
    }

    private fun restoreVpnUiAfterForeground() {
        if (_vpnState.value != VpnState.CONNECTED) {
            _vpnState.value = VpnState.CONNECTED
        }
        restoreCachedProfileToUi()
        restoreCachedThemeToUi()
    }

    fun onReturnedToApp() {
        if (!repo.isLoggedIn()) {
            reconcileLoginBootstrapSession(appContext)
        }
        if (SilentVpnService.isRunning && VpnSessionState.isActive()) {
            routeVpnSessionUi()
            return
        }
        syncSessionOnResume()
    }

    fun onAppResumed() {
        if (!repo.isLoggedIn()) {
            reconcileLoginBootstrapSession(appContext)
        } else if (bootstrapVpnMode && !paymentBootstrapHeld && _vpnState.value == VpnState.CONNECTED) {
            restartBootstrapTimerIfNeeded()
        }
        if (SilentVpnService.isRunning && VpnSessionState.isActive()) {
            routeVpnSessionUi()
            return
        }
        restorePaymentBootstrapIfNeeded()
        syncSessionOnResume()
    }

    /** Залогиненный пользователь + bootstrap оплаты — остаёмся на главном, не на входе. */
    private fun routeVpnSessionUi() {
        if (!repo.isLoggedIn()) {
            _screen.value = AppScreen.LOGIN
            restoreVpnUiAfterForeground()
            return
        }
        _screen.value = AppScreen.MAIN
        restorePaymentBootstrapIfNeeded()
        if (isMainVpnSessionForUi()) {
            restoreVpnUiAfterForeground()
        }
    }

    private fun requestOpenSubscription() {
        _openSubscriptionMenu.value = true
        refreshShopPlans()
    }

    fun refreshShopPlans() {
        viewModelScope.launch {
            runCatching {
                val res = repo.getApi().getPlans()
                if (!res.isSuccessful) return@runCatching
                val mapped = res.body().orEmpty().mapNotNull { row ->
                    val id = (row["id"] as? String)?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    val name = (row["name"] as? String)?.takeIf { it.isNotBlank() } ?: id
                    val priceNum = when (val p = row["price"]) {
                        is Number -> p.toDouble()
                        is String -> p.toDoubleOrNull()
                        else -> null
                    } ?: return@mapNotNull null
                    val devices = when (val d = row["devices"]) {
                        is Number -> d.toInt()
                        is String -> d.toIntOrNull()
                        else -> null
                    } ?: when {
                        id.endsWith("_5") -> 5
                        else -> 3
                    }
                    val label = if (priceNum == priceNum.toLong().toDouble()) {
                        "${priceNum.toLong()} ₽"
                    } else {
                        String.format("%.2f ₽", priceNum)
                    }
                    ShopPlanUi(id, name, label, devices)
                }
                if (mapped.isNotEmpty()) _shopPlans.value = mapped
            }.onFailure {
                DebugLog.w("MainViewModel", "shop plans: ${it.message}")
            }
            runCatching {
                val res = repo.getApi().getPaymentProvider()
                val name = res.body()?.provider
                _paymentProvider.value = if (res.isSuccessful && name == "rollypay") "rollypay" else "yumoney"
            }.onFailure {
                _paymentProvider.value = "yumoney"
            }
        }
    }

    fun consumeOpenSubscriptionMenu() {
        _openSubscriptionMenu.value = false
    }

    private fun isPaymentConfirmationPending(): Boolean =
        paymentBootstrapHeld ||
            _paymentState.value == PaymentUiState.WAITING ||
            repo.getPendingPaymentLabel().isNotBlank()

    private fun isPaidSubscriptionConfirmed(): Boolean {
        val p = _profile.value ?: return false
        return p.is_admin || p.subscription.is_active
    }

    private fun isPaymentBootstrapTunnelUp(): Boolean =
        WdttTunnelManager.isBootstrapMode() &&
            SilentVpnService.isRunning &&
            WdttTunnelManager.tunnelReady.value &&
            WdttTunnelManager.lastParams()?.let { it.payment && !it.paymentApiOnly } == true

    private fun holdPaymentBootstrapIfRunning() {
        paymentBootstrapHeld = true
        bootstrapVpnMode = true
        bootstrapContext = appContext
        repo.ensureBootstrapTunnelApi()
    }

    private fun isAppForeground(): Boolean = MainActivity.isForeground

    /** Успех в UI. Временный VPN пока не трогаем — YuMoney ещё грузит success-page. */
    private fun markPaymentConfirmedUi() {
        _paymentState.value = PaymentUiState.COMPLETED
        _vpnError.value = null
        pendingConnectAfterSubscriptionRefresh = false
    }

    /**
     * Гасим временный VPN только в приложении.
     * После SMS webhook приходит раньше страницы «Вернуться» — если выключить туннель
     * в браузере, на LTE будет белый экран вместо success-page.
     */
    private fun releasePaymentBootstrapAfterReturn() {
        if (_paymentState.value != PaymentUiState.COMPLETED) return
        if (paymentCleanupJob?.isActive == true) return
        paymentPollJob?.cancel()
        paymentPollJob = null
        markPaymentConfirmedUi()
        repo.clearPendingPaymentLabel()
        val previousCleanup = paymentCleanupJob
        paymentCleanupJob = viewModelScope.launch {
            previousCleanup?.join()
            paymentBootstrapMutex.withLock {
                prefetchMainConfigBeforePaymentTeardown()
                finishPaymentInternetLocked()
            }
            // 19–21: после оплаты VPN сразу рабочий. Не оставляем пользователя без туннеля.
            if (_paymentState.value == PaymentUiState.COMPLETED && isPaidSubscriptionConfirmed() &&
                _vpnState.value != VpnState.CONNECTED &&
                _vpnState.value != VpnState.CONNECTING
            ) {
                connect(appContext)
            }
        }
    }

    private fun paymentRouteIdentity(plan: String): String = listOf(
        repo.getAccessToken(), plan, paymentRouteEpoch,
        com.silent.vpn.vpn.VpnNetworkHelper.findUnderlyingNetwork(appContext)?.networkHandle,
        com.silent.vpn.vpn.VpnNetworkHelper.getSilentVpnNetwork(appContext)?.networkHandle,
        WdttTunnelManager.paymentConnectionId(), System.identityHashCode(WdttTunnelManager.lastParams()),
        com.silent.vpn.data.RussianServices.changes.value, repo.isSitesWhitelist(), repo.getBypassRoutesRaw().hashCode(),
    ).joinToString("|")

    private suspend fun fetchPaymentPreview(api: com.silent.vpn.data.SilentApi, plan: String): com.silent.vpn.data.PaymentPreview {
        val response = api.previewPayment(com.silent.vpn.data.PaymentInitRequest(plan))
        if (!response.isSuccessful) {
            val message = parseError(response.errorBody()?.string() ?: "") ?: "Ошибка расчёта"
            if (response.code() in listOf(400, 401, 402, 403, 422)) throw com.silent.vpn.policy.PaymentApiRejection(message)
            error(message)
        }
        return response.body() ?: error("Не удалось получить расчёт")
    }

    private suspend fun mainPaymentApiBase(): String? {
        if (paymentBootstrapHeld || WdttTunnelManager.isBootstrapMode()) return null
        return withContext(Dispatchers.IO) {
            val main = repo.isMainVpnTunnelUp()
            val nativeMain = com.silent.vpn.vpn.BrowserScopedTunnel.isRunning()
            val splitBrowserRoute = main && nativeMain && (
                com.silent.vpn.data.RussianServices.enabled(appContext) ||
                    repo.isSitesWhitelist() || repo.getBypassRoutesRaw().isNotBlank() ||
                    com.silent.vpn.util.PaymentBrowser.checkoutPackage(appContext)?.let {
                        com.silent.vpn.vpn.BrowserScopedTunnel.hasFullBrowserPath(it)
                    } != true
                )
            com.silent.vpn.vpn.BrowserScopedTunnel.OTA_BASE_URL.takeIf {
                com.silent.vpn.policy.PaymentTunnelPolicy.canReuseBrowserPath(main, nativeMain, splitBrowserRoute)
            }
        }
    }

    /** Checkout loads other origins after the landing page. Reserve one full browser route. */
    private suspend fun preparePaymentRoute(plan: String): com.silent.vpn.policy.PreparedPaymentRoute<
        com.silent.vpn.data.SilentApi, com.silent.vpn.data.PaymentPreview, String> {
        val epoch = paymentRouteEpoch
        return paymentReservation.prepare(
            identity = { paymentRouteIdentity(plan) },
            stillOwned = { epoch == paymentRouteEpoch && repo.isLoggedIn() },
            currentBases = if (BuildConfig.PAYMENT_RELAY) emptyList() else listOfNotNull(mainPaymentApiBase()),
            siteAvailable = { com.silent.vpn.vpn.PaymentInternetProbe.check(appContext, com.silent.vpn.vpn.PaymentHttpsProbe.siteFor(_paymentProvider.value)) },
            api = { repo.paymentApi(it) },
            preview = { api -> kotlinx.coroutines.withTimeoutOrNull(5_000) { fetchPaymentPreview(api, plan) } },
            temporary = {
                paymentPlan = plan
                paymentRoutePreview = null
                if (!ensurePaymentBootstrapHeld(appContext, force = true, verify = true)) {
                    error("Не удалось включить временный интернет для оплаты. Повторите.")
                }
                val api = checkNotNull(paymentApi) { "VPN для оплаты не подтвердил готовность" }
                api to (paymentRoutePreview ?: fetchPaymentPreview(api, plan))
            },
        ).also {
            paymentApi = it.api
            DebugLog.i("MainViewModel", when {
                BuildConfig.PAYMENT_RELAY -> "Оплата: API платёжного сервера через временный VPN"
                paymentBootstrapHeld -> "Оплата: браузер и API через временный VPN"
                else -> "Оплата: браузер и API через основной VPN"
            })
        }
    }

    private suspend fun needsPaymentInternetBridge(): Boolean =
        BuildConfig.PAYMENT_RELAY || mainPaymentApiBase() == null

    private fun paymentBootstrapApi(): com.silent.vpn.data.SilentApi {
        if (!BuildConfig.PAYMENT_RELAY) return repo.paymentApi(WdttTunnelManager.tunnelApiBase())
        check(isPaymentBootstrapTunnelUp()) { "Временный VPN для оплаты недоступен" }
        val network = checkNotNull(VpnNetworkHelper.findOurVpnNetwork(appContext)) { "Сеть VPN для оплаты недоступна" }
        return repo.paymentRelayApi(network)
    }

    /** Пока жив payment-bootstrap — скачать WG выбранного слота, чтобы первый тумблер не был пустым. */
    private suspend fun prefetchMainConfigBeforePaymentTeardown() {
        if (!isPaidSubscriptionConfirmed()) return
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull() ?: return
        if (isPaymentBootstrapTunnelUp()) {
            repo.ensureBootstrapTunnelApi()
        } else if (!repo.isMainVpnTunnelUp()) {
            return
        }
        runCatching {
            val res = repo.getApi().getConfig(fp, repo.getPreferredServer())
            val candidate = res.body()?.takeIf { res.isSuccessful } ?: return
            if (isConfigConnectable(candidate) && cachedConfigMatchesPreferred(candidate)) {
                repo.cacheVpnConfig(Gson().toJson(candidate))
                rememberPrefetch(ConnectFetchResult(candidate, null, false))
                DebugLog.i(
                    "MainViewModel",
                    "payment prefetch slot=${candidate.selected_server} ip=${candidate.server_ip}",
                )
            }
        }.onFailure {
            DebugLog.w("MainViewModel", "payment prefetch: ${it.message}")
        }
    }

    /** YuMoney «вернуться на сайт» → silentvpn://payment */
    fun onPaymentReturnedFromBrowser() {
        if (repo.isLoggedIn()) {
            _screen.value = AppScreen.MAIN
        }
        requestOpenSubscription()
        viewModelScope.launch {
            if (_paymentState.value == PaymentUiState.COMPLETED) {
                releasePaymentBootstrapAfterReturn()
                return@launch
            }
            if (isPaymentBootstrapTunnelUp()) {
                holdPaymentBootstrapIfRunning()
            } else if (isPaymentConfirmationPending() && needsPaymentInternetBridge()) {
                ensurePaymentBootstrapHeld(appContext)
            }
            val label = repo.getPendingPaymentLabel()
            if (label.isNotBlank() &&
                _paymentState.value != PaymentUiState.WAITING &&
                _paymentState.value != PaymentUiState.COMPLETED
            ) {
                startPaymentPoll(label)
            }
        }
    }

    private fun restorePaymentBootstrapIfNeeded() {
        if (!repo.isLoggedIn()) return
        if (_paymentState.value == PaymentUiState.COMPLETED && isAppForeground()) {
            releasePaymentBootstrapAfterReturn()
            return
        }
        val pending = repo.getPendingPaymentLabel()
        val waiting = _paymentState.value == PaymentUiState.WAITING || pending.isNotBlank()
        if (waiting) {
            requestOpenSubscription()
            if (isPaymentBootstrapTunnelUp()) {
                holdPaymentBootstrapIfRunning()
            } else {
                viewModelScope.launch { if (needsPaymentInternetBridge()) ensurePaymentBootstrapHeld(appContext) }
            }
            if (
                pending.isNotBlank() &&
                (_paymentState.value == PaymentUiState.IDLE || _paymentState.value == PaymentUiState.TIMEOUT)
            ) {
                startPaymentPoll(pending)
            }
            return
        }
        if (paymentBootstrapHeld && isPaymentBootstrapTunnelUp()) {
            requestOpenSubscription()
            return
        }
        if (!paymentBootstrapHeld && paymentMainHandoff.hasMainToRestore) {
            val previousCleanup = paymentCleanupJob
            paymentCleanupJob = viewModelScope.launch {
                previousCleanup?.join()
                finishPaymentInternet()
            }
            return
        }
        val bootUp = WdttTunnelManager.isBootstrapMode() && SilentVpnService.isRunning
        if (bootUp && pending.isBlank() && !paymentBootstrapHeld) {
            DebugLog.i("MainViewModel", "leftover bootstrap while logged in — stop, keep session")
            bootstrapVpnMode = false
            stopVpnLocally(appContext)
            repo.clearTunnelApiBase()
        }
    }

    /** На LTE до initial sync не показываем устаревшую подписку из кеша. */
    private fun shouldDeferProfileUntilSync(): Boolean =
        repo.isOnMobileData() &&
            SilentRepository.APP_EXCLUDED_FROM_VPN &&
            !VpnSessionState.tunnelDataSyncCompleted &&
            (VpnSessionState.initialOverlaySyncActive ||
                _vpnState.value == VpnState.CONNECTING ||
                (_vpnState.value == VpnState.CONNECTED && SilentVpnService.isRunning))

    private fun restoreCachedProfileToUi() {
        if (shouldDeferProfileUntilSync()) return
        repo.getCachedProfile()?.let { cached ->
            if (_profile.value == null) {
                _profile.value = cached
            }
        }
    }

    private fun applyCachedProfileAfterSync() {
        if (awaitingGetconfAccess) {
            DebugLog.i("MainViewModel", "skip cache profile — waiting GETCONF")
            return
        }
        val cached = repo.getCachedProfile() ?: return
        if (shouldIgnoreInactiveAfterGetconf(cached)) {
            DebugLog.i("MainViewModel", "skip unpaid cache — GETCONF already granted")
            return
        }
        applyServerProfile(cached, force = true)
    }

    private fun restoreCachedThemeToUi(refreshFromSync: Boolean = false) {
        repo.getCachedTheme()?.let { cached ->
            if (refreshFromSync || _theme.value == null) _theme.value = cached
        }
    }

    private fun syncVpnStateFromSystem() {
        SessionTrace.enter("MainViewModel.syncVpnStateFromSystem")
        VpnServiceTracker.reconcileStaleSession(appContext)
        when {
            VpnSessionState.isActive() -> {
                restoreCachedProfileToUi()
                restoreCachedThemeToUi()
                if (repo.isLoggedIn() && !isMainVpnSessionForUi()) {
                    _screen.value = AppScreen.MAIN
                    restorePaymentBootstrapIfNeeded()
                } else if (!isMainVpnSessionForUi()) {
                    _vpnState.value = VpnState.CONNECTED
                    _screen.value = AppScreen.LOGIN
                } else {
                    _vpnState.value = VpnState.CONNECTED
                }
            }
            SilentVpnService.isRunning -> {
                if (repo.isLoggedIn() && !isMainVpnSessionForUi()) {
                    SessionTrace.mark("MainViewModel.syncVpnStateFromSystem", "logged-in bootstrap — stay MAIN")
                    _screen.value = AppScreen.MAIN
                    restorePaymentBootstrapIfNeeded()
                } else if (isMainVpnSessionForUi()) {
                    _vpnState.value = VpnState.CONNECTED
                    SessionTrace.mark("MainViewModel.syncVpnStateFromSystem", "CONNECTED attach")
                    attachExistingSession()
                } else {
                    _vpnState.value = VpnState.CONNECTED
                    SessionTrace.mark("MainViewModel.syncVpnStateFromSystem", "bootstrap attach")
                    _screen.value = AppScreen.LOGIN
                    reconcileLoginBootstrapSession(appContext)
                }
            }
            else -> {
                _vpnState.value = VpnState.DISCONNECTED
                SessionTrace.mark("MainViewModel.syncVpnStateFromSystem", "DISCONNECTED")
            }
        }
        SessionTrace.exit("MainViewModel.syncVpnStateFromSystem")
    }

    /** Подключиться к уже работающему туннелю (плитка QS / resume). */
    private fun attachExistingSession() {
        if (_vpnState.value == VpnState.DISCONNECTING) return
        onVpnTunnelReady(initialConnect = false)
        restoreCachedProfileToUi()
    }

    private fun syncSessionOnResume() {
        SessionTrace.enter("MainViewModel.syncSessionOnResume")
        if (!repo.isLoggedIn()) {
            reconcileLoginBootstrapSession(appContext)
            SessionTrace.exit("MainViewModel.syncSessionOnResume", "not logged in")
            return
        }
        _screen.value = AppScreen.MAIN
        _authLoading.value = false
        restoreCachedProfileToUi()
        syncVpnStateFromSystem()
        resumeProfileJob?.cancel()
        resumeProfileJob = viewModelScope.launch {
            if (repo.isLoggedIn() && !VpnSessionState.isBusy()) {
                val refreshOnResume = !repo.isOnMobileData() || _profile.value == null
                if (refreshOnResume) {
                    runCatching {
                        if (bootstrapVpnMode && SilentVpnService.isRunning) {
                            withBootstrapBackendApi { fetchProfileNow(force = true) }
                            if (_paymentState.value == PaymentUiState.COMPLETED && isAppForeground()) {
                                releasePaymentBootstrapAfterReturn()
                            } else if (_profile.value != null && !isPaymentConfirmationPending()) {
                                disconnectBootstrapVpn(appContext)
                            }
                        } else if (!repo.isOnMobileData()) {
                            refreshWifiSubscriptionProfile()
                        } else {
                            fetchProfileNow(force = true)
                        }
                    }.onFailure { e ->
                        DebugLog.w("MainViewModel", "resume profile fetch: ${e.message}")
                    }
                }
            }
            restoreCachedProfileToUi()
            if (SilentVpnService.isRunning && VpnSessionState.isActive()) {
                if (_vpnState.value != VpnState.CONNECTED) {
                    _vpnState.value = VpnState.CONNECTED
                }
                // Без overlay-обновления при resume — данные из кеша; свежие приходят при connect.
            }
        }
        SessionTrace.exit("MainViewModel.syncSessionOnResume", "vpn=${_vpnState.value}")
    }

    /**
     * Краткий bootstrap-туннель для API на LTE (белые списки): профиль, хеши, WG-config.
     * На старте приложения (splash) и по действию пользователя; не фоновый poll.
     */
    private suspend fun runEphemeralApiBootstrap(
        context: Context,
        force: Boolean = false,
        forLaunch: Boolean = false,
        apiBlock: (suspend () -> Boolean)? = null,
    ): Boolean {
        if (!repo.isLoggedIn() || !isHashReady()) return false
        if (silentBootstrapSync || bootstrapVpnMode) return false
        if (repo.isMainVpnTunnelUp()) return false
        if (_vpnState.value == VpnState.CONNECTED) return false
        // CONNECTING без main VPN — тумблер ждёт стартовый prefetch. Ephemeral старта должен дописать WG-кеш.
        if (
            _vpnState.value == VpnState.CONNECTING &&
            SilentVpnService.isRunning &&
            !WdttTunnelManager.isBootstrapMode()
        ) {
            return false
        }
        if (!repo.mayRunEphemeralSync(force)) {
            DebugLog.i("MainViewModel", "ephemeral sync throttled")
            return false
        }
        // Splash: bootstrap всегда. Вне splash overlay не нужен, если Улей :443 сам отвечает.
        // Сота :9100 в пробе theme не считается «Улей жив» — иначе тумблер не поднимает
        // временный VPN и бьёт только в заблокированный nip.io («нет конфига»).
        if (
            apiBlock == null &&
            !forLaunch &&
            !repo.isOnMobileData() &&
            repo.isHiveHttpsReachable(forceProbe = true)
        ) {
            return false
        }

        val boot = HashParser.extract(repo.getBootstrapHash().orEmpty()) ?: return false
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull() ?: return false
        val onMobile = repo.isOnMobileData()
        val maxAttempts = if (forLaunch) EPHEMERAL_LAUNCH_WAIT_ITER else EPHEMERAL_TUNNEL_WAIT_ITER

        silentBootstrapSync = true
        try {
            repo.clearTunnelApiBase()
            // Splash и LTE не ждут публичный bootstrapConfig: туннель должен подняться на анимации.
            var config = if (onMobile || forLaunch) {
                bootstrapLaunchConfig(BootstrapVpnConfig.build(boot, fp))
            } else {
                runCatching {
                    val res = repo.getApi().bootstrapConfig(BootstrapConfigRequest(boot, repo.getApiDeviceType(), fp))
                    if (res.isSuccessful) bootstrapLaunchConfig(res.body()!!) else null
                }.getOrNull()
            }
            if (config == null || config.vk_hashes.isEmpty()) {
                config = bootstrapLaunchConfig(BootstrapVpnConfig.build(boot, fp))
            }
            if (config.vk_hashes.isEmpty()) return false

            DebugLog.i("MainViewModel", "ephemeral API bootstrap start mobile=$onMobile launch=$forLaunch")
            if (forLaunch) setLaunchBootstrapProgress(0.52f)
            launchVpnService(context.applicationContext, config, forceBootstrap = true)
            var apiOk = false
            var attempt = 0
            while (attempt < maxAttempts && !apiOk) {
                if (ephemeralShouldYieldToUser()) {
                    DebugLog.i("MainViewModel", "ephemeral API bootstrap: user took over VPN")
                    break
                }
                delay(if (forLaunch) 200 else 250)
                if (!WdttTunnelManager.tunnelReady.value || !WdttTunnelManager.isBootstrapMode()) {
                    attempt++
                    if (forLaunch && attempt % 8 == 0) {
                        setLaunchBootstrapProgress(0.52f + (attempt.toFloat() / maxAttempts) * 0.28f)
                    }
                    continue
                }
                if (
                    bootstrapRequiresActiveWorkers() &&
                    WdttTunnelManager.activeWorkers.value < 1 &&
                    attempt < 24
                ) {
                    attempt++
                    continue
                }
                // Bootstrap-VPN включает app в туннель (APP_EXCLUDED=false) — без этого HTTP к 10.66.66.1 не идёт.
                if (WdttTunnelManager.isBootstrapMode() && SilentRepository.APP_EXCLUDED_FROM_VPN && attempt < 32) {
                    attempt++
                    continue
                }
                if (attempt == 8 || attempt == 16) delay(if (forLaunch) 400 else 800)
                if (forLaunch) setLaunchBootstrapProgress(0.78f)
                val ok = runCatching {
                    withEphemeralBackendApi {
                        if (apiBlock != null) {
                            apiBlock()
                        } else {
                            val saved = if (forLaunch) prefetchAllServerSlotsAtLaunch(fp) else false
                            val synced = ephemeralAccountSync(fp)
                            if (synced && forLaunch) prefetchAllServerSlotsAtLaunch(fp)
                            synced || saved
                        }
                    }
                }.getOrElse { e ->
                    DebugLog.w("MainViewModel", "ephemeral API attempt failed: ${e.message}")
                    false
                }
                if (ok) {
                    apiOk = true
                    repo.markEphemeralSyncUsed()
                    if (forLaunch) setLaunchBootstrapProgress(0.92f)
                    DebugLog.i("MainViewModel", "ephemeral API bootstrap OK (attempt ${attempt + 1})")
                }
                attempt++
            }
            if (
                forLaunch &&
                ConnectConfigFetchPolicy.fetchConfigsBeforeStoppingBootstrap(
                    tunnelReady = WdttTunnelManager.isBootstrapMode() && WdttTunnelManager.tunnelReady.value,
                    configsAlreadySaved = apiOk,
                )
            ) {
                val saved = runCatching {
                    withEphemeralBackendApi { prefetchAllServerSlotsAtLaunch(fp) }
                }.getOrDefault(false)
                if (saved) apiOk = true
            }
            if (!apiOk) {
                DebugLog.w("MainViewModel", "ephemeral API bootstrap: profile/API not fetched")
            }
            return apiOk
        } catch (e: Exception) {
            DebugLog.w("MainViewModel", "ephemeral API bootstrap: ${e.message}")
            return false
        } finally {
            val userTookOver = ephemeralShouldYieldToUser()
            silentBootstrapSync = false
            val keepForSplash = forLaunch && !userTookOver && !paymentBootstrapHeld
            // A payment can acquire the existing bootstrap while API sync is finishing.
            if (keepForSplash) {
                DebugLog.i("MainViewModel", "launch bootstrap stays up until splash finishes")
            } else if (!userTookOver && !paymentBootstrapHeld && WdttTunnelManager.isBootstrapMode()) {
                stopVpnLocally(context.applicationContext)
                repo.clearTunnelApiBase()
                withContext(Dispatchers.IO) {
                    VpnConnectHelper.ensureCleanSlate(context.applicationContext)
                }
            } else if (!userTookOver) {
                repo.clearTunnelApiBase()
            }
        }
    }

    /**
     * Короткий bootstrap для промокода при живом main VPN.
     * Overlay на main не используем: он рвёт handshake.
     * Android не держит два VpnService — снимаем main, бьём API, сразу поднимаем тот же WG из кеша.
     */
    private suspend fun <T> runPromoShortBootstrap(context: Context, block: suspend () -> T): T {
        return promoBootstrapMutex.withLock {
            val saved = loadCachedVpnConfig()?.takeIf { isConfigConnectable(it) }
                ?: error("failed to connect")
            val ctx = context.applicationContext
            val keepConnected = _vpnState.value == VpnState.CONNECTED || repo.isMainVpnTunnelUp()
            val boot = HashParser.extract(repo.getBootstrapHash().orEmpty())
                ?: error("failed to connect")
            val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull()
                ?: error("failed to connect")
            val bootCfg = bootstrapLaunchConfig(BootstrapVpnConfig.build(boot, fp))
            if (bootCfg.vk_hashes.isEmpty()) error("failed to connect")

            promoBootstrapHeld = true
            val prevBootstrap = bootstrapVpnMode
            var restored = false
            try {
                DebugLog.i("MainViewModel", "promo short bootstrap start")
                if (SilentVpnService.isRunning) {
                    stopVpnLocally(ctx)
                    waitVpnServiceDown()
                }
                bootstrapVpnMode = true
                launchVpnService(ctx, bootCfg, forceBootstrap = true)
                var ready = false
                var attempt = 0
                while (attempt < 48 && !ready) {
                    delay(250)
                    ready = WdttTunnelManager.tunnelReady.value &&
                        WdttTunnelManager.isBootstrapMode() &&
                        (!bootstrapRequiresActiveWorkers() || WdttTunnelManager.activeWorkers.value >= 1)
                    attempt++
                }
                if (!ready) error("failed to connect")
                repo.ensureBootstrapTunnelApi()
                block()
            } finally {
                DebugLog.i("MainViewModel", "promo restore main VPN")
                bootstrapVpnMode = false
                runCatching {
                    if (SilentVpnService.isRunning) {
                        stopVpnLocally(ctx)
                        waitVpnServiceDown()
                    }
                    launchVpnService(ctx, saved, forceBootstrap = false)
                    var attempt = 0
                    while (attempt < 48 && !restored) {
                        delay(250)
                        restored = SilentVpnService.isRunning &&
                            WdttTunnelManager.tunnelReady.value &&
                            !WdttTunnelManager.isBootstrapMode()
                        attempt++
                    }
                }.onFailure { e ->
                    DebugLog.w("MainViewModel", "promo restore failed: ${e.message}")
                }
                promoBootstrapHeld = false
                bootstrapVpnMode = prevBootstrap
                repo.clearTunnelApiBase()
                if (restored) {
                    _vpnState.value = VpnState.CONNECTED
                    _vpnError.value = null
                    DebugLog.i("MainViewModel", "promo main VPN restored")
                } else if (keepConnected) {
                    _vpnState.value = VpnState.DISCONNECTED
                    _vpnError.value = "Переподключите VPN"
                    DebugLog.w("MainViewModel", "promo restore: main VPN did not come back")
                }
            }
        }
    }

    private suspend fun waitVpnServiceDown() {
        repeat(24) {
            if (!SilentVpnService.isRunning && !WdttTunnelManager.running.value) return
            delay(250)
        }
    }

    /** Как подтверждение почты при регистрации: bootstrap VPN остаётся включённым, пока идёт оплата. */
    private suspend fun ensurePaymentBootstrapHeld(context: Context, force: Boolean = false, verify: Boolean = false): Boolean {
        val epoch = paymentRouteEpoch
        return paymentBootstrapMutex.withLock {
            if (epoch != paymentRouteEpoch) return@withLock false
            if (!force && !isPaymentConfirmationPending() && _paymentState.value != PaymentUiState.COMPLETED) {
                return@withLock false
            }
            if (!verify && paymentRoutes.selected != null && isPaymentBootstrapTunnelUp()) return@withLock true
            val routeJob = kotlinx.coroutines.currentCoroutineContext()[Job]
            paymentRouteJob = routeJob
            try {
                if (!force && _paymentState.value == PaymentUiState.COMPLETED) {
                    markPaymentConfirmedUi()
                    if (isAppForeground()) releasePaymentBootstrapAfterReturn()
                    return@withLock true
                }
                val cells = BootstrapOverlayPolicy.cellIpsFromUrls(
                    SilentRepository.BAKED_STANDBY_API_URLS + repo.standbyApiUrlsForOverlay(),
                )
                val candidates = com.silent.vpn.policy.PaymentRouteFailover.candidates(
                    BootstrapVpnConfig.SERVER_HOST, BootstrapVpnConfig.SERVER_PORT, cells,
                ).let { routes ->
                    val main = WdttTunnelManager.lastParams()?.takeUnless { WdttTunnelManager.isBootstrapMode() }
                    if (main == null) routes else routes.sortedBy { it.ip != main.serverIp || it.port != main.serverPort }
                }
                val rollyPayDebug = BuildConfig.DEBUG && (BuildConfig.PAYMENT_RELAY || _paymentProvider.value == "rollypay")
                val network = if (rollyPayDebug) VpnNetworkHelper.findUnderlyingNetwork(context) else null
                val savedExit = network?.let { repo.lastRollyPayExit(it.networkHandle) }
                val preferred = candidates.firstOrNull { "${it.ip}:${it.port}" == savedExit }
                paymentMainHandoff.prepare(
                    mainActive = repo.isMainVpnTunnelUp() ||
                        (SilentVpnService.isRunning && !WdttTunnelManager.isBootstrapMode()),
                    captureMain = { loadCachedVpnConfig()?.takeIf { isConfigConnectable(it) } },
                    startPayment = {
                        paymentRoutes.prepare(candidates,
                            start = { route, reuse -> ensurePaymentBootstrapHeldLocked(context, route, reuse, rollyPayDebug) },
                            probe = {
                                val browserReady = awaitPaymentBrowserRoutes() &&
                                    com.silent.vpn.vpn.PaymentInternetProbe.check(context, com.silent.vpn.vpn.PaymentHttpsProbe.siteFor(_paymentProvider.value))
                                if (!browserReady) false
                                else {
                                    val api = paymentBootstrapApi()
                                    val plan = paymentPlan
                                    if (plan != null) paymentRoutePreview = fetchPaymentPreview(api, plan)
                                    else check(api.getProfile().isSuccessful) { "API оплаты не подтвердился" }
                                    paymentApi = api
                                    val exit = paymentAttemptEndpoint
                                    if (network != null && exit != null && network == VpnNetworkHelper.findUnderlyingNetwork(context)) {
                                        repo.saveRollyPayExit(network.networkHandle, "${exit.ip}:${exit.port}")
                                    }
                                    DebugLog.i("MainViewModel", "Оплата: расчёт подтверждён через ${paymentAttemptEndpoint?.ip}")
                                    true
                                }
                            },
                            stop = { route ->
                                if (paymentAttemptEndpoint == route) {
                                    stopPaymentBootstrap(context)
                                    waitVpnServiceDown()
                                    paymentAttemptEndpoint = null
                                }
                            },
                            preferred = preferred,
                        )
                    },
                )
            } finally {
                if (paymentRouteJob === routeJob) paymentRouteJob = null
            }
        }
    }

    private suspend fun ensurePaymentBootstrapHeldLocked(
        context: Context,
        endpoint: com.silent.vpn.policy.BootstrapOverlayEndpoint,
        reuse: Boolean,
        rollyPayDebug: Boolean,
    ): Boolean {
        if (reuse && paymentAttemptEndpoint == endpoint && isPaymentBootstrapTunnelUp()) {
            holdPaymentBootstrapIfRunning()
            return awaitPaymentApiReady()
        }
        val currentPayment = WdttTunnelManager.lastParams()?.let { it.payment && !it.paymentApiOnly } == true
        if (paymentBootstrapHeld && currentPayment) {
            paymentReservation.clear()
            paymentAttemptEndpoint = endpoint
            if (!WdttTunnelManager.switchPaymentExit(endpoint.ip, endpoint.port, keepBrowserRoutes = rollyPayDebug)) return false
            return awaitPaymentApiReady()
        }
        if (SilentVpnService.isRunning || WdttTunnelManager.running.value) {
            DebugLog.i("MainViewModel", "payment bootstrap: switch to ${endpoint.ip}")
            stopVpnLocally(context)
            waitVpnServiceDown()
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            if (SilentVpnService.isRunning || WdttTunnelManager.running.value) return false
        }
        if (!isHashReady()) return false
        val boot = HashParser.extract(repo.getBootstrapHash().orEmpty()) ?: return false
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull() ?: return false
        val onMobile = repo.isOnMobileData()
        // Оплата на LTE и Wi-Fi: запускаем локальный boot сразу, WG получаем через GETCONF.
        val config = BootstrapVpnConfig.build(boot, fp).copy(server_ip = endpoint.ip, server_port = endpoint.port)
        if (config.vk_hashes.isEmpty()) return false
        val bankIps = if (BuildConfig.DEBUG && !BuildConfig.PAYMENT_ROUTE_PROBE) resolveTBankCheckoutIps() else emptyList()

        paymentBootstrapHeld = true
        paymentAttemptEndpoint = endpoint
        bootstrapVpnMode = true
        bootstrapContext = context.applicationContext
        silentBootstrapSync = false
        repo.clearTunnelApiBase()
        DebugLog.i("MainViewModel", "payment bootstrap start mobile=$onMobile exit=${endpoint.ip}")
        launchVpnService(
            context.applicationContext, config, forceBootstrap = true, forcePayment = true,
            paymentBankIps = bankIps,
        )
        if (awaitPaymentApiReady()) return true
        DebugLog.w("MainViewModel", "payment bootstrap: tunnel API not ready")
        return false
    }

    /** Быстро: иконка VPN + API для initPayment. Маршруты браузера — отдельно перед Chrome. */
    private suspend fun awaitPaymentApiReady(): Boolean {
        repeat(80) { attempt ->
            if (!paymentBootstrapHeld) return false
            if (
                WdttTunnelManager.isBootstrapMode() &&
                WdttTunnelManager.tunnelReady.value
            ) {
                repo.ensureBootstrapTunnelApi()
                DebugLog.i("MainViewModel", "payment API tunnel ready (attempt ${attempt + 1})")
                return true
            }
            delay(100L)
        }
        return false
    }

    private suspend fun awaitPaymentBrowserRoutes(directBankIps: List<String> = emptyList()): Boolean {
        // TURN обычно появляется за секунды; не ждём worker-stats (~10с).
        val maxAttempts = 100 // ~10s @ 100ms
        repeat(maxAttempts) { attempt ->
            if (!paymentBootstrapHeld) return false
            val ready = try {
                WdttTunnelManager.prepareBootstrapInternetForPayment(directBankIps)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DebugLog.w("MainViewModel", "payment routes: ${e.message}")
                false
            }
            if (ready) {
                repo.ensureBootstrapTunnelApi()
                DebugLog.i("MainViewModel", "payment browser ready (attempt ${attempt + 1})")
                return true
            }
            delay(100L)
        }
        return false
    }

    private fun stopPaymentBootstrap(context: Context) {
        if (!paymentBootstrapHeld && !(repo.isLoggedIn() && bootstrapVpnMode && WdttTunnelManager.isBootstrapMode())) {
            paymentBootstrapHeld = false
            return
        }
        DebugLog.i("MainViewModel", "payment bootstrap stop")
        paymentBootstrapHeld = false
        if (repo.isLoggedIn()) {
            bootstrapVpnMode = false
            stopVpnLocally(context)
            repo.clearTunnelApiBase()
        }
    }

    private suspend fun finishPaymentInternetLocked() {
        paymentRoutes.clear()
        paymentReservation.clear()
        paymentApi = null
        paymentRoutePreview = null
        paymentPlan = null
        paymentAttemptEndpoint = null
        paymentMainHandoff.finish(
            stopPayment = {
                val hadBootstrap = paymentBootstrapHeld || isPaymentBootstrapTunnelUp()
                stopPaymentBootstrap(appContext)
                if (hadBootstrap || (paymentMainHandoff.hasMainToRestore && !repo.isMainVpnTunnelUp())) {
                    waitVpnServiceDown()
                }
            },
            restoreMain = restore@{ saved, stillWanted ->
                if (repo.isMainVpnTunnelUp()) return@restore
                if (stillWanted() && repo.isLoggedIn()) {
                    bootstrapVpnMode = false
                    repo.clearTunnelApiBase()
                    _vpnState.value = VpnState.CONNECTING
                    try {
                        launchVpnService(appContext, saved, forceBootstrap = false)
                    } catch (e: Exception) {
                        _vpnState.value = VpnState.DISCONNECTED
                        _vpnError.value = "Переподключите VPN"
                        DebugLog.w("MainViewModel", "payment main restore failed: ${e.message}")
                        return@restore
                    }
                    var restored = false
                    var attempts = 0
                    while (attempts++ < 48 && !restored) {
                        if (!stillWanted()) return@restore
                        restored = repo.isMainVpnTunnelUp()
                        if (restored) break
                        delay(250)
                    }
                    if (stillWanted()) {
                        _vpnState.value = if (restored) VpnState.CONNECTED else VpnState.DISCONNECTED
                        _vpnError.value = if (restored) null else "Переподключите VPN"
                        DebugLog.i("MainViewModel", "payment restore main VPN: $restored")
                    }
                }
            },
        )
    }

    private suspend fun finishPaymentInternet() = withContext(NonCancellable) {
        paymentBootstrapMutex.withLock { finishPaymentInternetLocked() }
    }

    private fun abandonPaymentForManualVpnAction() {
        val hadPayment = paymentBootstrapHeld || paymentMainHandoff.hasMainToRestore ||
            _paymentState.value != PaymentUiState.IDLE || paymentCleanupJob?.isActive == true ||
            _paymentBusyPlan.value != null
        paymentMainHandoff.discard()
        paymentRouteEpoch++
        paymentRoutes.clear()
        paymentReservation.clear()
        paymentApi = null
        paymentRoutePreview = null
        paymentPlan = null
        paymentAttemptEndpoint = null
        paymentBootstrapHeld = false
        paymentRouteJob?.cancel()
        if (hadPayment) {
            paymentInitJob?.cancel()
            _paymentBusyPlan.value = null
            paymentPollJob?.cancel()
            paymentPollJob = null
            repo.clearPendingPaymentLabel()
            _paymentState.value = PaymentUiState.IDLE
        }
    }

    /**
     * Public API (queen :443) часто недоступен с LTE и с «битого» Wi‑Fi → olcrtc-config пустой.
     * Ephemeral VK bootstrap → fetch ТОЛЬКО через 10.66.66.1 → stop (кеш v14 остаётся).
     * Mutex: Apply и connect не отменяют друг друга через silentBootstrapSync.
     */
    suspend fun ensureOlcrtcConfigApi(context: Context, vararg providers: String): Boolean =
        olcrtcConfigEnsureMutex.withLock {
            val want = providers
                .map { com.silent.vpn.policy.OlcrtcSessionPolicy.normalizeProvider(it) }
                .ifEmpty { listOf(repo.getOlcrtcProvider()) }
                .distinct()
            fun allCached(): Boolean = want.all { repo.getCachedOlcrtcConfigForProvider(it) != null }
            if (allCached()) {
                com.silent.vpn.util.OlcrtcDiag.i(
                    com.silent.vpn.util.OlcrtcDiag.CFG,
                    "ensureApi skip — all cached providers=$want",
                )
                return@withLock true
            }
            val bootUp = WdttTunnelManager.isBootstrapMode() && WdttTunnelManager.tunnelReady.value
            val mainUp = repo.isMainVpnTunnelUp()
            if (bootUp || mainUp) {
                var any = false
                for (p in want) {
                    val cfg = runCatching { repo.fetchOlcrtcConfigTunnelOnly(p) }.getOrNull()
                    if (cfg?.providers?.get(p)?.room?.isNotBlank() == true) any = true
                }
                com.silent.vpn.util.OlcrtcDiag.i(
                    com.silent.vpn.util.OlcrtcDiag.CFG,
                    "ensureApi via live tunnel boot=$bootUp main=$mainUp any=$any cached=${allCached()}",
                )
                return@withLock any || allCached()
            }
            // Wi‑Fi: public assign может быть 20–60с (create room). Короче 45с → false miss.
            if (!repo.isOnMobileData()) {
                var any = false
                for (p in want) {
                    if (
                        runCatching {
                            repo.fetchOlcrtcConfig(
                                p,
                                publicConnectSec = 20L,
                                publicReadSec = 75L,
                            )
                        }.getOrNull()?.providers?.get(p)?.room?.isNotBlank() == true
                    ) {
                        any = true
                    }
                }
                if (any || allCached()) {
                    com.silent.vpn.util.OlcrtcDiag.i(
                        com.silent.vpn.util.OlcrtcDiag.CFG,
                        "ensureApi direct public ok any=$any cached=${allCached()}",
                    )
                    return@withLock true
                }
                com.silent.vpn.util.OlcrtcDiag.w(
                    com.silent.vpn.util.OlcrtcDiag.CFG,
                    "WiFi public miss → ephemeral for olcrtc-config providers=$want",
                )
            } else {
                com.silent.vpn.util.OlcrtcDiag.w(
                    com.silent.vpn.util.OlcrtcDiag.CFG,
                    "LTE: ephemeral bootstrap for olcrtc-config providers=$want",
                )
            }
            val ok = runEphemeralApiBootstrap(context, force = true) {
                repo.ensureBootstrapTunnelApi()
                var got = false
                for (p in want) {
                    val cfg = repo.fetchOlcrtcConfigTunnelOnly(p)
                    com.silent.vpn.util.OlcrtcDiag.i(
                        com.silent.vpn.util.OlcrtcDiag.CFG,
                        "ephemeral tunnel-only $p room=${cfg?.providers?.get(p)?.room?.take(28)}",
                    )
                    if (cfg?.providers?.get(p)?.room?.isNotBlank() == true) got = true
                }
                got
            }
            com.silent.vpn.util.OlcrtcDiag.i(
                com.silent.vpn.util.OlcrtcDiag.CFG,
                "ephemeral olcrtc-config ok=$ok mobile=${repo.isOnMobileData()} " +
                    "tm=${repo.getCachedOlcrtcConfigForProvider("telemost") != null} " +
                    "wb=${repo.getCachedOlcrtcConfigForProvider("wbstream") != null}",
            )
            ok || allCached()
        }

    /** Apply: остановить connect, иначе CancellationException рвёт ephemeral mid-flight. */
    fun cancelPendingOlcrtcConnectForApply() {
        connectJob?.cancel(CancellationException("olcrtc-apply"))
        connectJob = null
        if (_vpnState.value == VpnState.CONNECTING) {
            _vpnState.value = VpnState.DISCONNECTED
        }
    }

    /** Профиль/подписка через уже поднятый ephemeral tunnel (без повторного routing). */
    private suspend fun ephemeralAccountSync(fp: String): Boolean {
        val tunnel = WdttTunnelManager.tunnelApiBase()
        if (!tryFetchProfileOnBase(tunnel)) {
            DebugLog.w(
                "MainViewModel",
                "ephemeral profile fetch failed via $tunnel excluded=${SilentRepository.APP_EXCLUDED_FROM_VPN}",
            )
            return false
        }
        runCatching { syncServerHashes() }
        runCatching { applyRefreshVpnConfigDirect(fp) }
        return true
    }

    /** API через ephemeral/bootstrap tunnel — тот же канал, что login/register на LTE. */
    private suspend fun <T> withEphemeralBackendApi(block: suspend () -> T): T {
        if (paymentBootstrapHeld && isPaymentBootstrapTunnelUp()) {
            repo.ensureBootstrapTunnelApi()
            return block()
        }
        awaitTunnelApiReady()
        if (!WdttTunnelManager.isBootstrapMode() || !WdttTunnelManager.tunnelReady.value) {
            error("ephemeral tunnel not ready")
        }
        if (!waitUntilTunnelHttpReady()) {
            error("tunnel api not ready")
        }
        if (!SilentRepository.APP_EXCLUDED_FROM_VPN) {
            repo.ensureBootstrapTunnelApi()
            return block()
        }
        return WdttTunnelManager.withApiOverlay {
            repo.useApiBase(WdttTunnelManager.tunnelApiBase())
            repo.invalidateApiClient()
            block()
        }
    }

    /** tunnelReady ещё не значит, что TCP к 10.66.66.1:8000 уже идёт через WG (первый SYN с LTE таймаутится 12с). */
    private suspend fun waitUntilTunnelHttpReady(): Boolean {
        repeat(15) {
            val ok = runCatching {
                if (SilentRepository.APP_EXCLUDED_FROM_VPN) {
                    WdttTunnelManager.withApiOverlay {
                        repo.probeTunnelGateway()
                    }
                } else {
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        repo.probeTunnelGateway()
                    }
                }
            }.getOrDefault(false)
            if (ok) return true
            delay(400)
        }
        return false
    }

    private suspend fun tryTunnelAccountRefresh(): Boolean {
        if (!repo.isMainVpnTunnelUp()) return false
        return runCatching {
            repo.withUserBackendApi {
                val profileOk = fetchProfileNow(force = true)
                if (profileOk) syncServerHashes()
                profileOk
            }
        }.getOrDefault(false)
    }

    private suspend fun tryPublicAccountRefresh(): Boolean {
        if (repo.isOnMobileData()) return false
        repo.clearTunnelApiBase()
        return runCatching {
            repo.withBackendApi { fetchProfileNow(force = true) }
        }.getOrDefault(false).also { ok ->
            if (ok) syncServerHashes()
        }
    }

    /** Обновить профиль/подписку/хеши: tunnel (VPN ON) → Wi‑Fi public → ephemeral bootstrap (LTE). */
    fun refreshAccountData(force: Boolean = true, onResult: ((Boolean, String?) -> Unit)? = null) {
        viewModelScope.launch {
            val (ok, msg) = refreshAccountDataSuspend(force)
            onResult?.invoke(ok, msg)
        }
    }

    private suspend fun refreshAccountDataSuspend(force: Boolean = true): Pair<Boolean, String?> {
        if (_accountRefreshing.value) return false to null
        _accountRefreshing.value = true
        try {
            val subBefore = _profile.value?.subscription?.is_active
            var ok = false
            val paymentHold = isPaymentConfirmationPending()
            if (paymentHold) {
                if (!isPaymentBootstrapTunnelUp()) {
                    runCatching { ensurePaymentBootstrapHeld(appContext) }
                }
                ok = runCatching {
                    withEphemeralBackendApi { fetchProfileNow(force = true) }
                }.getOrDefault(false)
                if (!ok) {
                    ok = tryPublicAccountRefresh()
                    if (!ok && isPaymentBootstrapTunnelUp()) {
                        repo.ensureBootstrapTunnelApi()
                    }
                }
            } else {
                if (paymentBootstrapHeld || (bootstrapVpnMode && WdttTunnelManager.isBootstrapMode() && repo.isLoggedIn())) {
                    ok = runCatching {
                        withEphemeralBackendApi { fetchProfileNow(force = true) }
                    }.getOrDefault(false)
                }
                if (!ok) ok = tryTunnelAccountRefresh()
                if (!ok) ok = tryPublicAccountRefresh()
                if (!ok) ok = runEphemeralApiBootstrap(appContext, force = force)
            }
            val subAfter = _profile.value?.subscription?.is_active
            val msg = when {
                ok -> {
                    when {
                        subAfter == true ->
                            "Данные обновлены · подписка активна"
                        subAfter == false ->
                            "Данные обновлены · подписка не активна"
                        else -> "Данные обновлены"
                    }
                }
                repo.isMainVpnTunnelUp() ->
                    "Не удалось обновить через VPN-туннель. Подождите несколько секунд и повторите."
                !force && !repo.mayRunEphemeralSync(force = true) -> {
                    val sec = repo.ephemeralSyncCooldownSec()
                    if (sec != null) "Подождите $sec сек. перед повтором." else null
                }
                else ->
                    "Не удалось получить профиль с сервера. Дождитесь подключения служебного туннеля и повторите."
            }
            if (ok && subBefore == subAfter && subBefore != null) {
                DebugLog.i("MainViewModel", "refreshAccountData: subscription unchanged (active=$subAfter)")
            }
            return ok to msg
        } finally {
            _accountRefreshing.value = false
        }
    }

    private suspend fun applyPaidSubscriptionIfReady(plan: String, api: com.silent.vpn.data.SilentApi? = null): Boolean {
        // Called inside the payment-status API block: keep its working overlay/base.
        // fetchProfileNow may skip HTTP while the LTE overlay is active.
        return com.silent.vpn.policy.refreshPaidPaymentProfile(
            fetch = {
                if (api == null) repo.fetchProfileDirect().getOrThrow()
                else {
                    val response = api.getProfile()
                    check(response.isSuccessful) { "Не удалось обновить подписку" }
                    response.body() ?: error("Не удалось обновить подписку")
                }
            },
            isPaid = { p ->
                p.is_admin || (p.subscription.is_active &&
                    p.subscription.plan_type !in listOf("trial", "test") &&
                    (plan.isBlank() || p.subscription.plan_type == plan))
            },
            apply = { p ->
                applyServerProfile(p, force = true)
                p.vk_user_id?.let { repo.saveVkUserId(it) }
            },
        )
    }

    private data class ConnectFetchResult(
        val vpnConfig: VpnConfig?,
        val apiError: String?,
        val accessDenied: Boolean,
    )

    private suspend fun fetchVpnConfigForConnect(
        context: Context,
        fp: String,
        allowEphemeral: Boolean = true,
        forLaunch: Boolean = false,
        preferredServer: String = repo.getPreferredServer(),
        persistToRepoCache: Boolean = true,
    ): ConnectFetchResult {
        val targetSlot = SilentRepository.normalizePreferredServer(preferredServer)
        // Публичный API: Улей, затем соты. Ephemeral на Улей :56000 — только если API молчит.
        val onMobile = repo.isOnMobileData()
        val skipPublic = ConnectConfigFetchPolicy.skipPublicFailover(onMobile, forLaunch)
        repo.clearTunnelApiBase()
        repo.useApiBase(repo.getPublicServerUrl())
        repo.invalidateApiClient()
        lastVpnConfigDenied = false

        var vpnConfig: VpnConfig? = null
        var apiError: String? = null
        var accessDenied = false
        var publicFailed = skipPublic

        if (!skipPublic) {
            when (
                val fetched = repo.fetchVpnConfigViaPublicFailover(
                    fp,
                    repo.getDeviceDisplayName(),
                    repo.getApiDeviceType(),
                    targetSlot,
                )
            ) {
                is SilentRepository.PublicConnectConfig.Denied -> {
                    accessDenied = true
                    lastVpnConfigDenied = true
                    applySubscriptionDeniedFromApi()
                    apiError = parseError(fetched.body ?: "") ?: subscriptionRequiredMessage()
                }
                is SilentRepository.PublicConnectConfig.Ok -> {
                    val candidate = fetched.config
                    if (isConfigConnectable(candidate) && cachedConfigMatchesPreferred(candidate, targetSlot)) {
                        repo.setVpnAccessDenied(false)
                        vpnConfig = candidate
                        repo.saveSessionDeviceId(candidate.device_id)
                        _sessionDeviceId.value = candidate.device_id
                        if (persistToRepoCache) {
                            repo.cacheVpnConfig(Gson().toJson(candidate))
                        }
                        runCatching { repo.getApi().getVpnHashes() }.getOrNull()?.let { hres ->
                            if (hres.isSuccessful && !repo.usesAppManagedHashes()) {
                                vpnConfig = mergeHashesIntoConfig(hres, fp, vpnConfig!!)
                            }
                        }
                    } else {
                        apiError = "Сервер вернул некорректный WireGuard-конфиг. Обновите данные и повторите."
                        publicFailed = true
                    }
                }
                SilentRepository.PublicConnectConfig.Unreachable -> {
                    publicFailed = true
                    apiError = apiError ?: "Сервер недоступен"
                }
            }
            if (vpnConfig == null && !accessDenied) publicFailed = true
            if (forLaunch && vpnConfig != null) setLaunchBootstrapProgress(0.72f)
        } else if (forLaunch) {
            setLaunchBootstrapProgress(0.4f)
        }

        if (!accessDenied && allowEphemeral && vpnConfig == null && publicFailed) {
            if (runEphemeralApiBootstrap(context, force = true, forLaunch = forLaunch)) {
                if (userOwnsMainVpn()) {
                    DebugLog.i("MainViewModel", "ephemeral bootstrap: user took over VPN — keep GETCONF result")
                } else if (lastVpnConfigDenied) {
                    accessDenied = true
                    applySubscriptionDeniedFromApi()
                    apiError = subscriptionRequiredMessage()
                } else {
                    val cached = loadCachedVpnConfig()
                    vpnConfig = cached?.takeIf { isConfigConnectable(it) && cachedConfigMatchesPreferred(it, targetSlot) }
                    if (vpnConfig != null) {
                        repo.setVpnAccessDenied(false)
                        repo.mergeSavedHashesIntoCachedConfig()
                        vpnConfig = loadCachedVpnConfig()?.takeIf {
                            isConfigConnectable(it) && cachedConfigMatchesPreferred(it, targetSlot)
                        }
                    }
                }
            }
        }

        // Повторный поход напрямую после попытки через туннель — ещё один длинный
        // таймаут в закрытой сети. Если туннель был доступен, он уже всё сделал.
        if (vpnConfig == null && !accessDenied && forLaunch && !onMobile) {
            runCatching {
                repo.clearTunnelApiBase()
                repo.useApiBase(repo.getPublicServerUrl())
                repo.invalidateApiClient()
                val cfgRes = repo.getApi().getConfig(fp, targetSlot)
                if (cfgRes.isSuccessful) {
                    val candidate = cfgRes.body()
                    if (candidate != null && isConfigConnectable(candidate) &&
                        cachedConfigMatchesPreferred(candidate, targetSlot)
                    ) {
                        vpnConfig = candidate
                        if (persistToRepoCache) {
                            repo.cacheVpnConfig(Gson().toJson(candidate))
                        }
                    }
                } else if (cfgRes.code() == 402 || cfgRes.code() == 403) {
                    accessDenied = true
                    lastVpnConfigDenied = true
                    applySubscriptionDeniedFromApi()
                    apiError = parseError(cfgRes.errorBody()?.string() ?: "")
                        ?: subscriptionRequiredMessage()
                }
            }.onFailure {
                DebugLog.w("MainViewModel", "launch public fallback: ${it.message}")
            }
        }
        if (vpnConfig == null && !accessDenied && hasVpnAccess() && targetSlot == repo.getPreferredServer()) {
            vpnConfig = loadCachedVpnConfig()?.takeIf { isConfigConnectable(it) && cachedConfigMatchesPreferred(it, targetSlot) }
        }
        if (
            vpnConfig == null &&
            !accessDenied &&
            hasVpnAccess() &&
            repo.hasMainVpnServerHashes() &&
            targetSlot == repo.getPreferredServer()
        ) {
            ensureVpnConfigRestored(context)
            vpnConfig = loadCachedVpnConfig()?.takeIf { isConfigConnectable(it) && cachedConfigMatchesPreferred(it, targetSlot) }
        }

        if (vpnConfig != null) {
            repo.setVpnAccessDenied(false)
            lastVpnConfigDenied = false
            accessDenied = false
        } else if (accessDenied) {
            applySubscriptionDeniedFromApi()
            apiError = apiError ?: subscriptionRequiredMessage()
        }

        return ConnectFetchResult(vpnConfig, apiError, accessDenied)
    }

    private fun warmConnectFetch(slot: String = repo.getPreferredServer()): ConnectFetchResult? {
        val key = SilentRepository.normalizePreferredServer(slot)
        val p = prefetchedConnectBySlot[key] ?: return null
        if (p.accessDenied) return null
        val cfg = p.vpnConfig ?: return null
        if (!isConfigConnectable(cfg) || !cachedConfigMatchesPreferred(cfg, key)) return null
        return p
    }

    private fun rememberPrefetch(result: ConnectFetchResult, slotOverride: String? = null) {
        val slot = SilentRepository.normalizePreferredServer(
            slotOverride
                ?: SilentRepository.slotFromSelectedServer(result.vpnConfig?.selected_server)
                ?: repo.getPreferredServer(),
        )
        if (result.accessDenied || result.vpnConfig == null) {
            prefetchedConnectBySlot.remove(slot)
            return
        }
        prefetchedConnectBySlot[slot] = result
        result.vpnConfig.client_sync?.let { bundle ->
            // WG-ключи уже в cacheVpnConfig. Профиль UI — из живого /me, не из client_sync без даты.
            repo.applyClientSync(bundle.copy(profile = null))
        }
    }

    private fun applySubscriptionDeniedFromApi() {
        restoreCachedProfileToUi()
        markLocalSubscriptionInactive()
        // WG-кеш не трогаем: тумблер поднимает main VPN из кеша.
        prefetchedConnectBySlot.clear()
    }

    private fun rememberWarmConnectFromCache() {
        val cfg = loadCachedVpnConfig()?.takeIf {
            isConfigConnectable(it) && cachedConfigMatchesPreferred(it)
        } ?: loadSlotCachedVpnConfig(repo.getPreferredServer()) ?: return
        rememberPrefetch(ConnectFetchResult(cfg, null, false))
    }

    /**
     * Догрузить server1/2/3 через уже выбранный API (ephemeral-туннель или public),
     * без clearTunnelApiBase и без повторного fetchVpnConfigForConnect — иначе срывается splash-VPN.
     */
    private suspend fun prefetchAllServerSlotsAtLaunch(fp: String): Boolean {
        val current = SilentRepository.normalizePreferredServer(repo.getPreferredServer())
        val cachedKeys = ConnectConfigFetchPolicy.launchConfigSlots().filter { slot ->
            loadSlotCachedVpnConfig(slot) != null ||
                (slot == current && loadCachedVpnConfig()?.let { cachedConfigMatchesPreferred(it, slot) } == true)
        }
        val slots = ConnectConfigFetchPolicy.launchConfigSlots(cachedKeys)
        val viaTunnel = WdttTunnelManager.isBootstrapMode() && WdttTunnelManager.tunnelReady.value
        DebugLog.i(
            "MainViewModel",
            "launch prefetch slots=$slots tunnel=$viaTunnel mobile=${repo.isOnMobileData()}",
        )
        var savedAny = false
        for (slot in slots) {
            val raw = runCatching {
                val res = repo.getApi().getConfig(fp, slot)
                res.body()?.takeIf { res.isSuccessful }
            }.getOrNull()
            val hashes = raw?.let { repo.resolveConnectVkHashes(it.vk_hashes) }.orEmpty()
            val cfg = if (raw != null && hashes.isNotEmpty()) raw.copy(vk_hashes = hashes) else raw
            val connectable = cfg != null && isConfigConnectable(cfg)
            val ipOk = cfg != null && cachedConfigMatchesPreferred(cfg, slot)
            if (
                cfg != null &&
                ConnectConfigFetchPolicy.shouldPersistFetchedConfig(connectable, ipOk)
            ) {
                if (cfg.server_ip.isNotBlank()) {
                    repo.rememberVpnServerIps(
                        listOf(VpnServerInfo(key = slot, public_ip = cfg.server_ip)),
                    )
                }
                if (cfg.device_id.isNotBlank() && !cfg.device_id.startsWith("boot:")) {
                    repo.saveSessionDeviceId(cfg.device_id)
                    _sessionDeviceId.value = cfg.device_id
                }
                repo.commitFetchedVpnConfig(slot, Gson().toJson(cfg), asCurrent = slot == current)
                rememberPrefetch(ConnectFetchResult(cfg, null, false), slotOverride = slot)
                savedAny = true
                DebugLog.i("MainViewModel", "launch prefetch slot=$slot saved ip=${cfg.server_ip}")
            } else {
                val cachedSlot = if (slot == current) {
                    loadCachedVpnConfig()?.takeIf {
                        isConfigConnectable(it) && cachedConfigMatchesPreferred(it, slot)
                    }
                } else {
                    loadSlotCachedVpnConfig(slot)
                }
                if (cachedSlot != null) {
                    rememberPrefetch(ConnectFetchResult(cachedSlot, null, false), slotOverride = slot)
                }
                DebugLog.w("MainViewModel", "launch prefetch slot=$slot miss cache=${cachedSlot != null}")
            }
        }
        return savedAny
    }

    /**
     * Splash ждёт: bootstrap на анимации + /me и WG-кеш всех слотов.
     * Тумблер сюда не ходит.
     */
    suspend fun prefetchConnectConfigAtLaunch(context: Context) {
        connectPrefetchMutex.withLock {
            if (!repo.isLoggedIn()) return
            if (repo.isOlcrtcBypass()) return
            setLaunchBootstrapProgress(0.08f)
            val onMobile = repo.isOnMobileData()
            if (userOwnsMainVpn() && connectableCachedConfig() != null) {
                rememberWarmConnectFromCache()
                val fpOwned = runCatching { repo.getDeviceFingerprint() }.getOrNull()
                if (fpOwned != null) prefetchAllServerSlotsAtLaunch(fpOwned)
                setLaunchBootstrapProgress(1f)
                return
            }
            if (android.net.VpnService.prepare(context) != null) {
                DebugLog.i("MainViewModel", "launch prefetch skip config: no VPN permission")
                if (connectableCachedConfig() != null) rememberWarmConnectFromCache()
                setLaunchBootstrapProgress(1f)
                return
            }
            val fp = runCatching { repo.getDeviceFingerprint() }.getOrElse {
                if (repo.hasSessionFingerprint()) throw it
                repo.startNewSession()
            }
            DebugLog.i(
                "MainViewModel",
                "launch prefetch /vpn/config slot=${repo.getPreferredServer()} mobile=$onMobile",
            )
            setLaunchBootstrapProgress(0.4f)
            val fetch = fetchVpnConfigForConnect(
                context,
                fp,
                allowEphemeral = true,
                forLaunch = true,
            )
            if (fetch.accessDenied) {
                applySubscriptionDeniedFromApi()
                pendingConnectAfterSubscriptionRefresh = true
                _vpnError.value = fetch.apiError ?: subscriptionRequiredMessage()
                setLaunchBootstrapProgress(1f)
                return
            }
            rememberPrefetch(fetch)
            if (fetch.vpnConfig == null) {
                rememberWarmConnectFromCache()
            }
            if (WdttTunnelManager.isBootstrapMode() && WdttTunnelManager.tunnelReady.value) {
                runCatching { withEphemeralBackendApi { prefetchAllServerSlotsAtLaunch(fp) } }
                    .onFailure { e -> DebugLog.w("MainViewModel", "launch slot prefetch: ${e.message}") }
            } else {
                prefetchAllServerSlotsAtLaunch(fp)
            }
            if (userOwnsMainVpn()) {
                DebugLog.i("MainViewModel", "launch prefetch finished after user connect — keep GETCONF")
            }
            setLaunchBootstrapProgress(1f)
        }
    }

    private fun loadSlotCachedVpnConfig(slot: String): VpnConfig? {
        val json = repo.getCachedVpnConfigForSlot(slot) ?: return null
        val parsed = runCatching { Gson().fromJson(json, VpnConfig::class.java) }.getOrNull() ?: return null
        if (!com.silent.vpn.policy.CachedConfigPolicy.usableForSession(
                deviceId = parsed.device_id,
                sessionDeviceId = repo.getSessionDeviceId(),
                bootstrap = false,
                loggedIn = repo.isLoggedIn(),
            )
        ) {
            return null
        }
        return parsed.takeIf { isConfigConnectable(it) && cachedConfigMatchesPreferred(it, slot) }
    }

    private fun connectableCachedConfig(): VpnConfig? =
        warmConnectFetch()?.vpnConfig
            ?: loadCachedVpnConfig()?.takeIf { isConfigConnectable(it) && cachedConfigMatchesPreferred(it) }
            ?: loadSlotCachedVpnConfig(repo.getPreferredServer())

    /**
     * Тумблер не запускает новый bootstrap/overlay.
     * Если стартовый prefetch ещё идёт — даём ему коротко завершиться, затем берём только готовый кеш.
     */
    private suspend fun awaitStartPrefetchForToggleCache() {
        val job = launchPrefetchJob
        if (job != null && job.isActive) {
            // Если кеша под текущий слот нет (часто сразу после «Применить сервера»),
            // короткое ожидание создаёт гонку: prefetch позже гасит bootstrap и
            // пользователь видит краткий OFF/ON системной иконки VPN.
            val hasReadyCache = connectableCachedConfig() != null
            val waitMs = if (hasReadyCache) 2_500L else 12_000L
            DebugLog.i(
                "MainViewModel",
                "toggle: wait launch prefetch finish (${waitMs}ms, cache=$hasReadyCache)",
            )
            withTimeoutOrNull(waitMs) { job.join() }
        }
    }

    /** Public /users/me на старте — живой ответ включает и выключает UI. Сеть недоступна — не трогаем кеш. */
    private suspend fun refreshSubscriptionAtLaunch() {
        repo.clearTunnelApiBase()
        repo.useApiBase(repo.getPublicServerUrl())
        repo.invalidateApiClient()
        val live = repo.fetchProfileLive().getOrNull()
        if (live == null) {
            DebugLog.w("MainViewModel", "launch /me unreachable — keep cache, bootstrap will confirm")
            return
        }
        applyServerProfile(live, force = true)
        DebugLog.i(
            "MainViewModel",
            "launch /me active=${live.subscription.is_active} days=${live.subscription.days_left}",
        )
    }

    fun startLaunchPrefetch(context: Context): Job {
        launchPrefetchJob?.let { if (it.isActive) return it }
        _launchBootstrapProgress.value = 0.04f
        _launchBootstrapActive.value = true
        return viewModelScope.launch {
            try {
                prefetchConnectConfigAtLaunch(context)
            } finally {
                // Только дождаться погасания bootstrap — без второго ensureCleanSlate
                // (он ломал быстрый первый connect тумблера).
                finishLaunchBootstrapTunnel(context)
                setLaunchBootstrapProgress(1f)
                _launchBootstrapActive.value = false
            }
        }.also { launchPrefetchJob = it }
    }

    /** Дождаться prefetch; если ещё не стартовал — стартовать. */
    suspend fun awaitLaunchPrefetch(context: Context, timeoutMs: Long = 18_000L) {
        val job = launchPrefetchJob?.takeIf { it.isActive } ?: startLaunchPrefetch(context)
        withTimeoutOrNull(timeoutMs) { job.join() }
    }

    /** Снять leftover splash-bootstrap до главного экрана / тумблера. */
    private suspend fun finishLaunchBootstrapTunnel(context: Context) {
        // Splash может завершиться уже после открытия оплаты. Туннель теперь принадлежит
        // ожидающему платежу: остановка здесь оборвёт соединения открытого браузера.
        if (isPaymentConfirmationPending()) {
            silentBootstrapSync = false
            DebugLog.i("MainViewModel", "launch bootstrap skip stop: payment owns tunnel")
            return
        }
        if (userOwnsMainVpn()) {
            silentBootstrapSync = false
            DebugLog.i("MainViewModel", "launch bootstrap skip stop: user owns main VPN")
            return
        }
        // Экран входа поднимает свой временный VPN, пока анимация ещё идёт: это
        // не остаток, а его рабочий туннель. Выходим до сброса bootstrapVpnMode —
        // иначе экран входа решит, что туннеля нет, и запустит второй поверх.
        if (!com.silent.vpn.policy.LaunchTunnelPolicy.ownsLoginTunnel(
                loggedIn = repo.isLoggedIn(),
                serviceRunning = SilentVpnService.isRunning || WdttTunnelManager.running.value,
            )
        ) {
            bootstrapVpnMode = false
            val leftoverBoot = com.silent.vpn.policy.LaunchTunnelPolicy.shouldStopLeftover(
                loggedIn = repo.isLoggedIn(),
                paymentOwnsTunnel = isPaymentConfirmationPending(),
                userOwnsMainVpn = userOwnsMainVpn(),
                serviceRunning = SilentVpnService.isRunning,
                bootstrapMode = WdttTunnelManager.isBootstrapMode(),
                mainTunnelUp = repo.isMainVpnTunnelUp(),
            )
            if (leftoverBoot) {
                stopVpnLocally(context.applicationContext)
                repo.clearTunnelApiBase()
                waitVpnServiceDown()
            } else {
                repo.clearTunnelApiBase()
            }
            silentBootstrapSync = false
            DebugLog.i(
                "MainViewModel",
                "launch bootstrap cleared svc=${SilentVpnService.isRunning} bootMode=${WdttTunnelManager.isBootstrapMode()}",
            )
            return
        }
        DebugLog.i("MainViewModel", "launch bootstrap kept: login screen owns the temporary VPN")
    }

    private suspend fun mergeHashesIntoConfig(
        hres: Response<VpnHashesResponse>,
        fp: String,
        vpnConfig: VpnConfig,
    ): VpnConfig {
        if (!hres.isSuccessful) return vpnConfig
        val body = hres.body()
        val hashItems = body?.toHashItems().orEmpty()
        if (hashItems.isNotEmpty()) {
            repo.saveHashItems(hashItems)
            clearBootstrapIfServerHashesReady(hashItems)
        }
        val serverHashes = hashItems.activeServerHashes().map { it.hash }
        if (serverHashes.isEmpty()) return vpnConfig
        var cfg = vpnConfig.copy(vk_hashes = serverHashes.take(HashChannelHelper.MAX_HASHES))
        repo.cacheVpnConfig(Gson().toJson(cfg))
        if (serverHashes.size < HashChannelHelper.MAX_HASHES) {
            runCatching {
                repo.getApi().requestHashRefresh(ConnectRequest(fp, repo.getApiDeviceType()))
            }
        }
        return cfg
    }

    /** Скачать список хешей с сервера; bootstrap убрать только при ≥1 активном серверном хеше. */
    private suspend fun syncServerHashes(preferPublicOnly: Boolean = false): List<HashItemDto> {
        val result = repo.fetchAndSaveHashItems(preferPublicOnly = preferPublicOnly)
        if (result.isFailure) {
            Log.w("MainViewModel", "syncServerHashes: ${result.exceptionOrNull()?.message}")
            return repo.getSavedHashItems()
        }
        val items = result.getOrDefault(emptyList())
        clearBootstrapIfServerHashesReady(items)
        return items
    }

    private var tunnelSyncWatchJob: Job? = null
    private var backendSyncJob: Job? = null
    private var resumeProfileJob: Job? = null
    private var connectJob: Job? = null
    private var disconnectJob: Job? = null
    private var olcrtcHeartbeatJob: Job? = null
    /** Провайдер/room сессии на момент connect — leave не читает prefs после Apply. */
    @Volatile private var olcrtcSessionProvider: String? = null
    @Volatile private var olcrtcSessionRoomDbId: String? = null
    private var logoutJob: Job? = null
    @Volatile private var logoutGeneration = 0
    private var logoutTransitionActive = false
    /** До завершения VpnBackendSync не дергаем overlay из polling. */
    private var backendSyncCompleted: Boolean
        get() = VpnSessionState.backendSyncCompleted
        set(value) { VpnSessionState.backendSyncCompleted = value }

    private fun flushPendingHashFailures() {
        if (pendingHashFailures.isEmpty() || !repo.isLoggedIn()) return
        if (!repo.allowsBackgroundConfigSync()) return
        val batch = mutableListOf<Triple<String, String, String>>()
        while (true) {
            val item = pendingHashFailures.poll() ?: break
            batch.add(item)
        }
        if (batch.isEmpty()) return
        hashFailureFlushJob?.cancel()
        hashFailureFlushJob = viewModelScope.launch {
            repo.reportHashFailuresBatch(batch)
                .onFailure { e ->
                    batch.forEach { pendingHashFailures.add(it) }
                    DebugLog.w("MainViewModel", "hash failure batch: ${e.message}")
                }
        }
    }
    /**
     * Срыв подключения — в очередь агенту доступности. До готового туннеля это
     * `handshake` (не встал), после — `tunnel_dead` (умер живой) с его возрастом.
     */
    private fun reportReachabilityFailure(detail: String) {
        if (bootstrapVpnMode || !repo.isLoggedIn()) return
        // Ошибка при живом туннеле — не срыв подключения: агенту это не сигнал.
        if (WdttTunnelManager.tunnelReady.value) return
        val upAt = tunnelUpAtMs
        if (upAt > 0L) {
            val uptime = ((System.currentTimeMillis() - upAt) / 1000).coerceAtLeast(0).toInt()
            ReachabilityReporter.report(
                viewModelScope,
                ReachabilityReporter.STAGE_TUNNEL_DEAD,
                tunnelUptimeSec = uptime,
                detail = detail,
            )
        } else {
            ReachabilityReporter.report(
                viewModelScope,
                ReachabilityReporter.STAGE_HANDSHAKE,
                detail = detail,
            )
        }
        tunnelUpAtMs = 0L
    }

    private var lastTunnelAttachAtMs = 0L
    /** Первое подключение туннеля — sync/theme. Resume attach не должен дёргать WG overlay. */
    private fun onVpnTunnelReady(vpnConfig: VpnConfig? = null, initialConnect: Boolean = true) {
        if (_vpnState.value == VpnState.DISCONNECTING) return
        if (silentBootstrapSync) return
        if (WdttTunnelManager.isBootstrapMode() && !bootstrapVpnMode) return
        val now = System.currentTimeMillis()
        if (tunnelUpAtMs <= 0L) tunnelUpAtMs = now
        // Канал до API подтвердился — самое время выгрузить накопленные отказы.
        ReachabilityReporter.flush(viewModelScope)
        if (!initialConnect) {
            if (now - lastTunnelAttachAtMs < 5_000L) return
            lastTunnelAttachAtMs = now
            if (_vpnState.value != VpnState.CONNECTED) {
                _vpnState.value = VpnState.CONNECTED
            }
            markLocalDeviceOnline()
            if (!bootstrapVpnMode && repo.isLoggedIn()) {
                watchTunnelDataSyncFromCache()
            }
            return
        }
        if (now - lastTunnelAttachAtMs < 3_000L) return
        lastTunnelAttachAtMs = now
        val wgAddr = vpnConfig?.wg_address?.takeIf { it.isNotBlank() }
            ?: loadCachedVpnConfig()?.wg_address?.takeIf { it.isNotBlank() }
            ?: WdttTunnelManager.lastWgAddress()
        repo.setTunnelApiFromWgAddress(wgAddr)
        repo.invalidatePublicReachabilityCache()
        restoreCachedThemeToUi()
        if (!shouldDeferProfileUntilSync()) {
            restoreCachedProfileToUi()
        }
        markLocalDeviceOnline()
        if (!bootstrapVpnMode && repo.isLoggedIn()) {
            watchTunnelDataSyncFromCache()
        }
        if (OtaCheckPolicy.shouldCheckOnTunnelReady(
                repo.isOnMobileData(),
                WdttTunnelManager.isBootstrapMode() || bootstrapVpnMode,
            )
        ) {
            checkForAppUpdate(force = true)
        }
    }

    /**
     * После tunnelReady — ждём [VpnDataSyncService] (один initial sync), обновляем UI из кеша.
     * На LTE — variant 1: повторный fetch профиля (как перед connect).
     */
    private fun watchTunnelDataSyncFromCache() {
        tunnelSyncWatchJob?.cancel()
        tunnelSyncWatchJob = viewModelScope.launch {
            val cachedSubBefore = _profile.value?.subscription?.is_active
            MobileSyncLog.i(
                "watch",
                "start cachedSubActive=$cachedSubBefore mobile=${repo.isOnMobileData()}",
            )
            restoreCachedThemeToUi()
            refreshHashState()
            if (_vpnState.value == VpnState.CONNECTED) {
                markLocalDeviceOnline()
            }

            if (!VpnSessionState.tunnelDataSyncCompleted) {
                val deadline = System.currentTimeMillis() + 120_000L
                while (
                    System.currentTimeMillis() < deadline &&
                    !VpnSessionState.tunnelDataSyncCompleted &&
                    _vpnState.value != VpnState.DISCONNECTING &&
                    WdttTunnelManager.tunnelReady.value &&
                    SilentVpnService.isRunning
                ) {
                    delay(500)
                }
                backendSyncCompleted = VpnSessionState.tunnelDataSyncCompleted
            } else {
                backendSyncCompleted = true
            }

            MobileSyncLog.i(
                "watch",
                "sync wait done completed=${VpnSessionState.tunnelDataSyncCompleted} mobile=${repo.isOnMobileData()}",
            )

            restoreCachedThemeToUi(refreshFromSync = true)
            refreshHashState()
            flushPendingHashFailures()
            if (VpnSessionState.tunnelDataSyncCompleted) {
                applyCachedProfileAfterSync()
            }
            if (_vpnState.value == VpnState.CONNECTED && SilentVpnService.isRunning) {
                markLocalDeviceOnline()
            }
            // Как в 1.0.160: на VK-сессии olcrtc-слоты не трогаем. `/olcrtc2-config` — это
            // assign комнат на сервере, а не чтение; на каждом connect это лишний трафик
            // в туннеле и занятые комнаты у пользователя, который olcrtc не включал.
            // Слоты дотягиваются в Apply «Вариантов обхода» и перед olcrtc-connect.
        }
    }

    private var otaCheckedThisVpnSession = false

    /** Tunnel ready / sync bypass cooldown and queue a retry if public discovery is still running. */
    fun checkForAppUpdate(inOverlaySession: Boolean = false, force: Boolean = false) {
        if (com.silent.vpn.BuildConfig.WHITELIST_CATALOG_TEST ||
            com.silent.vpn.BuildConfig.PRIVATE_AUDIT_TEST
        ) return
        if (!otaCheckGate.tryStart(SystemClock.elapsedRealtime(), force || inOverlaySession)) return
        viewModelScope.launch {
            try {
                val result = withTimeoutOrNull(OtaCheckPolicy.TOTAL_TIMEOUT_MS) {
                    OtaUpdateDiscovery.check(
                        onMobileData = repo.isOnMobileData(),
                        vpnUp = repo.isMainVpnTunnelUp(),
                        platform = repo.getOtaPlatform(),
                        currentVersion = com.silent.vpn.BuildConfig.VERSION_NAME,
                        publicJson = { repo.fetchGithubReleasesJson() },
                        tunnelCheck = { repo.checkUpdateViaTunnel() },
                    )
                }
                if (result != null) {
                    _updateInfo.value = result.takeIf { it.available }
                    otaCheckedThisVpnSession = true
                    DebugLog.i("MainViewModel", "checkUpdate: available=${result.available} version=${result.version}")
                } else {
                    DebugLog.w("MainViewModel", "checkUpdate: route unavailable, retry on tunnel ready/sync")
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DebugLog.w("MainViewModel", "checkUpdate: ${e.message}")
            } finally {
                if (otaCheckGate.finish(SystemClock.elapsedRealtime()) && viewModelScope.isActive) {
                    checkForAppUpdate(force = true)
                }
            }
        }
    }

    /**
     * Экран «Сессии»: сразу живой /me, затем poll.
     * LTE тоже: раньше `isOnMobileData()` полностью отключал запрос — второй телефон не был виден.
     */
    fun setSessionsScreenActive(active: Boolean) {
        sessionsProfileVersion++
        profilePollJob?.cancel()
        profilePollJob = null
        if (!SessionsSyncPolicy.shouldFetchLiveProfile(active)) return
        profilePollJob = viewModelScope.launch {
            while (true) {
                if (!sessionsFetchInFlight) {
                    sessionsFetchInFlight = true
                    try {
                        fetchSessionsProfile()
                    } finally {
                        sessionsFetchInFlight = false
                    }
                }
                delay(SESSIONS_POLL_MS)
            }
        }
    }

    private suspend fun fetchSessionsProfile(): Boolean {
        val version = sessionsProfileVersion
        val result = repo.fetchSessionsProfileLive()
        return result.fold(
            onSuccess = { p ->
                if (version != sessionsProfileVersion) return@fold false
                _sessionsError.value = null
                repo.saveCachedProfile(p)
                applyServerProfile(p, force = true)
                p.vk_user_id?.let { repo.saveVkUserId(it) }
                true
            },
            onFailure = { e ->
                if (version == sessionsProfileVersion) _sessionsError.value = "Не удалось обновить сессии. Показаны последние данные."
                DebugLog.w("MainViewModel", "sessions profile: ${e.message}")
                false
            },
        )
    }

    /** Профиль приходит из initial sync + ConfigSync — без периодического overlay/poll. */
    fun setVpnProfilePolling(active: Boolean) {
        vpnProfilePollJob?.cancel()
        vpnProfilePollJob = null
    }

    /** Главный экран: повторная проверка OTA (cooldown в OtaCheckPolicy). */
    fun setUpdatePolling(active: Boolean) {
        if (active) checkForAppUpdate()
    }

    fun downloadAndInstallUpdate(context: Context, onInstallReady: (Intent) -> Unit) {
        val info = _updateInfo.value ?: return
        if (_updateDownloading.value) return
        val fallbackGh = info.github_download_url?.trim()?.takeIf { it.startsWith("http") }
        viewModelScope.launch {
            _updateDownloading.value = true
            _updateProgress.value = 0
            try {
                val downloadFrom: suspend (String) -> java.io.File = { url ->
                    AppUpdateManager.downloadApk(
                        context,
                        url,
                        info.filename ?: "update.apk",
                        repo.buildDownloadClient(),
                        expectedSize = info.size.coerceAtLeast(0L),
                    ) { pct -> _updateProgress.value = pct }
                }
                val file = repo.withUpdateDownloadRoute {
                    val primaryUrl = repo.resolveUpdateDownloadUrl(info) ?: error("No update URL")
                    DebugLog.i("MainViewModel", "update download url=$primaryUrl tunnel=${repo.shouldUseTunnelUpdateDownload()}")
                    runCatching { downloadFrom(primaryUrl) }.getOrElse { first ->
                        if (repo.shouldUseTunnelUpdateDownload()) throw first
                        val alt = fallbackGh?.takeIf { it != primaryUrl }
                            ?: info.download_url?.trim()?.takeIf { it.startsWith("http") && it != primaryUrl }
                        if (alt == null) throw first
                        DebugLog.w("MainViewModel", "update retry from GitHub: $alt")
                        downloadFrom(alt)
                    }
                }
                onInstallReady(AppUpdateManager.installApk(context, file, fromActivity = true))
            } catch (e: Exception) {
                DebugLog.e("MainViewModel", "update download failed: ${e.message}")
                _vpnError.value = if (!repo.isMainVpnTunnelUp()) {
                    "Не удалось скачать обновление. Включите VPN и попробуйте снова"
                } else "Ошибка загрузки обновления: ${e.message}"
            } finally {
                _updateDownloading.value = false
            }
        }
    }

    private fun loadProfile() {
        viewModelScope.launch {
            runCatching { fetchProfileNow() }
                .onFailure { e -> DebugLog.w("MainViewModel", "loadProfile: ${e.message}") }
        }
    }

    /** До входа: API через overlay, если поднят bootstrap-VPN (приложение вне WG). */
    private fun needsPreLoginApiOverlay(): Boolean {
        if (!SilentRepository.APP_EXCLUDED_FROM_VPN) return false
        if (!SilentVpnService.isRunning || !WdttTunnelManager.tunnelReady.value) return false
        // Вся bootstrap-сессия (включая registerDevice после saveTokens)
        if (bootstrapVpnMode) return true
        return !repo.isLoggedIn()
    }

    private suspend fun <T> withBootstrapBackendApi(block: suspend () -> T): T {
        val needOverlay = ApiRoutePolicy.preLoginApiNeedsOverlay(
            appExcludedFromVpn = SilentRepository.APP_EXCLUDED_FROM_VPN,
            vpnServiceRunning = SilentVpnService.isRunning,
            tunnelReady = WdttTunnelManager.tunnelReady.value,
        )
        if (needOverlay) {
            if (!bootstrapVpnMode && _screen.value == AppScreen.LOGIN) {
                bootstrapVpnMode = true
            }
            return WdttTunnelManager.withApiOverlay {
                repo.useApiBase(WdttTunnelManager.tunnelApiBase())
                repo.invalidateApiClient()
                block()
            }
        }
        if (isBootstrapAuthVpnActive()) {
            repo.ensureBootstrapTunnelApi()
            return block()
        }
        return block()
    }

    /** Bootstrap VPN для входа / регистрации / сброса пароля на мобильном интернете. */
    private fun isBootstrapAuthVpnActive(): Boolean =
        WdttTunnelManager.isBootstrapMode() &&
            WdttTunnelManager.tunnelReady.value &&
            SilentVpnService.isRunning &&
            (bootstrapVpnMode || _screen.value == AppScreen.LOGIN)

    private fun preLoginApiBases(): List<String> {
        if (
            _screen.value == AppScreen.LOGIN &&
            SilentVpnService.isRunning &&
            WdttTunnelManager.tunnelReady.value
        ) {
            ensureTunnelApiBaseForLogin()
            return listOf(WdttTunnelManager.tunnelApiBase())
        }
        if (bootstrapVpnMode && WdttTunnelManager.tunnelReady.value && SilentVpnService.isRunning) {
            ensureTunnelApiBaseForLogin()
            return listOf(WdttTunnelManager.tunnelApiBase())
        }
        if (needsPreLoginApiOverlay()) {
            return listOf(WdttTunnelManager.tunnelApiBase())
        }
        if (bootstrapVpnMode && !SilentRepository.APP_EXCLUDED_FROM_VPN) {
            val gw = repo.wgGatewayFromAddress(WdttTunnelManager.lastWgAddress())
            if (gw != null) return listOf("http://$gw:8000")
        }
        return repo.apiBaseCandidates(WdttTunnelManager.lastWgAddress())
    }

    /** Автоподключение bootstrap VPN на экране входа (хеш зашит в BuildConfig). */
    fun ensureBootstrapForAuthFlow(context: Context) {
        if (logoutTransitionActive) return
        if (_bootstrapExpired.value && !bootstrapSessionUnlimited()) return
        reconcileLoginBootstrapSession(context)
        if (!isHashReady()) return
        if (bootstrapVpnMode && SilentVpnService.isRunning && WdttTunnelManager.tunnelReady.value) return
        if (_vpnState.value != VpnState.CONNECTING && !bootstrapConnectingInternal) {
            ensureBootstrapVpn(context)
        }
    }

    /**
     * Синхронизировать UI входа с реально работающим bootstrap-VPN.
     * ViewModel может пересоздаться, а FGS+туннель остаются — без этого UI «отключается».
     */
    fun reconcileLoginBootstrapSession(context: Context) {
        if (logoutTransitionActive) {
            _bootstrapReady.value = false
            return
        }
        if (_bootstrapExpired.value && !bootstrapSessionUnlimited()) return
        if (repo.isLoggedIn()) {
            _bootstrapReady.value = false
            return
        }
        val ctx = context.applicationContext
        val serviceUp = SilentVpnService.isRunning
        val tunnelUp = WdttTunnelManager.tunnelReady.value
        val bootstrapTunnel = WdttTunnelManager.isBootstrapMode()

        if (serviceUp && tunnelUp && isHashReady() && bootstrapTunnel) {
            bootstrapVpnMode = true
            bootstrapContext = ctx
            if (_vpnState.value != VpnState.CONNECTED) {
                _vpnState.value = VpnState.CONNECTED
                onVpnTunnelReady(initialConnect = false)
            }
            WdttTunnelManager.lastWgAddress()?.takeIf { it.isNotBlank() }?.let {
                repo.setTunnelApiFromWgAddress(it)
            } ?: run {
                if (bootstrapTunnel) repo.ensureBootstrapTunnelApi()
            }
            startBootstrapSessionTimeout(
                ctx,
                forceNewDeadline = bootstrapDeadlineMs <= System.currentTimeMillis(),
            )
            DebugLog.i("MainViewModel", "reconcileLoginBootstrapSession: bootstrap VPN active")
        } else if (!serviceUp && bootstrapVpnMode && _vpnState.value == VpnState.CONNECTED) {
            bootstrapVpnMode = false
            cancelBootstrapSessionTimeout()
            _vpnState.value = VpnState.DISCONNECTED
        }
        updateBootstrapReadyFlag()
    }

    /** TV/arm32: ждём libclient-воркеров; телефон — достаточно tunnelReady (как раньше). */
    private fun bootstrapRequiresActiveWorkers(): Boolean =
        com.silent.vpn.util.DevicePlatform.isTv(appContext)

    private fun updateBootstrapReadyFlag() {
        val workersOk = !bootstrapRequiresActiveWorkers() ||
            WdttTunnelManager.activeWorkers.value >= 1
        _bootstrapReady.value = !logoutTransitionActive && !repo.isLoggedIn() &&
            WdttTunnelManager.isBootstrapMode() &&
            bootstrapVpnMode &&
            SilentVpnService.isRunning &&
            WdttTunnelManager.tunnelReady.value &&
            workersOk &&
            _vpnState.value == VpnState.CONNECTED
    }

    private suspend fun fetchProfileNow(force: Boolean = false): Boolean {
        if (
            !force &&
            (_vpnState.value == VpnState.CONNECTING ||
                _vpnState.value == VpnState.DISCONNECTING ||
                WdttTunnelManager.isApiOverlayActive())
        ) {
            return _profile.value != null
        }
        if (
            force &&
            repo.isOnMobileData() &&
            (_vpnState.value == VpnState.CONNECTING ||
                _vpnState.value == VpnState.DISCONNECTING ||
                WdttTunnelManager.isApiOverlayActive())
        ) {
            return _profile.value != null
        }
        if (
            WdttTunnelManager.tunnelReady.value &&
            WdttTunnelManager.running.value &&
            !bootstrapVpnMode &&
            !WdttTunnelManager.isBootstrapMode()
        ) {
            if (!force && _profile.value != null) return true
            if (
                !force &&
                (WdttTunnelManager.isWorkerRampUpActive() || WdttTunnelManager.isApiOverlayActive())
            ) {
                return _profile.value != null
            }
            if (force) {
                return repo.fetchProfileLive().fold(
                    onSuccess = { p ->
                        applyServerProfile(p)
                        p.vk_user_id?.let { repo.saveVkUserId(it) }
                        true
                    },
                    onFailure = { e ->
                        DebugLog.w("MainViewModel", "fetchProfile force: ${e.message}")
                        false
                    },
                )
            }
            return runCatching {
                repo.withBackendApi { tryFetchProfileViaRepoApi() }
            }.getOrDefault(false) || _profile.value != null
        }
        if (SilentVpnService.isRunning && !bootstrapVpnMode && !force) {
            return _profile.value != null
        }
        if (
            SilentVpnService.isRunning &&
            WdttTunnelManager.tunnelReady.value &&
            bootstrapVpnMode
        ) {
            return withBootstrapBackendApi {
                tryFetchProfileOnBase(WdttTunnelManager.tunnelApiBase()) || _profile.value != null
            }
        }
        val wg = WdttTunnelManager.lastWgAddress()
        for (base in repo.apiBaseCandidates(wg)) {
            if (tryFetchProfileOnBase(base)) return true
        }
        return !force && _profile.value != null
    }

    private suspend fun tryFetchProfileViaRepoApi(): Boolean {
        try {
            val res = repo.getApi().getProfile()
            if (res.isSuccessful) {
                val p = res.body()!!
                applyServerProfile(p)
                repo.saveCachedProfile(p)
                p.vk_user_id?.let { repo.saveVkUserId(it) }
                DebugLog.i("MainViewModel", "fetchProfile OK via ${repo.getServerUrl()}")
                return true
            }
            if (res.code() == 401) {
                DebugLog.w("MainViewModel", "profile 401 — refresh without logout")
                return repo.fetchProfileLive().fold(
                    onSuccess = { p ->
                        applyServerProfile(p)
                        true
                    },
                    onFailure = { e ->
                        DebugLog.w("MainViewModel", "profile after refresh failed: ${e.message} — keep login")
                        false
                    },
                )
            }
        } catch (e: Exception) {
            DebugLog.w("MainViewModel", "fetchProfile: ${e.message}")
        }
        return false
    }

    private suspend fun tryFetchProfileOnBase(base: String): Boolean {
        try {
            repo.useApiBase(base)
            val res = repo.getApi().getProfile()
            if (res.isSuccessful) {
                val p = res.body()!!
                applyServerProfile(p, force = true)
                repo.saveCachedProfile(p)
                p.vk_user_id?.let { repo.saveVkUserId(it) }
                DebugLog.i("MainViewModel", "fetchProfile OK via $base")
                runCatching {
                    val themeRes = repo.getApi().getTheme()
                    if (themeRes.isSuccessful) _theme.value = themeRes.body()
                }
                return true
            }
            if (res.code() == 401) {
                DebugLog.w("MainViewModel", "profile 401 on $base — refresh without logout")
                return repo.fetchProfileLive().fold(
                    onSuccess = { p ->
                        applyServerProfile(p)
                        true
                    },
                    onFailure = { e ->
                        DebugLog.w("MainViewModel", "profile refresh on $base failed: ${e.message} — keep login")
                        false
                    },
                )
            }
        } catch (e: Exception) {
            DebugLog.w("MainViewModel", "fetchProfile on $base: ${e.message}")
        }
        return false
    }

    private fun loadTheme() {
        viewModelScope.launch {
            restoreCachedThemeToUi()
            if (SilentVpnService.isRunning && !bootstrapVpnMode) {
                // Тема на основном VPN — только в syncAllViaTunnel (один overlay), не отдельным запросом.
                return@launch
            }
            runCatching {
                val res = repo.getApi().getTheme()
                if (res.isSuccessful) {
                    res.body()?.let {
                        _theme.value = it
                        repo.saveCachedTheme(it)
                    }
                }
            }
        }
    }

    fun clearForgotSent() {
        _forgotSent.value = false
    }

    fun forgotPassword(email: String) {
        viewModelScope.launch {
            _authLoading.value = true
            _authError.value = null
            _forgotSent.value = false
            try {
                if (_vpnState.value != VpnState.CONNECTED) {
                    _authError.value = "Сначала подключитесь для входа (шаг 1)"
                    restartBootstrapTimerIfNeeded()
                    return@launch
                }
                awaitTunnelApiReady()
                val res = withBootstrapBackendApi {
                    repo.getApi().forgotPassword(ForgotPasswordRequest(email))
                }
                if (!res.isSuccessful) {
                    _authError.value = parseError(res.errorBody()?.string() ?: "") ?: "Ошибка отправки"
                    return@launch
                }
                _forgotSent.value = true
                refreshBootstrapCountdownNow()
                // Таймер не перезапускаем — те же 2 мин с шага 1.
            } catch (e: Exception) {
                _authError.value = e.message ?: "Ошибка отправки"
                restartBootstrapTimerIfNeeded()
            } finally {
                _authLoading.value = false
                if (bootstrapVpnMode && _vpnState.value == VpnState.CONNECTED) {
                    restartBootstrapTimerIfNeeded()
                }
            }
        }
    }

    fun login(email: String, password: String, rememberMe: Boolean, activity: ComponentActivity? = null) {
        invalidatePendingLogout()
        viewModelScope.launch {
            _authLoading.value = true
            _authError.value = null
            _statusMsg.value = "Вход…"
            try {
                if (_vpnState.value != VpnState.CONNECTED) {
                    _authError.value = "Сначала дождитесь зелёной надписи «Канал готов»"
                    restartBootstrapTimerIfNeeded()
                    return@launch
                }
                if (!WdttTunnelManager.tunnelReady.value) {
                    _authError.value = "VPN ещё не готов. Подождите 3–5 секунд"
                    restartBootstrapTimerIfNeeded()
                    return@launch
                }
                ensureTunnelApiBaseForLogin()
                val loginDevice = LoginDeviceInfo(
                    device_fingerprint = repo.startNewSession(),
                    device_type = repo.getApiDeviceType(),
                    device_name = repo.getDeviceDisplayName(),
                )
                var loginSucceeded = false
                var offerSavePassword = false
                withBootstrapBackendApi {
                    val res = loginAttempt(email, password, loginDevice)
                    if (!res.isSuccessful) {
                        _authError.value = parseError(res.errorBody()?.string() ?: "") ?: "Неверный логин или пароль"
                        restartBootstrapTimerIfNeeded()
                    } else {
                        val tokens = res.body()!!
                        repo.saveTokens(tokens.access_token, tokens.refresh_token)
                        repo.saveRememberMe(email, password, rememberMe)
                        if (!openLoginSession()) {
                            if (repo.isLoggedIn()) {
                                syncLoginDataViaBootstrapTunnel(registerIfNeeded = true)
                                loginSucceeded = true
                            }
                        } else {
                            if (!syncLoginDataViaBootstrapTunnel(registerIfNeeded = false)) {
                                _vpnError.value = "Профиль не загрузился. Включите VPN на главном экране."
                            } else {
                                DebugLog.i("MainViewModel", "login sync OK profile=${_profile.value?.email}")
                            }
                            loginSucceeded = true
                            offerSavePassword = true
                        }
                    }
                }
                if (loginSucceeded) {
                    // Временный VPN экрана входа ещё работает, а тумблер на главном
                    // экране мог уже ждать конфиг. Переход делает LoginVpnHandoff:
                    // сначала всё останавливается и сервис реально уходит, затем
                    // открывается главный экран. Основной VPN автоматически НЕ
                    // включается (ни с CALL IN, ни на Teams) — только тумблером;
                    // конфиг к этому моменту уже лежит в кэше.
                    loginVpnHandoff(activity, offerSavePassword, email, password).run(
                        cancelPendingConnect = {
                            connectJob?.cancel()
                            connectJob = null
                        },
                    )
                }
            } catch (e: Exception) {
                _authError.value = e.message ?: "Ошибка входа"
                restartBootstrapTimerIfNeeded()
            } finally {
                _authLoading.value = false
                if (bootstrapVpnMode && _vpnState.value == VpnState.CONNECTED) {
                    restartBootstrapTimerIfNeeded()
                }
            }
        }
    }

    fun startQrLoginSession(activity: ComponentActivity? = null, forceRefresh: Boolean = false) {
        invalidatePendingLogout()
        if (
            shouldReuseQrWaitingSession(
                forceRefresh = forceRefresh,
                token = qrSessionToken,
                payload = _qrPayload.value,
                expired = _qrExpired.value,
            )
        ) {
            if (qrPollJob?.isActive != true) {
                pollQrSession(activity, 120)
            }
            return
        }
        qrPollJob?.cancel()
        viewModelScope.launch {
            _qrExpired.value = false
            _qrWaiting.value = true
            _qrStatusText.value = ""
            _authError.value = null
            try {
                if (_vpnState.value != VpnState.CONNECTED || !WdttTunnelManager.tunnelReady.value) {
                    _authError.value = "Сначала дождитесь зелёной надписи «Канал готов»"
                    return@launch
                }
                ensureTunnelApiBaseForLogin()
                val device = LoginDeviceInfo(
                    device_fingerprint = repo.startNewSession(),
                    device_type = repo.getApiDeviceType(),
                    device_name = repo.getDeviceDisplayName(),
                )
                var expiresIn = 120
                var started = false
                val req = QrStartRequest(device)
                val publicRes = runCatching { repo.publicHiveApi().qrStart(req) }.getOrNull()
                val res = if (publicRes != null && (publicRes.isSuccessful || publicRes.code() in 400..499)) {
                    publicRes
                } else {
                    withBootstrapBackendApi {
                        awaitTunnelApiReady()
                        repo.getApi().qrStart(req)
                    }
                }
                if (!res.isSuccessful) {
                    _authError.value = parseError(res.errorBody()?.string() ?: "") ?: "Не удалось создать QR"
                    _qrWaiting.value = false
                } else {
                    val body = res.body()!!
                    qrSessionToken = body.token
                    _qrPayload.value = body.payload
                    _qrWaiting.value = true
                    expiresIn = body.expires_in.coerceIn(30, 180)
                    started = true
                }
                if (started) {
                    pollQrSession(activity, expiresIn)
                }
            } catch (e: Exception) {
                _authError.value = e.message ?: "Ошибка QR"
                _qrWaiting.value = false
            }
        }
    }

    private fun pollQrSession(activity: ComponentActivity?, expiresIn: Int) {
        qrPollJob?.cancel()
        qrPollJob = viewModelScope.launch {
            val deadline = SystemClock.elapsedRealtime() + expiresIn * 1000L
            _qrStatusText.value = "Ожидание подтверждения с телефона…"
            var access: String? = null
            var refresh: String? = null
            var useTunnelOverlay = false
            try {
                while (isActive && qrSessionToken.isNotBlank() && access == null) {
                    if (SystemClock.elapsedRealtime() >= deadline) {
                        _qrExpired.value = true
                        _qrWaiting.value = false
                        _qrStatusText.value = "Код истёк — обновите"
                        break
                    }
                    val res = if (useTunnelOverlay) {
                        withBootstrapBackendApi { repo.getApi().qrPoll(qrSessionToken) }
                    } else {
                        val publicRes = runCatching { repo.publicHiveApi().qrPoll(qrSessionToken) }
                            .onFailure { e -> DebugLog.w("QR", "public poll: ${e.message}") }
                            .getOrNull()
                        if (publicRes != null) {
                            publicRes
                        } else {
                            useTunnelOverlay = true
                            withBootstrapBackendApi { repo.getApi().qrPoll(qrSessionToken) }
                        }
                    }
                    val decision = interpretQrPoll(
                        httpCode = res.code(),
                        status = res.body()?.status,
                        accessToken = res.body()?.access_token,
                        refreshToken = res.body()?.refresh_token,
                        errorText = parseError(res.errorBody()?.string() ?: ""),
                    )
                    when (decision) {
                        is QrPollDecision.Approved -> {
                            DebugLog.i("QR", "poll approved, tokens ready")
                            access = decision.access
                            refresh = decision.refresh
                        }
                        is QrPollDecision.Expired -> {
                            _qrExpired.value = true
                            _qrWaiting.value = false
                            _qrStatusText.value = "Код истёк — обновите"
                            break
                        }
                        is QrPollDecision.Failed -> {
                            _authError.value = decision.message
                            _qrStatusText.value = decision.message
                            DebugLog.w("QR", "poll fatal ${res.code()}: ${decision.message}")
                            break
                        }
                        is QrPollDecision.Pending -> Unit
                        is QrPollDecision.Retry -> {
                            DebugLog.w("QR", "poll HTTP ${res.code()}")
                            _qrStatusText.value = "Связь с сервером… жду подтверждение"
                        }
                    }
                    if (access != null) break
                    delay(1500)
                }
            } catch (e: Exception) {
                DebugLog.w("QR", "poll: ${e.message}")
                _qrStatusText.value = "Нет связи с сервером"
            }
            val a = access
            val r = refresh
            if (!a.isNullOrBlank() && !r.isNullOrBlank()) {
                _qrStatusText.value = "Подтверждение получено, вход…"
                try {
                    completeLoginFromTokens(a, r, activity)
                } catch (e: Exception) {
                    DebugLog.w("QR", "complete: ${e.message}")
                    _authError.value = e.message ?: "Не удалось войти на ТВ"
                    _qrStatusText.value = "Не удалось войти — обновите код"
                }
            }
        }
    }

    fun loadUserQrCode() {
        qrPollJob?.cancel()
        viewModelScope.launch {
            _qrExpired.value = false
            _qrStatusText.value = ""
            _authError.value = null
            try {
                val res = repo.fetchUserQrCode()
                if (!res.isSuccessful) {
                    _authError.value = parseError(res.errorBody()?.string() ?: "") ?: "Не удалось получить QR"
                    return@launch
                }
                val body = res.body()!!
                qrSessionToken = ""
                _qrPayload.value = body.payload
                _qrWaiting.value = false
                scheduleQrExpiry(body.expires_in.coerceIn(30, 180))
            } catch (e: Exception) {
                _authError.value = e.message ?: "Ошибка QR"
            }
        }
    }

    private fun scheduleQrExpiry(expiresIn: Int) {
        qrPollJob?.cancel()
        qrPollJob = viewModelScope.launch {
            delay(expiresIn * 1000L)
            _qrExpired.value = true
            _qrStatusText.value = "Код истёк — обновите"
        }
    }

    fun onQrScanned(raw: String, activity: ComponentActivity? = null) {
        if (DevicePlatform.isTv(appContext)) return
        val parsed = parseQrPayload(raw) ?: run {
            _qrConfirmError.value = "Это не QR Silent VPN"
            activity?.runOnUiThread {
                Toast.makeText(activity, "Это не QR Silent VPN", Toast.LENGTH_LONG).show()
            }
            return
        }
        if (!parsed.isSession) {
            _qrConfirmError.value = "Отсканируйте QR с экрана входа на ТВ"
            return
        }
        _qrConfirmError.value = if (repo.isLoggedIn()) {
            null
        } else {
            "Сначала войдите на этом телефоне, затем снова отсканируйте QR с ТВ"
        }
        _qrPending.value = parsed
        DebugLog.i("QR", "pending ${parsed.code.take(8)}…")
    }

    fun dismissQrConfirm() {
        if (_qrConfirmBusy.value) return
        _qrPending.value = null
        _qrConfirmError.value = null
    }

    fun confirmPendingQr(activity: ComponentActivity? = null) {
        val parsed = _qrPending.value ?: return
        if (!repo.isLoggedIn()) {
            _qrConfirmError.value = "Сначала войдите на этом телефоне"
            return
        }
        viewModelScope.launch {
            _qrConfirmBusy.value = true
            _qrConfirmError.value = null
            val keepVpn = qrApproveKeepsExistingVpn(
                mainVpnUp = repo.isMainVpnTunnelUp(),
                serviceRunning = SilentVpnService.isRunning,
                bootstrapMode = WdttTunnelManager.isBootstrapMode(),
            )
            qrEphemeralBootstrap = false
            try {
                val res = approveQrSession(parsed, keepVpn, activity)
                if (!res.isSuccessful) {
                    _qrConfirmError.value =
                        parseError(res.errorBody()?.string() ?: "") ?: "Не удалось подтвердить вход"
                    return@launch
                }
                _qrPending.value = null
                _qrStatusText.value = "Вход на другом устройстве подтверждён"
                activity?.runOnUiThread {
                    Toast.makeText(activity, "Вход на другом устройстве подтверждён", Toast.LENGTH_LONG).show()
                }
            } catch (e: Exception) {
                _qrConfirmError.value = e.message ?: "Ошибка QR"
            } finally {
                if (qrEphemeralBootstrap && !keepVpn && !repo.isMainVpnTunnelUp()) {
                    disconnectBootstrapVpn(activity?.applicationContext ?: appContext)
                }
                qrEphemeralBootstrap = false
                _qrConfirmBusy.value = false
            }
        }
    }

    private suspend fun approveQrSession(
        parsed: com.silent.vpn.data.QrLoginPayload,
        keepVpn: Boolean,
        activity: ComponentActivity?,
    ): retrofit2.Response<QrApproveResponse> {
        val canonical = parsed.toUri()
        val req = QrApproveRequest(token = parsed.code, payload = canonical)
        DebugLog.i("QR", "approve ${parsed.code.take(8)}… keepVpn=$keepVpn")
        if (keepVpn) {
            return repo.approveQrSession(req)
        }
        repo.clearTunnelApiBase()
        val publicRes = runCatching { repo.getApi().qrApprove(req) }.getOrNull()
        if (publicRes?.isSuccessful == true) return publicRes
        if (!startEphemeralQrBootstrap(activity)) {
            if (publicRes != null) return publicRes
            error(publicRes?.let { parseError(it.errorBody()?.string() ?: "") } ?: "Нет связи с сервером")
        }
        qrEphemeralBootstrap = true
        return withBootstrapBackendApi { repo.getApi().qrApprove(req) }
    }

    private suspend fun startEphemeralQrBootstrap(activity: ComponentActivity?): Boolean {
        if (repo.isMainVpnTunnelUp()) return false
        if (isBootstrapAuthVpnActive()) {
            repo.ensureBootstrapTunnelApi()
            return true
        }
        if (!isHashReady()) return false
        val ctx = activity ?: return false
        if (SilentVpnService.isRunning && !WdttTunnelManager.isBootstrapMode()) return false
        val boot = HashParser.extract(repo.getBootstrapHash().orEmpty()) ?: return false
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrNull() ?: return false
        val config = bootstrapLaunchConfig(BootstrapVpnConfig.build(boot, fp))
        if (config.vk_hashes.isEmpty()) return false
        bootstrapVpnMode = true
        bootstrapContext = ctx.applicationContext
        val intent = Intent(ctx.applicationContext, SilentVpnService::class.java).apply {
            action = SilentVpnService.ACTION_CONNECT
            putExtra(SilentVpnService.EXTRA_CONFIG, Gson().toJson(config))
            putExtra(SilentVpnService.EXTRA_IS_BOOTSTRAP, true)
        }
        ContextCompat.startForegroundService(ctx.applicationContext, intent)
        repeat(40) {
            delay(200)
            if (repo.isMainVpnTunnelUp()) return false
            if (WdttTunnelManager.tunnelReady.value && WdttTunnelManager.isBootstrapMode()) {
                repo.ensureBootstrapTunnelApi()
                return true
            }
        }
        bootstrapVpnMode = false
        return false
    }

    fun stopQrLogin() {
        qrPollJob?.cancel()
        qrPollJob = null
        qrSessionToken = ""
        _qrPayload.value = ""
        _qrWaiting.value = false
        _qrExpired.value = false
        _qrStatusText.value = ""
    }

    private suspend fun completeLoginFromTokens(
        access: String,
        refresh: String,
        activity: ComponentActivity?,
    ) {
        val ctx = activity?.applicationContext ?: appContext
        repo.saveTokens(access, refresh)
        var loginSucceeded = false
        try {
            loginSucceeded = applyLoginAfterQrTokens(repo.publicHiveApi(), syncTunnel = false)
        } catch (e: Exception) {
            DebugLog.w("QR", "complete public: ${e.message}")
        }
        if (!loginSucceeded && repo.isLoggedIn()) {
            withBootstrapBackendApi {
                loginSucceeded = applyLoginAfterQrTokens(repo.getApi(), syncTunnel = true)
            }
        }
        check(loginSucceeded) { _authError.value ?: "Не удалось загрузить данные аккаунта. Повторите вход." }
        if (loginSucceeded) {
            disconnectBootstrapVpn(ctx)
            rememberWarmConnectFromCache()
            goToMain(skipProfileFetch = true)
            startConfigSync()
        }
    }

    private suspend fun applyLoginAfterQrTokens(
        api: com.silent.vpn.data.SilentApi,
        syncTunnel: Boolean,
    ): Boolean {
        val sessionOpened = openLoginSession(api, clearTokensOnFailure = !syncTunnel)
        if (!sessionOpened && !repo.isLoggedIn()) return false
        if (syncTunnel && sessionOpened) {
            syncLoginDataViaBootstrapTunnel(registerIfNeeded = false)
        }
        // QR may use a public API while the shared base still points at bootstrap.
        // Load this account before goToMain(skipProfileFetch = true), including 402.
        val response = api.getProfile()
        val profile = response.takeIf { it.isSuccessful }?.body() ?: return false
        applyServerProfile(profile, force = true)
        repo.saveCachedProfile(profile)
        profile.vk_user_id?.let { repo.saveVkUserId(it) }
        return true
    }

    private suspend fun loginAttempt(
        email: String,
        password: String,
        device: LoginDeviceInfo? = null,
    ): retrofit2.Response<com.silent.vpn.data.TokenResponse> {
        awaitTunnelApiReady()
        val bases = preLoginApiBases()
        if (bases.isEmpty()) {
            throw Exception("VPN ещё не готов. Дождитесь «Канал готов» на шаге 1.")
        }
        var lastError: Exception? = null
        repeat(3) { attempt ->
            for (base in bases) {
                try {
                    repo.useApiBase(base)
                    DebugLog.i("MainViewModel", "login try API base=$base (attempt ${attempt + 1})")
                    val res = repo.getApi().login(LoginRequest(email, password, device))
                    DebugLog.i("MainViewModel", "login HTTP ${res.code()} on $base")
                    if (res.isSuccessful || res.code() in 400..499) return res
                    lastError = Exception(parseError(res.errorBody()?.string() ?: "") ?: "HTTP ${res.code()}")
                } catch (e: Exception) {
                    lastError = e
                    DebugLog.w("MainViewModel", "login failed on $base: ${e.message}")
                }
            }
            if (attempt < 2) delay(700)
        }
        throw lastError ?: Exception("Не удалось связаться с сервером. Проверьте VPN и попробуйте снова.")
    }

    private suspend fun awaitTunnelApiReady() {
        repeat(25) {
            if (ensureTunnelApiBaseForLogin()) return
            delay(200)
        }
        ensureTunnelApiBaseForLogin()
    }

    /** Без debounce onVpnTunnelReady — нужен сразу перед login/register. */
    private fun ensureTunnelApiBaseForLogin(): Boolean {
        if (!WdttTunnelManager.tunnelReady.value) return false
        if (WdttTunnelManager.isBootstrapMode()) {
            return repo.ensureBootstrapTunnelApi()
        }
        if (!SilentRepository.APP_EXCLUDED_FROM_VPN) {
            repo.useApiBase(WdttTunnelManager.tunnelApiBase())
            repo.invalidateApiClient()
            return true
        }
        val wgAddr = WdttTunnelManager.lastWgAddress()?.takeIf { it.isNotBlank() } ?: return false
        repo.setTunnelApiFromWgAddress(wgAddr)
        return true
    }

    fun register(email: String, password: String, rememberMe: Boolean, referralOrPromo: String = "") {
        viewModelScope.launch {
            _authLoading.value = true
            _authError.value = null
            var autoLogin = false
            try {
                if (_vpnState.value != VpnState.CONNECTED) {
                    _authError.value = "Сначала подключитесь для входа (шаг 1)"
                    restartBootstrapTimerIfNeeded()
                    return@launch
                }
                awaitTunnelApiReady()
                withBootstrapBackendApi {
                    val res = registerAttempt(email, password, referralOrPromo)
                    if (!res.isSuccessful) {
                        _authError.value = parseError(res.errorBody()?.string() ?: "") ?: "Ошибка регистрации"
                        restartBootstrapTimerIfNeeded()
                    } else {
                        repo.saveRememberMe(email, password, rememberMe)
                        val skip = EmailConfirmationPolicy.skipConfirmation(
                            themeSkip = _theme.value?.skip_email_confirmation == true,
                            requiredFlag = res.body()?.get("email_confirmation_required"),
                        )
                        if (skip) {
                            autoLogin = true
                        } else {
                            _regEmail.value = email
                            _regDone.value = true
                            startBootstrapSessionTimeout(appContext, forceNewDeadline = true)
                        }
                    }
                }
            } catch (e: Exception) {
                _authError.value = e.message ?: "Ошибка регистрации"
                restartBootstrapTimerIfNeeded()
            } finally {
                _authLoading.value = false
                if (bootstrapVpnMode && _vpnState.value == VpnState.CONNECTED && !autoLogin) {
                    restartBootstrapTimerIfNeeded()
                }
            }
            if (autoLogin) {
                login(email, password, rememberMe)
            }
        }
    }

    private suspend fun registerAttempt(
        email: String,
        password: String,
        referralOrPromo: String = "",
    ): retrofit2.Response<Map<String, String>> {
        awaitTunnelApiReady()
        val bases = preLoginApiBases()
        if (bases.isEmpty()) {
            throw Exception("VPN ещё не готов. Дождитесь «Канал готов» на шаге 1.")
        }
        var lastError: Exception? = null
        val code = referralOrPromo.trim().ifBlank { null }
        for (base in bases) {
            try {
                repo.useApiBase(base)
                val res = repo.getApi().register(RegisterRequest(email, password, code))
                DebugLog.i("MainViewModel", "register HTTP ${res.code()} on $base")
                if (res.isSuccessful || res.code() in 400..499) return res
                lastError = Exception(parseError(res.errorBody()?.string() ?: "") ?: "HTTP ${res.code()}")
            } catch (e: Exception) {
                lastError = e
                DebugLog.w("MainViewModel", "register failed on $base: ${e.message}")
            }
        }
        throw lastError ?: Exception("Не удалось связаться с сервером. Проверьте VPN и попробуйте снова.")
    }

    fun clearAuthError() { _authError.value = null }
    fun clearVpnError() { _vpnError.value = null }
    fun showError(msg: String) { _vpnError.value = msg }
    fun dismissRegDone() { _regDone.value = false; _regEmail.value = "" }

    fun goToMain(skipProfileFetch: Boolean = false) {
        invalidatePendingLogout()
        _screen.value = AppScreen.MAIN
        rememberWarmConnectFromCache()
        startConfigSync()
        if (!skipProfileFetch && _profile.value == null) {
            loadProfile()
        }
    }

    override fun onCleared() {
        vpnProfilePollJob?.cancel()
        profilePollJob?.cancel()
        stopConfigSync()
        com.silent.vpn.sync.VpnDataSyncBridge.configSyncListener = null
        com.silent.vpn.sync.VpnDataSyncBridge.onCycleCompleted = null
        com.silent.vpn.sync.VpnDataSyncBridge.onOtaCheckInOverlaySession = null
        super.onCleared()
    }

    private suspend fun disconnectBootstrapVpn(context: Context) {
        if (isPaymentConfirmationPending() && _paymentState.value != PaymentUiState.COMPLETED) {
            DebugLog.i("MainViewModel", "keep payment bootstrap until pending payment confirmed")
            return
        }
        if (!bootstrapVpnMode) return
        cancelBootstrapSessionTimeout()
        bootstrapDeadlineMs = 0L
        WdttTunnelManager.prepareForShutdown()
        stopVpnLocally(context)
        WdttTunnelManager.stopAndAwait()
        WdttTunnelManager.clearStaleSession()
        SilentRepository.APP_EXCLUDED_FROM_VPN = true
        bootstrapVpnMode = false
        bootstrapContext = null
        _vpnState.value = VpnState.DISCONNECTED
        repo.clearTunnelApiBase()
        clearBootstrapHashAfterLogin()
        updateBootstrapReadyFlag()
    }

    /**
     * Переход от экрана входа к главному: остановить временный VPN, дождаться,
     * пока сервис реально уйдёт, и открыть главный экран. Основной VPN не
     * запускается: его включает сам пользователь тумблером (конфиг уже в кэше).
     */
    private fun loginVpnHandoff(
        activity: ComponentActivity?,
        offerSavePassword: Boolean,
        email: String,
        password: String,
    ): com.silent.vpn.policy.LoginVpnHandoff {
        val ctx = activity?.applicationContext ?: appContext
        return com.silent.vpn.policy.LoginVpnHandoff(
            stopMainWaiter = {
                tunnelSyncWatchJob?.cancel()
                tunnelSyncWatchJob = null
                backendSyncJob?.cancel()
                backendSyncJob = null
            },
            stopTemporary = {
                // Вход мог пройти и без временного (уже был основной или его не было):
                // тогда останавливать нечего.
                if (bootstrapVpnMode || SilentVpnService.isRunning || WdttTunnelManager.running.value) {
                    disconnectBootstrapVpn(ctx)
                }
            },
            isServiceDown = { !SilentVpnService.isRunning && !WdttTunnelManager.running.value },
            resetState = {
                bootstrapConnectingInternal = false
                _bootstrapConnecting.value = false
                bootstrapVpnMode = false
                _vpnState.value = VpnState.DISCONNECTED
                _bootstrapExpired.value = false
                _statusMsg.value = ""
                _vpnError.value = null
            },
            openMain = {
                goToMain(skipProfileFetch = true)
            },
            offerSavedPassword = {
                // Окно сохранения пароля — последним: на некоторых прошивках оно
                // перезапускает приложение, а переход к этому моменту уже завершён.
                if (offerSavePassword) {
                    activity?.let { CredentialHelper.offerSavePassword(it, email, password) }
                }
            },
            log = { DebugLog.w("MainViewModel", "login handoff: $it") },
        )
    }

    /**
     * Запасной путь (аккаунт ВК привязан через CALL IN): истечение таймера больше не
     * блокирует вход — пользователь может войти без перезапуска приложения.
     * Сам таймер и надпись «Канал готов. Осталось …» — как на основном пути.
     */
    private fun bootstrapSessionUnlimited(): Boolean = repo.isVkAccountMode()

    private fun startBootstrapSessionTimeout(context: Context, forceNewDeadline: Boolean = false) {
        if (!bootstrapVpnMode) return
        val now = System.currentTimeMillis()
        if (logoutTransitionActive || !WdttTunnelManager.isBootstrapMode() ||
            !SilentVpnService.isRunning || !WdttTunnelManager.tunnelReady.value
        ) return
        if (forceNewDeadline || bootstrapDeadlineMs <= now) {
            bootstrapDeadlineMs = now + com.silent.vpn.util.DevicePlatform.bootstrapSessionMs(appContext)
        }
        bootstrapContext = context.applicationContext
        refreshBootstrapCountdownNow()
        if (bootstrapTimeoutJob?.isActive == true) return
        bootstrapTimeoutJob = viewModelScope.launch {
            while (bootstrapVpnMode && !repo.isLoggedIn()) {
                val leftSec = ((bootstrapDeadlineMs - System.currentTimeMillis()) / 1000L).toInt()
                if (leftSec <= 0) break
                refreshBootstrapCountdownNow()
                delay(1000)
            }
            if (bootstrapVpnMode && !repo.isLoggedIn()) {
                expireBootstrapSession()
            }
        }
    }

    private fun refreshBootstrapCountdownNow() {
        if (logoutTransitionActive || !bootstrapVpnMode || bootstrapDeadlineMs <= 0L ||
            !SilentVpnService.isRunning || !WdttTunnelManager.tunnelReady.value ||
            !WdttTunnelManager.isBootstrapMode()
        ) {
            _bootstrapSecondsLeft.value = null
            updateBootstrapReadyFlag()
            return
        }
        val leftSec = ((bootstrapDeadlineMs - System.currentTimeMillis()) / 1000L).toInt()
        if (leftSec <= 0) {
            _bootstrapSecondsLeft.value = null
            updateBootstrapReadyFlag()
            return
        }
        _bootstrapSecondsLeft.value = leftSec
        val mm = leftSec / 60
        val ss = leftSec % 60
        _statusMsg.value = when {
            _regDone.value ->
                "Подтвердите email (браузер/почта). VPN ещё %d:%02d".format(mm, ss)
            _forgotSent.value ->
                "Откройте ссылку из письма (браузер/почта). VPN ещё %d:%02d".format(mm, ss)
            else ->
                "Канал готов. Осталось %d:%02d — войдите или зарегистрируйтесь".format(mm, ss)
        }
        updateBootstrapReadyFlag()
    }

    private fun cancelBootstrapSessionTimeout() {
        bootstrapTimeoutJob?.cancel()
        bootstrapTimeoutJob = null
        _bootstrapSecondsLeft.value = null
        updateBootstrapReadyFlag()
    }

    private fun resetBootstrapDeadline() {
        cancelBootstrapSessionTimeout()
        bootstrapDeadlineMs = 0L
    }

    private fun expireBootstrapSession() {
        val ctx = bootstrapContext ?: return
        if (!bootstrapVpnMode || repo.isLoggedIn()) return
        if (bootstrapSessionUnlimited()) return
        DebugLog.i("MainViewModel", "bootstrap session expired (${com.silent.vpn.util.DevicePlatform.bootstrapSessionMs(appContext) / 1000}s)")
        resetBootstrapDeadline()
        stopVpnLocally(ctx)
        bootstrapVpnMode = false
        bootstrapContext = null
        repo.clearTunnelApiBase()
        _vpnState.value = VpnState.DISCONNECTED
        val min = com.silent.vpn.util.DevicePlatform.bootstrapSessionMinutes(appContext)
        _statusMsg.value = "Время временного интернета истекло ($min мин). Закройте приложение и запустите снова."
        _bootstrapExpired.value = true
        updateBootstrapReadyFlag()
    }

    /** Остановить VPN и сервисы перед полным закрытием приложения с экрана входа. */
    fun shutdownBeforeExit(context: Context) {
        cancelBootstrapSessionTimeout()
        resetBootstrapDeadline()
        bootstrapVpnMode = false
        bootstrapContext = null
        bootstrapConnectingInternal = false
        _bootstrapConnecting.value = false
        stopVpnLocally(context)
        repo.clearTunnelApiBase()
        _vpnState.value = VpnState.DISCONNECTED
        updateBootstrapReadyFlag()
    }

    private fun friendlyBootstrapFailureMessage(): String? {
        WdttTunnelManager.lastError.value?.takeIf { it.isNotBlank() }?.let { return it }
        val stats = WdttTunnelManager.stats.value.trim()
        if (stats.isBlank() || stats.contains("Ожидание данных", ignoreCase = true)) {
            return if (com.silent.vpn.util.DevicePlatform.isTv(appContext)) {
                "VPN не поднялся на приставке. Проверьте интернет и перезапустите приложение."
            } else {
                null
            }
        }
        return stats.takeIf { !stats.contains("Ожидание данных", ignoreCase = true) }
    }

    /** Bootstrap VPN on login screen — reach backend through user's VK hash. */
    fun ensureBootstrapVpn(context: Context) {
        if (!AppIntegrity.ensureOkForVpn(context)) {
            _vpnError.value = AppIntegrity.failMessage()
            _statusMsg.value = AppIntegrity.failMessage()
            WdttTunnelManager.traceApp("integrity_fail", AppIntegrity.failMessage(), isError = true)
            return
        }
        if (_bootstrapExpired.value && !bootstrapSessionUnlimited()) {
            WdttTunnelManager.traceApp("bootstrap_skip", "bootstrap пропущен: сессия истекла")
            return
        }
        if (repo.isLoggedIn()) {
            WdttTunnelManager.traceApp("bootstrap_skip", "bootstrap пропущен: уже вошли")
            return
        }
        // Bootstrap всегда VK/WDTT — olcrtc только для основного VPN после входа.
        if (!isHashReady()) {
            WdttTunnelManager.traceApp("bootstrap_skip", "bootstrap пропущен: нет хеша в сборке", isError = true)
            return
        }
        if (bootstrapConnectingInternal) {
            WdttTunnelManager.traceApp("bootstrap_skip", "bootstrap уже подключается")
            return
        }
        if (bootstrapVpnMode && _vpnState.value == VpnState.CONNECTED) {
            bootstrapContext = context.applicationContext
            resumeBootstrapTimerIfNeeded()
            refreshBootstrapCountdownNow()
            updateBootstrapReadyFlag()
            WdttTunnelManager.traceApp("bootstrap_resume", "bootstrap уже подключён, таймер возобновлён")
            return
        }
        ensureBootstrapVpnWdttContinue(context)
    }

    private fun ensureBootstrapVpnWdttContinue(context: Context) {
        val tv = com.silent.vpn.util.DevicePlatform.isTv(appContext)
        WdttTunnelManager.traceApp(
            "bootstrap_start",
            "старт bootstrap VPN (TV=$tv, ABI=${com.silent.vpn.util.DevicePlatform.primaryAbi()})",
        )
        DebugLog.i("MainViewModel", "ensureBootstrapVpn start")
        viewModelScope.launch {
            bootstrapConnectingInternal = true
            _bootstrapConnecting.value = true
            _vpnError.value = null
            try {
                val boot = HashParser.extract(repo.getBootstrapHash().orEmpty())
                    ?: run {
                        _statusMsg.value = "Неверный bootstrap-хеш в сборке приложения."
                        WdttTunnelManager.traceApp("bootstrap_hash", "неверный bootstrap-хеш", isError = true)
                        return@launch
                    }
                val fp = repo.getOrCreatePreLoginFingerprint()
                val config = bootstrapLaunchConfig(BootstrapVpnConfig.build(boot, fp))

                if (config.vk_hashes.isEmpty()) {
                    _statusMsg.value = "Нет VK-хеша для bootstrap"
                    WdttTunnelManager.traceApp("bootstrap_hash", "пустой vk_hashes в конфиге", isError = true)
                    return@launch
                }
                bootstrapVpnMode = true
                bootstrapContext = context.applicationContext
                _bootstrapExpired.value = false
                _vpnState.value = VpnState.CONNECTING
                repo.resetVkCredSessionEscalate()
                WdttTunnelManager.consumeFloodEscalate()

                val waitIterations = if (tv) 180 else 60
                var connectedOk = false

                for (attempt in 0 until 3) {
                    if (_vpnState.value != VpnState.CONNECTING && attempt > 0) break
                    _vpnState.value = VpnState.CONNECTING
                    val modeLabel = repo.vkCredStrategyLabel()
                    WdttTunnelManager.traceApp(
                        "bootstrap_connect",
                        "FGS CONNECT attempt=${attempt + 1} mode=$modeLabel device=${config.device_id.take(8)}… hashes=${config.vk_hashes.size}",
                    )
                    if (attempt > 0) {
                        _statusMsg.value = "Запасной режим: $modeLabel…"
                        stopVpnLocally(context)
                        repeat(20) {
                            if (!SilentVpnService.isRunning && !WdttTunnelManager.running.value) return@repeat
                            delay(200)
                        }
                    }
                    val intent = Intent(context, SilentVpnService::class.java).apply {
                        action = SilentVpnService.ACTION_CONNECT
                        putExtra(SilentVpnService.EXTRA_CONFIG, Gson().toJson(config))
                        putExtra(SilentVpnService.EXTRA_IS_BOOTSTRAP, true)
                    }
                    ContextCompat.startForegroundService(context, intent)

                    var attemptOk = false
                    for (tick in 0 until waitIterations) {
                        delay(500)
                        if (_vpnState.value != VpnState.CONNECTING) return@launch
                        val workers = WdttTunnelManager.activeWorkers.value
                        val workersOk = !tv || workers >= 1
                        if (tick % 4 == 0 && tv) {
                            _statusMsg.value = when {
                                workers >= 1 -> "Подключение VPN… воркеры $workers"
                                WdttTunnelManager.tunnelReady.value -> "Подключение VPN… WireGuard готов, ждём канал"
                                else -> "Подключение VPN…"
                            }
                        }
                        if (
                            WdttTunnelManager.tunnelReady.value &&
                            WdttTunnelManager.running.value &&
                            workersOk
                        ) {
                            attemptOk = true
                            break
                        }
                        if (
                            tick >= 6 &&
                            !repo.isLegacyCaptchaStrategy() &&
                            workers < 1 &&
                            WdttTunnelManager.consumeFloodEscalate()
                        ) {
                            break
                        }
                    }
                    if (attemptOk) {
                        connectedOk = true
                        break
                    }

                    val flooded = WdttTunnelManager.consumeFloodEscalate()
                    if (!repo.escalateVkCredSession()) break
                    WdttTunnelManager.traceApp(
                        "bootstrap_escalate",
                        "timeout/flood escalate → ${repo.vkCredStrategyLabel()}${if (flooded) " (flood)" else ""}",
                        isError = true,
                    )
                }

                if (connectedOk) {
                    _vpnState.value = VpnState.CONNECTED
                    WdttTunnelManager.traceApp(
                        "bootstrap_ok",
                        "bootstrap OK: workers=${WdttTunnelManager.activeWorkers.value} tunnel=${WdttTunnelManager.tunnelReady.value}",
                    )
                    onVpnTunnelReady(config)
                    repo.ensureBootstrapTunnelApi()
                    startBootstrapSessionTimeout(context, forceNewDeadline = true)
                    return@launch
                }

                if (_vpnState.value == VpnState.CONNECTING) {
                    cancelBootstrapSessionTimeout()
                    VpnNetworkHelper.logConnectionDiagnostics(context)
                    stopVpnLocally(context)
                    bootstrapVpnMode = false
                    _vpnState.value = VpnState.DISCONNECTED
                    val failMsg = friendlyBootstrapFailureMessage()
                        ?: "Интернет через VPN не поднялся. Закройте приложение и запустите снова."
                    WdttTunnelManager.traceApp(
                        "bootstrap_timeout",
                        "таймаут: running=${WdttTunnelManager.running.value} " +
                            "tunnel=${WdttTunnelManager.tunnelReady.value} " +
                            "workers=${WdttTunnelManager.activeWorkers.value} " +
                            "stats=${WdttTunnelManager.stats.value}",
                        isError = true,
                    )
                    _statusMsg.value = failMsg
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                DebugLog.e("MainViewModel", "ensureBootstrapVpn failed", e)
                stopVpnLocally(context)
                bootstrapVpnMode = false
                _vpnState.value = VpnState.DISCONNECTED
                _statusMsg.value = e.message ?: "Ошибка bootstrap VPN"
            } finally {
                bootstrapConnectingInternal = false
                _bootstrapConnecting.value = false
            }
        }
    }

    private fun restartBootstrapTimerIfNeeded() {
        resumeBootstrapTimerIfNeeded()
    }

    /** Продолжить отсчёт с того же дедлайна (шаг 2 → шаг 1). */
    private fun resumeBootstrapTimerIfNeeded() {
        val ctx = bootstrapContext ?: appContext
        if (bootstrapVpnMode && !repo.isLoggedIn()) {
            if (SilentVpnService.isRunning && WdttTunnelManager.tunnelReady.value) {
                if (_vpnState.value != VpnState.CONNECTED) {
                    _vpnState.value = VpnState.CONNECTED
                }
                startBootstrapSessionTimeout(ctx, forceNewDeadline = false)
            }
            updateBootstrapReadyFlag()
        }
    }

    private suspend fun openLoginSession(
        api: com.silent.vpn.data.SilentApi = repo.getApi(),
        clearTokensOnFailure: Boolean = true,
    ): Boolean {
        val boot = repo.getBootstrapHash()
        val res = api.registerDevice(
            DeviceRegisterRequest(
                repo.getDeviceDisplayName(),
                repo.getApiDeviceType(),
                repo.getDeviceFingerprint(),
                null,
                boot,
                repo.getPreferredServer(),
            )
        )
        DebugLog.i("MainViewModel", "registerDevice HTTP ${res.code()}")
        if (res.isSuccessful) {
            val cfg = res.body()!!
            repo.saveSessionDeviceId(cfg.device_id)
            repo.cacheVpnConfig(Gson().toJson(cfg))
            _sessionDeviceId.value = cfg.device_id
            return true
        }
        val bodyStr = res.errorBody()?.string() ?: ""
        DebugLog.e("MainViewModel", "device/register HTTP ${res.code()}: ${bodyStr.take(200)}")
        if (res.code() == 402) {
            // Subscription expired — user is authenticated but has no active plan.
            // Don't clear tokens: let caller navigate to main with a renewal prompt.
            _vpnError.value = parseError(bodyStr)
                ?: "Пробный период закончился. Для продолжения оформите подписку."
            return false
        }
        _authError.value = parseError(bodyStr)
            ?: "Достигнут лимит устройств (3). Выйдите на другом устройстве."
        if (clearTokensOnFailure) {
            repo.clearSessionFingerprint()
            repo.clearTokens()
        }
        restartBootstrapTimerIfNeeded()
        return false
    }

    private fun invalidatePendingLogout() {
        logoutTransitionActive = false
        logoutGeneration++
        logoutJob?.cancel()
        logoutJob = null
    }

    fun logout(context: Context? = null) {
        if (_screen.value == AppScreen.LOGIN) return
        abandonPaymentForManualVpnAction()
        val gen = ++logoutGeneration
        logoutTransitionActive = true
        _bootstrapReady.value = false
        _vpnState.value = VpnState.DISCONNECTING
        cancelBootstrapSessionTimeout()
        logoutJob?.cancel()
        logoutJob = viewModelScope.launch {
            try {
                val fp = if (repo.hasSessionFingerprint()) {
                    runCatching { repo.getDeviceFingerprint() }.getOrNull()
                } else null
                val accessToken = repo.getAccessToken()

                bootstrapVpnMode = false
                bootstrapContext = null
                cancelBootstrapSessionTimeout()
                resetBootstrapDeadline()

                if (SilentVpnService.isRunning || WdttTunnelManager.running.value ||
                    OlcrtcTunnelManager.running.value
                ) {
                    if (repo.isOlcrtcBypass()) {
                        leaveOlcrtcSessionAndStopHeartbeat()
                    }
                    context?.let { stopVpnLocally(it) }
                }

                if (gen != logoutGeneration) return@launch

                if (fp != null && accessToken != null) {
                    runCatching {
                        val res = withTimeoutOrNull(5_000) {
                            repo.getApi().logoutSession(DisconnectRequest(fp))
                        }
                        if (res == null) {
                            Log.w("MainViewModel", "logout API timeout; continue local logout")
                            return@runCatching
                        }
                        if (!res.isSuccessful) {
                            Log.w("MainViewModel", "logout API ${res.code()}")
                        }
                    }
                }

                if (gen != logoutGeneration) return@launch

                stopConfigSync()
                repo.clearCachedProfile()
                repo.clearSessionFingerprint()
                repo.clearSessionDeviceId()
                repo.clearCachedVpnConfig()
                repo.clearSavedHashItems()
                repo.clearSyncRevisions()
                repo.clearTunnelApiBase()
                repo.clearTokens()
                ReachabilityReporter.reset()
                prefetchedConnectBySlot.clear()

                _sessionDeviceId.value = null
                _profile.value = null
                _vpnState.value = VpnState.DISCONNECTED
                _authError.value = null
                _vpnError.value = null
                _regDone.value = false
                _forgotSent.value = false
                _bootstrapExpired.value = false
                _statusMsg.value = ""
                bootstrapConnectingInternal = false
                _bootstrapConnecting.value = false
                restoreCachedThemeToUi()
                loadTheme()
                _screen.value = AppScreen.LOGIN

                if (gen != logoutGeneration) return@launch

                context?.let { ctx ->
                    repeat(24) {
                        if (!SilentVpnService.isRunning && !WdttTunnelManager.running.value) return@repeat
                        delay(250)
                    }
                    if (WdttTunnelManager.running.value) {
                        runCatching { WdttTunnelManager.stopAndAwait() }
                    }
                    VpnBackendSync.stop()
                    VpnSessionState.resetBackendSync()
                    if (gen == logoutGeneration) {
                        logoutTransitionActive = false
                        ensureBootstrapForAuthFlow(ctx)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("MainViewModel", "logout: ${e.message}")
            } finally {
                if (gen == logoutGeneration) logoutTransitionActive = false
            }
        }
    }

    private fun stopVpnLocally(context: Context) {
        tunnelSyncWatchJob?.cancel()
        tunnelSyncWatchJob = null
        backendSyncJob?.cancel()
        backendSyncJob = null
        backendSyncCompleted = false
        lastTunnelAttachAtMs = 0L
        tunnelUpAtMs = 0L
        pendingHashFailures.clear()
        hashFailureFlushJob?.cancel()
        hashFailureFlushJob = null
        WdttTunnelManager.ensureApiOverlayOff()
        val leftoverNative = OlcrtcSessionPolicy.shouldHardResetLeftoverNative(
            vpnServiceRunning = SilentVpnService.isRunning,
            nativeRunning = OlcrtcTunnelManager.running.value,
            tunnelReady = OlcrtcTunnelManager.tunnelReady.value,
        )
        // Не hardReset только потому что выбран olcrtc: ephemeral/bootstrap stop
        // иначе убивает уже стартовавший Telemost и стирает комнату.
        if (leftoverNative && !SilentVpnService.isRunning) {
            OlcrtcTunnelManager.hardReset("disconnect_leftover")
        }
        if (SilentVpnService.isRunning) {
            runCatching {
                val intent = Intent(context, SilentVpnService::class.java).apply {
                    action = SilentVpnService.ACTION_DISCONNECT
                }
                context.startService(intent)
            }
        } else {
            WdttTunnelManager.stop()
        }
    }

    fun connect(context: Context, olcrtcReassignAttempt: Int = 0) {
        SessionTrace.enter("MainViewModel.connect", "state=${_vpnState.value}")
        if (!AppIntegrity.ensureOkForVpn(context)) {
            _vpnError.value = AppIntegrity.failMessage()
            _vpnState.value = VpnState.DISCONNECTED
            SessionTrace.exit("MainViewModel.connect", "integrity_fail")
            return
        }
        val stopPaymentFirst = paymentBootstrapHeld ||
            (repo.isLoggedIn() && WdttTunnelManager.isBootstrapMode() && SilentVpnService.isRunning)
        abandonPaymentForManualVpnAction()
        if (stopPaymentFirst) {
            DebugLog.i("MainViewModel", "connect: stop payment/bootstrap VPN first")
            paymentBootstrapHeld = false
            bootstrapVpnMode = false
            stopVpnLocally(context.applicationContext)
            _vpnState.value = VpnState.DISCONNECTED
        }
        if (_vpnState.value == VpnState.CONNECTING || _vpnState.value == VpnState.DISCONNECTING) {
            val stuckOlcrtc =
                repo.isOlcrtcBypass() &&
                    !OlcrtcTunnelManager.tunnelReady.value &&
                    (
                        !OlcrtcTunnelManager.lastError.value.isNullOrBlank() ||
                            (
                                !OlcrtcTunnelManager.running.value &&
                                    !OlcrtcTunnelManager.isStarting() &&
                                    SilentVpnService.isRunning
                                )
                        )
            if (stuckOlcrtc) {
                DebugLog.w("MainViewModel", "connect: unstick olcrtc CONNECTING after fail")
                stopVpnLocally(context.applicationContext)
                _vpnState.value = VpnState.DISCONNECTED
            } else {
                DebugLog.i("MainViewModel", "connect ignored: operation in progress")
                SessionTrace.exit("MainViewModel.connect", "busy")
                return
            }
        }
        if (!stopPaymentFirst && VpnSessionState.isActive()) {
            SessionTrace.mark("MainViewModel.connect", "attach existing session")
            DebugLog.i("MainViewModel", "connect attach — shared session already active")
            _vpnState.value = VpnState.CONNECTED
            _vpnError.value = null
            pendingConnectAfterSubscriptionRefresh = false
            attachExistingSession()
            SessionTrace.exit("MainViewModel.connect", "attached")
            return
        }
        if (!stopPaymentFirst && _vpnState.value == VpnState.CONNECTED && SilentVpnService.isRunning) {
            SessionTrace.exit("MainViewModel.connect", "already connected")
            DebugLog.i("MainViewModel", "connect ignored: already connected")
            return
        }
        resumeProfileJob?.cancel()
        connectJob?.cancel()
        disconnectJob?.cancel()
        _vpnState.value = VpnState.CONNECTING
        _vpnError.value = null
        getconfGrantedThisVpnSession = false
        getconfConfirmStarted = false
        connectJob = viewModelScope.launch {
            DebugLog.i("MainViewModel", "connect() start")
            if (!repo.isOlcrtcBypass()) {
                awaitStartPrefetchForToggleCache()
            }
            // Запасной путь (CALL IN): звонков аккаунта должно быть по числу
            // слотов основного VPN, иначе он наберёт 27 воркеров вместо 63.
            // Аккаунт, привязанный в версии с одним звонком, дополняется здесь.
            if (repo.isVkAccountMode()) {
                runCatching { completeAccountCalls() }
                    .onFailure { DebugLog.w("MainViewModel", "CALL IN: дополнить звонки не вышло: ${it.message}") }
            }
            if (stopPaymentFirst) {
                waitVpnServiceDown()
            }
            bootstrapVpnMode = false
            backendSyncCompleted = false
            otaCheckedThisVpnSession = false
            otaCheckGate.resetCooldown()
            VpnSessionState.resetBackendSync()
            val vpnBeforeConnect = VpnNetworkHelper.connectionVpnHint(context)
            val silentServiceBeforeConnect = SilentVpnService.isRunning &&
                !WdttTunnelManager.tunnelReady.value && !OlcrtcTunnelManager.tunnelReady.value
            val logConnectionDiagnostics = {
                VpnNetworkHelper.logConnectionDiagnostics(context, vpnBeforeConnect, silentServiceBeforeConnect)
            }
            try {
            // После входа WDTT bootstrap мог оставить isBootstrapMode=true → вылет на LOGIN.
            if (repo.isLoggedIn() && WdttTunnelManager.isBootstrapMode() && !WdttTunnelManager.running.value) {
                WdttTunnelManager.clearStaleSession()
            }
            bootstrapVpnMode = false
                runCatching {
                    if (!shouldDeferProfileUntilSync()) {
                        restoreCachedProfileToUi()
                    }
                // Профиль не блокирует старт VPN (как 1.0.160) — иначе 6–10 оборотов змейки.
                val subCached = _profile.value?.subscription?.is_active
                MobileSyncLog.i(
                    "connect",
                    "pre-check subCached=$subCached mobile=${repo.isOnMobileData()} vpnUp=${VpnSessionState.isActive()}",
                )
                // Конфиг с splash; тумблер не делает второй bootstrap.

                val fp = runCatching { repo.getDeviceFingerprint() }.getOrElse {
                    if (repo.hasSessionFingerprint()) throw it
                    repo.startNewSession()
                }

                // olcrtc: не брать WDTT из кеша — иначе всегда VK.
                if (repo.isOlcrtcBypass()) {
                    WdttTunnelManager.traceApp("olcrtc", "connect start provider=${repo.getOlcrtcProvider()}")
                    if (android.net.VpnService.prepare(context) != null) {
                        _vpnError.value = "Нужно разрешение VPN"
                        _vpnState.value = VpnState.DISCONNECTED
                        return@launch
                    }
                    val t0 = SystemClock.elapsedRealtime()
                    fun olcMs() = SystemClock.elapsedRealtime() - t0
                    // Кеш / сеть; при miss — ephemeral (Wi‑Fi без :443 и LTE одинаково).
                    var olc = repo.resolveOlcrtcConfigForConnect()
                    var provider = repo.getOlcrtcProvider()
                    var p = olc?.providers?.get(provider)
                    if (
                        (olc == null || p == null || p.room.isBlank()) &&
                        olcrtcReassignAttempt < 2
                    ) {
                        com.silent.vpn.util.OlcrtcDiag.w(
                            com.silent.vpn.util.OlcrtcDiag.CFG,
                            "connect miss → ensureOlcrtcConfigApi provider=$provider mobile=${repo.isOnMobileData()}",
                        )
                        ensureOlcrtcConfigApi(context, provider)
                        olc = repo.resolveOlcrtcConfigForConnect()
                        provider = repo.getOlcrtcProvider()
                        p = olc?.providers?.get(provider)
                    }
                    WdttTunnelManager.traceApp(
                        "olcrtc",
                        "config resolve ${olcMs()}ms room=${olc?.providers?.get(provider)?.room?.take(24)}",
                    )
                    if (p?.denied == true || (olc?.pool_denied == true && p?.room.isNullOrBlank())) {
                        val msg = olc?.pool_denied_detail?.takeIf { it.isNotBlank() }
                            ?: "Нет свободных комнат обхода. Попробуйте позже."
                        WdttTunnelManager.traceApp("olcrtc", msg, isError = true)
                        _vpnError.value = msg
                        _vpnState.value = VpnState.DISCONNECTED
                        return@launch
                    }
                    if (olc == null || !olc.enabled || olc.crypto_key.length != 64 || p == null || !p.enabled || p.room.isBlank()) {
                        // Полный fetch до ошибки — после смены провайдера кеш часто ещё пуст.
                        if (olcrtcReassignAttempt < 2) {
                            WdttTunnelManager.traceApp("olcrtc", "config miss → force fetch provider=$provider")
                            ensureOlcrtcConfigApi(context, provider)
                            val retry = repo.getCachedOlcrtcConfigForProvider(provider)
                                ?: runCatching { repo.fetchOlcrtcConfigTunnelOnly(provider) }.getOrNull()
                                ?: runCatching { repo.fetchOlcrtcConfig(provider) }.getOrNull()
                            val rp = retry?.providers?.get(provider)
                            if (retry != null && retry.enabled && retry.crypto_key.length == 64 &&
                                rp != null && rp.enabled && rp.room.isNotBlank()
                            ) {
                                WdttTunnelManager.traceApp(
                                    "olcrtc",
                                    "config force-fetch ok room=${rp.room.take(40)}",
                                )
                                _vpnError.value = null
                                _vpnState.value = VpnState.DISCONNECTED
                                delay(150)
                                connect(context, olcrtcReassignAttempt + 1)
                                return@launch
                            }
                        }
                        val msg = "Нет сессии обхода (пул/сеть). Меню → Выбор сервера → Применить, затем VPN."
                        com.silent.vpn.util.OlcrtcDiag.e(
                            com.silent.vpn.util.OlcrtcDiag.CFG,
                            "NO_SESSION provider=$provider cacheTm=${repo.getCachedOlcrtcConfigForProvider("telemost") != null} cacheWb=${repo.getCachedOlcrtcConfigForProvider("wbstream") != null} enabled=${olc?.enabled} room=${p?.room}",
                        )
                        WdttTunnelManager.traceApp("olcrtc", msg, isError = true)
                        _vpnError.value = msg
                        _vpnState.value = VpnState.DISCONNECTED
                        return@launch
                    }
                    WdttTunnelManager.traceApp(
                        "olcrtc",
                        "config ok slot=${olc.assigned_slot.ifBlank { p.room_slot_id }} room=${p.room.take(48)}",
                    )
                    val stub = loadCachedVpnConfig() ?: VpnConfig(
                        device_id = repo.getSessionDeviceId() ?: fp,
                        server_ip = "127.0.0.1",
                        server_port = 0,
                        wdtt_password = "",
                        wg_private_key = "",
                        wg_address = "",
                        wg_dns = "1.1.1.1",
                        server_public_key = "",
                        vk_hashes = emptyList(),
                        stream_count = 1,
                    )
                    DebugLog.i("MainViewModel", "connect olcrtc provider=$provider")
                    val json = org.json.JSONObject().apply {
                        put("bypass_family", "olcrtc")
                        put("bypassFamily", "olcrtc2")
                        put("olcrtc_provider", provider)
                        put("olcrtc_room", p.room)
                        put("olcrtc_crypto_key", olc.crypto_key)
                        put("olcrtc_transport", p.transport.ifBlank { "datachannel" })
                        put("olcrtc_socks_host", olc.socks_host.ifBlank { "127.0.0.1" })
                        put("olcrtc_socks_port", olc.socks_port.takeIf { it > 0 } ?: 8808)
                        if (p.auth_token.isNotBlank()) {
                            put("olcrtc_auth_token", p.auth_token)
                        }
                        // HTTPS_PROXY Улья — только Jitsi (meet.*). Telemost/WB = whitelist,
                        // auth через OkHttp на телефоне; при блоках наш VPS недоступен.
                        if (repo.isOnMobileData() &&
                            olc.jitsi_https_proxy.isNotBlank() &&
                            (p.room.contains("meet.egovm.ru") || p.room.contains("meet.playform.ru"))
                        ) {
                            put("olcrtc_https_proxy", olc.jitsi_https_proxy)
                        }
                        put("is_bootstrap", false)
                        put("device_id", stub.device_id)
                    }
                    WdttTunnelManager.clearLogs()
                    WdttTunnelManager.logUi("olcrtc_connect", "olcrtc connect provider=$provider", 1)
                    com.silent.vpn.util.OlcrtcDiag.i(
                        com.silent.vpn.util.OlcrtcDiag.CONN,
                        "connect START provider=$provider room=${p.room.take(48)} roomDbId=${p.room_db_id}",
                    )
                    olcrtcSessionProvider = provider
                    olcrtcSessionRoomDbId =
                        p.room_db_id?.trim()?.takeIf { it.isNotEmpty() }
                    repo.bindOlcrtcSession(provider, olcrtcSessionRoomDbId)
                    val intent = Intent(context, SilentVpnService::class.java).apply {
                        action = SilentVpnService.ACTION_CONNECT
                        putExtra(SilentVpnService.EXTRA_CONFIG, json.toString())
                        putExtra(SilentVpnService.EXTRA_IS_BOOTSTRAP, false)
                    }
                    ContextCompat.startForegroundService(context, intent)
                    pendingConnectAfterSubscriptionRefresh = false
                    var olcOk = false
                    // Первые ~15с опрос 200мс — иначе UI отстаёт от tunnelReady до 1с.
                    for (tick in 0 until 300) {
                        delay(if (tick < 75) 200 else 500)
                        if (_vpnState.value != VpnState.CONNECTING) return@launch
                        val err = OlcrtcTunnelManager.lastError.value
                        if (err != null) {
                            _vpnError.value = err
                            WdttTunnelManager.logUi("olcrtc_fail", err, 99, isError = true)
                            // Ранний exit (WB 403 guest / бинарь) — иначе sticky на мёртвой room.
                            if (err.contains("гост", ignoreCase = true) ||
                                err.contains("мертв", ignoreCase = true) ||
                                err.contains("мёртв", ignoreCase = true) ||
                                err.contains("auth.token", ignoreCase = true) ||
                                err.contains("code=1", ignoreCase = true) ||
                                err.contains("канал", ignoreCase = true) ||
                                err.contains("без SOCKS", ignoreCase = true) ||
                                err.contains("SOCKS не поднялся", ignoreCase = true) ||
                                err.contains("not found", ignoreCase = true) ||
                                err.contains("WB join 404", ignoreCase = true) ||
                                err.contains("join room", ignoreCase = true)
                            ) {
                                if (
                                    !OlcrtcSessionPolicy.shouldWipeCacheOnEarlyFail(
                                        err,
                                        olcrtcReassignAttempt,
                                    ) &&
                                    olcrtcReassignAttempt < 1
                                ) {
                                    _vpnError.value = null
                                    _vpnState.value = VpnState.DISCONNECTED
                                    stopVpnLocally(context)
                                    delay(400)
                                    WdttTunnelManager.logUi(
                                        "olcrtc_retry",
                                        "повтор той же комнаты (stale onDestroy/code=1)",
                                        1,
                                    )
                                    connect(context, olcrtcReassignAttempt + 1)
                                    return@launch
                                }
                                var newRoom: String? = null
                                runCatching {
                                    // Не clearOlcrtcCache до нового assign — на LTE без VK
                                    // nip.io мёртв → «нет конфига, включите VK».
                                    val next = repo.reportOlcrtcRoomFailure(err)
                                    newRoom = next?.providers?.get(repo.getOlcrtcProvider())?.room
                                    if (!newRoom.isNullOrBlank()) {
                                        WdttTunnelManager.logUi(
                                            "olcrtc_reassign",
                                            "новый канал после early fail: ${newRoom.take(48)}",
                                            1,
                                        )
                                    }
                                }
                                if (!newRoom.isNullOrBlank() && olcrtcReassignAttempt < 1) {
                                    _vpnError.value = null
                                    _vpnState.value = VpnState.DISCONNECTED
                                    stopVpnLocally(context)
                                    delay(500)
                                    WdttTunnelManager.logUi(
                                        "olcrtc_retry",
                                        "авто-повтор на новой комнате (attempt=${olcrtcReassignAttempt + 1})",
                                        1,
                                    )
                                    connect(context, olcrtcReassignAttempt + 1)
                                    return@launch
                                }
                                if (newRoom.isNullOrBlank() && olcrtcReassignAttempt < 1) {
                                    // Queen :443 мёртв → ephemeral + tunnel-only, не public fetch.
                                    delay(400)
                                    ensureOlcrtcConfigApi(context, repo.getOlcrtcProvider())
                                    val late = repo.getCachedOlcrtcConfigForProvider(repo.getOlcrtcProvider())
                                    val lateRoom = late?.providers?.get(repo.getOlcrtcProvider())?.room
                                    if (!lateRoom.isNullOrBlank()) {
                                        _vpnError.value = null
                                        _vpnState.value = VpnState.DISCONNECTED
                                        stopVpnLocally(context)
                                        WdttTunnelManager.logUi(
                                            "olcrtc_retry",
                                            "авто-повтор после ensure: ${lateRoom.take(40)}",
                                            1,
                                        )
                                        connect(context, olcrtcReassignAttempt + 1)
                                        return@launch
                                    }
                                    _vpnError.value =
                                        "Канал мёртв, новый ещё не готов. Подождите 10–20 с и включите VPN снова."
                                }
                            }
                            _vpnState.value = VpnState.DISCONNECTED
                            stopVpnLocally(context)
                            return@launch
                        }
                        if (OlcrtcTunnelManager.tunnelReady.value) {
                            olcOk = true
                            break
                        }
                        if (tick == 25 || tick == 75 || tick == 150 || tick == 250) {
                            val elapsedMs =
                                if (tick < 75) tick * 200
                                else 75 * 200 + (tick - 75) * 500
                            WdttTunnelManager.logUi(
                                "olcrtc_wait",
                                "waiting peer… ${elapsedMs / 1000}s running=${OlcrtcTunnelManager.running.value}",
                            )
                        }
                    }
                    if (olcOk) {
                        _vpnState.value = VpnState.CONNECTED
                        repo.clearTunnelApiBase()
                        runCatching {
                            repo.markOlcrtcRoomConnected(
                                olc.providers[provider]?.room,
                            )
                        }
                        startOlcrtcHeartbeatLoop()
                        WdttTunnelManager.logUi("olcrtc_ok", "olcrtc connected (SOCKS)", 1)
                        return@launch
                    }
                    val fail = OlcrtcTunnelManager.lastError.value ?: "olcrtc не поднялся (бинарь/room/peer)"
                    WdttTunnelManager.logUi("olcrtc_fail", fail, 99, isError = true)
                    var newRoom: String? = null
                    runCatching {
                        val next = repo.reportOlcrtcRoomFailure(fail)
                        newRoom = next?.providers?.get(repo.getOlcrtcProvider())?.room
                        if (!newRoom.isNullOrBlank()) {
                            WdttTunnelManager.logUi(
                                "olcrtc_reassign",
                                "новый канал после failure: ${newRoom.take(48)}",
                                1,
                            )
                        }
                    }
                    if (!newRoom.isNullOrBlank() && olcrtcReassignAttempt < 1) {
                        _vpnError.value = null
                        _vpnState.value = VpnState.DISCONNECTED
                        stopVpnLocally(context)
                        delay(500)
                        WdttTunnelManager.logUi(
                            "olcrtc_retry",
                            "авто-повтор на новой комнате (attempt=${olcrtcReassignAttempt + 1})",
                            1,
                        )
                        connect(context, olcrtcReassignAttempt + 1)
                        return@launch
                    }
                    logConnectionDiagnostics()
                    _vpnError.value = fail
                    _vpnState.value = VpnState.DISCONNECTED
                    stopVpnLocally(context)
                    return@launch
                }

                // Тумблер: сначала локальный кеш выбранного слота, при cache-miss — один fetch /config.
                // Без ephemeral/overlay, чтобы не дергать лишние перезапуски.
                var vpnConfig = connectableCachedConfig()
                awaitingGetconfAccess = false
                pendingGetconfProfile = null

                if (vpnConfig == null && hasVpnAccess()) {
                    DebugLog.i(
                        "MainViewModel",
                        "connect: cache miss/slot=${repo.getPreferredServer()} — fetch /config via hive then cells",
                    )
                    val fetch = fetchVpnConfigForConnect(
                        context,
                        fp,
                        allowEphemeral = true,
                        forLaunch = false,
                    )
                    if (fetch.accessDenied) {
                        awaitingGetconfAccess = false
                        _subscriptionProbeActive.value = false
                        pendingGetconfProfile = null
                        _vpnError.value = fetch.apiError ?: subscriptionRequiredMessage()
                        _vpnState.value = VpnState.DISCONNECTED
                        return@launch
                    }
                    val fetched = fetch.vpnConfig?.takeIf {
                        isConfigConnectable(it) && cachedConfigMatchesPreferred(it)
                    }
                    if (fetched != null) {
                        rememberPrefetch(fetch)
                        vpnConfig = fetched
                    }
                }

                val readyConfig = vpnConfig
                if (readyConfig == null) {
                    DebugLog.e("MainViewModel", "connect: no WG cache (toggle does not bootstrap)")
                    awaitingGetconfAccess = false
                    _subscriptionProbeActive.value = false
                    pendingGetconfProfile = null
                    _vpnError.value = if (!hasVpnAccess()) {
                        subscriptionRequiredMessage()
                    } else {
                        logConnectionDiagnostics()
                        "Нет VPN-конфига. Закройте приложение и откройте снова."
                    }
                    _vpnState.value = VpnState.DISCONNECTED
                    return@launch
                }

                if (!isConfigConnectable(readyConfig)) {
                    awaitingGetconfAccess = false
                    _subscriptionProbeActive.value = false
                    pendingGetconfProfile = null
                    _vpnError.value = when {
                        !repo.hasMainVpnServerHashes() && repo.resolveConnectVkHashes(readyConfig.vk_hashes).isEmpty() ->
                            "Нет серверных хешей. Перезайдите в аккаунт."
                        readyConfig.vk_hashes.isEmpty() -> "Нет VK-хеша. Введите хеш на экране входа."
                        !hasValidWgAddress(readyConfig.wg_address) -> "Некорректный WireGuard-адрес от сервера. Обновите профиль и повторите."
                        else -> "Нет ключей WireGuard на сервере. Перезайдите в аккаунт."
                    }
                    _vpnState.value = VpnState.DISCONNECTED
                    return@launch
                }

                val toConnect = wdttConnectConfig(resolveMainVpnConfig(readyConfig))
                DebugLog.i(
                    "MainViewModel",
                    "connect cache slot=${repo.getPreferredServer()} selected=${toConnect.selected_server} ip=${toConnect.server_ip} n=${toConnect.stream_count}",
                )
                launchVpnService(context, toConnect, requireGetconf = false)
                pendingConnectAfterSubscriptionRefresh = !hasVpnAccess()
                waitForTunnelReady(
                    context,
                    toConnect.stream_count,
                    relaunchConfig = toConnect,
                    requireGetconfAccess = false,
                    allowEscalation = false,
                    logConnectionDiagnostics = logConnectionDiagnostics,
                )
            }.onFailure {
                if (!shouldSurfaceConnectFailure(it)) {
                    DebugLog.i("MainViewModel", "connect cancelled: ${it.message}")
                    _subscriptionProbeActive.value = false
                    pendingGetconfProfile = null
                    if (it is CancellationException) throw it
                    return@onFailure
                }
                DebugLog.e("MainViewModel", "connect failed", it)
                logConnectionDiagnostics()
                _subscriptionProbeActive.value = false
                pendingGetconfProfile = null
                _vpnError.value = connectFailureMessage(it.message)
                _vpnState.value = VpnState.DISCONNECTED
            }
            } catch (e: CancellationException) {
                DebugLog.w("MainViewModel", "connect cancelled")
                _subscriptionProbeActive.value = false
                pendingGetconfProfile = null
                // Не рвать уже запущенный сервис (плитка / CONNECT в процессе).
                if (_vpnState.value == VpnState.CONNECTING && !SilentVpnService.isRunning) {
                    _vpnState.value = VpnState.DISCONNECTED
                }
                throw e
            }
        }
    }

    private fun loadCachedVpnConfig(): VpnConfig? {
        val cached = repo.getCachedVpnConfig() ?: return null
        val parsed = runCatching { Gson().fromJson(cached, VpnConfig::class.java) }.getOrNull() ?: return null
        if (!com.silent.vpn.policy.CachedConfigPolicy.usableForSession(
                deviceId = parsed.device_id,
                sessionDeviceId = repo.getSessionDeviceId(),
                bootstrap = false,
                loggedIn = repo.isLoggedIn(),
            )
        ) {
            DebugLog.w("MainViewModel", "cached VPN config belongs to another session — ignore")
            return null
        }
        return parsed
    }

    private fun cachedConfigMatchesPreferred(config: VpnConfig, wantSlot: String = repo.getPreferredServer()): Boolean {
        val want = SilentRepository.normalizePreferredServer(wantSlot)
        val slot = SilentRepository.slotFromSelectedServer(config.selected_server)
        val ipOk = repo.vpnConfigIpMatchesPreferred(config.server_ip, want)
        if (slot != null && slot != want) {
            DebugLog.i(
                "MainViewModel",
                "skip cache: slot=$slot want=$want ip=${config.server_ip} expect=${repo.expectedIpForPreferred(want)}",
            )
            return false
        }
        if (!ipOk) {
            DebugLog.i(
                "MainViewModel",
                "skip cache: selected_server=${config.selected_server} want=$want ip=${config.server_ip}",
            )
        }
        return ipOk
    }

    private fun isConfigConnectable(config: VpnConfig): Boolean =
        repo.resolveConnectVkHashes(config.vk_hashes).isNotEmpty() &&
            config.wg_private_key.isNotBlank() &&
            config.server_public_key.isNotBlank() &&
            hasValidWgAddress(config.wg_address)

    private fun hasValidWgAddress(address: String): Boolean {
        val parts = address.trim().split("/")
        if (parts.size != 2) return false
        val prefix = parts[1].toIntOrNull() ?: return false
        if (prefix !in 0..32) return false
        val octets = parts[0].split(".")
        if (octets.size != 4) return false
        return octets.all { it.toIntOrNull()?.let { n -> n in 0..255 } == true }
    }

    private fun vpnConfigForWdtt(config: VpnConfig): VpnConfig {
        val hashes = repo.resolveConnectVkHashes(config.vk_hashes)
        return if (hashes.isNotEmpty()) config.copy(vk_hashes = hashes) else config
    }

    /**
     * Один CONNECT с полным n и всеми хешами (как proxy-turn-vk-android).
     * libclient каскадом: первая группа (~5 с) → WG; остальные добирают каналы в том же процессе.
     */
    private fun wdttConnectConfig(config: VpnConfig): VpnConfig {
        val filtered = vpnConfigForWdtt(config)
        val activeHashes = maxOf(
            filtered.vk_hashes.size,
            repo.getSavedHashItems().activeServerHashes().size,
            1,
        ).coerceAtMost(HashChannelHelper.MAX_HASHES)
        val workers = repo.resolveWorkersForLibclient(activeHashes)
        val hashes = HashChannelHelper.hashesForLibclient(filtered.vk_hashes, workers)
        val source = if (repo.hasMainVpnServerHashes()) "saved" else "cache"
        DebugLog.i("MainViewModel", "wdtt config: hashes=$source n=${hashes.size} workers=$workers")
        return filtered.copy(
            vk_hashes = hashes.ifEmpty { filtered.vk_hashes },
            stream_count = workers,
        )
    }

    private fun launchVpnService(
        context: Context,
        config: VpnConfig,
        forceBootstrap: Boolean = false,
        requireGetconf: Boolean = false,
        forcePayment: Boolean = false,
        paymentBankIps: List<String> = emptyList(),
    ) {
        val isBootstrap = forceBootstrap || bootstrapVpnMode
        if (repo.isOlcrtcBypass() && !forcePayment) {
            viewModelScope.launch {
                // Кеш с login/sync — без лишнего /olcrtc2-config перед стартом сервиса.
                val olc = repo.resolveOlcrtcConfigForConnect()
                val provider = repo.getOlcrtcProvider()
                val p = olc?.providers?.get(provider)
                if (olc == null || !olc.enabled || olc.crypto_key.length != 64 || p == null || !p.enabled || p.room.isBlank()) {
                    _vpnError.value =
                        olc?.pool_denied_detail?.takeIf { it.isNotBlank() }
                            ?: "Нет olcrtc2-config. Меню → Выбор сервера → Применить."
                    _vpnState.value = VpnState.DISCONNECTED
                    return@launch
                }
                val json = org.json.JSONObject().apply {
                    put("bypass_family", "olcrtc")
                    put("bypassFamily", "olcrtc2")
                    put("olcrtc_provider", provider)
                    put("olcrtc_room", p.room)
                    put("olcrtc_crypto_key", olc.crypto_key)
                    put("olcrtc_transport", p.transport.ifBlank { "datachannel" })
                    put("olcrtc_socks_host", olc.socks_host.ifBlank { "127.0.0.1" })
                    put("olcrtc_socks_port", olc.socks_port.takeIf { it > 0 } ?: 8808)
                    if (p.auth_token.isNotBlank()) {
                        put("olcrtc_auth_token", p.auth_token)
                    }
                    if (repo.isOnMobileData() &&
                        olc.jitsi_https_proxy.isNotBlank() &&
                        (p.room.contains("meet.egovm.ru") || p.room.contains("meet.playform.ru"))
                    ) {
                        put("olcrtc_https_proxy", olc.jitsi_https_proxy)
                    }
                    put("is_bootstrap", isBootstrap)
                    put("device_id", config.device_id)
                }
                val intent = Intent(context, SilentVpnService::class.java).apply {
                    action = SilentVpnService.ACTION_CONNECT
                    putExtra(SilentVpnService.EXTRA_CONFIG, json.toString())
                    putExtra(SilentVpnService.EXTRA_IS_BOOTSTRAP, isBootstrap)
                }
                ContextCompat.startForegroundService(context, intent)
            }
            return
        }
        val forService = if (isBootstrap) config else resolveMainVpnConfig(config)
        val wdttConfig = wdttConnectConfig(forService)
        val intent = Intent(context, SilentVpnService::class.java).apply {
            action = SilentVpnService.ACTION_CONNECT
            val vpnConfig = org.json.JSONObject(Gson().toJson(wdttConfig)).put("payment_tunnel", forcePayment)
            if (paymentBankIps.isNotEmpty()) vpnConfig.put("payment_bank_ips", org.json.JSONArray(paymentBankIps))
            putExtra(SilentVpnService.EXTRA_CONFIG, vpnConfig.toString())
            putExtra(SilentVpnService.EXTRA_IS_BOOTSTRAP, isBootstrap)
            putExtra(SilentVpnService.EXTRA_REQUIRE_GETCONF, !isBootstrap && requireGetconf)
        }
        ContextCompat.startForegroundService(context, intent)
    }

    /** После входа основной VPN не должен стартовать с boot: device_id (иначе n=9, 1 хеш). */
    private fun resolveMainVpnConfig(config: VpnConfig): VpnConfig {
        if (!repo.isLoggedIn() || bootstrapVpnMode) return config
        if (!config.device_id.startsWith("boot:")) return config
        val sessionId = repo.getSessionDeviceId()?.takeIf { it.isNotBlank() && !it.startsWith("boot:") }
            ?: return config
        DebugLog.w("MainViewModel", "main VPN: boot device_id → ${sessionId.take(8)}")
        return config.copy(device_id = sessionId)
    }

    private suspend fun refreshVpnConfigInBackground(fp: String) {
        runCatching {
            repo.withBackendApi {
                applyRefreshVpnConfigDirect(fp)
            }
        }
    }

    private suspend fun applyRefreshVpnConfigDirect(fp: String) {
        lastVpnConfigDenied = false
        var cfg = runCatching {
            val res = repo.getApi().getConfig(fp, repo.getPreferredServer())
            when {
                res.isSuccessful -> res.body()
                res.code() == 402 || res.code() == 403 -> {
                    if (userOwnsMainVpn()) return
                    lastVpnConfigDenied = true
                    applySubscriptionDeniedFromApi()
                    return
                }
                else -> null
            }
        }.getOrNull()
        if (cfg == null) {
            val res = repo.getApi().registerDevice(
                DeviceRegisterRequest(
                    repo.getDeviceDisplayName(),
                    repo.getApiDeviceType(),
                    fp,
                    null,
                    null,
                    repo.getPreferredServer(),
                ),
            )
            if (res.code() == 402 || res.code() == 403) {
                if (userOwnsMainVpn()) return
                lastVpnConfigDenied = true
                applySubscriptionDeniedFromApi()
                return
            }
            if (!res.isSuccessful) return
            cfg = res.body()!!
        }
        repo.saveSessionDeviceId(cfg.device_id)
        _sessionDeviceId.value = cfg.device_id
        // VK Teams: слоты звонков задаёт приложение, серверные хеши в конфиг не пишем.
        if (!repo.usesAppManagedHashes()) {
            val hres = repo.getApi().getVpnHashes()
            if (hres.isSuccessful) {
                val body = hres.body()
                val hashItems = body?.toHashItems().orEmpty()
                if (hashItems.isNotEmpty()) {
                    repo.saveHashItems(hashItems)
                    clearBootstrapIfServerHashesReady(hashItems)
                }
                val serverHashes = hashItems.activeServerHashes().map { it.hash }
                if (serverHashes.isNotEmpty()) cfg = cfg.copy(vk_hashes = serverHashes)
            }
        }
        repo.cacheVpnConfig(Gson().toJson(cfg))
        repo.mergeSavedHashesIntoCachedConfig()
        lastVpnConfigDenied = false
        repo.setVpnAccessDenied(false)
        cfg.client_sync?.let { bundle ->
            // Тема/хеши — да; профиль — только если не затирает уже оплаченный UI.
            repo.applyClientSync(bundle.copy(profile = null))
            bundle.profile?.let { p ->
                val keepPaid = _profile.value?.let { profileHasPaidUi(it) } == true && !profileHasPaidUi(p)
                if (!keepPaid) {
                    applyServerProfile(p, force = true)
                } else {
                    DebugLog.i("MainViewModel", "refreshVpnConfig: keep paid UI over stale client_sync")
                }
            }
        }
    }

    /** WG поднимается за 3–5 с; ждём до 45 с (капча/сеть). При flood — каскад auto→manual. */
    private suspend fun waitForTunnelReady(
        context: Context,
        @Suppress("UNUSED_PARAMETER") totalWorkers: Int,
        relaunchConfig: VpnConfig? = null,
        requireGetconfAccess: Boolean = false,
        allowEscalation: Boolean = true,
        logConnectionDiagnostics: () -> Unit,
    ) {
        repo.resetVkCredSessionEscalate()
        WdttTunnelManager.consumeFloodEscalate()

        for (attempt in 0 until 3) {
            if (attempt > 0) {
                if (relaunchConfig == null || !repo.escalateVkCredSession()) break
                val mode = repo.vkCredStrategyLabel()
                DebugLog.w("MainViewModel", "connect escalate → $mode")
                WdttTunnelManager.traceApp(
                    "connect_escalate",
                    "→ $mode${if (WdttTunnelManager.consumeFloodEscalate()) " (flood)" else ""}",
                    isError = true,
                )
                _statusMsg.value = "Запасной режим: $mode…"
                stopVpnLocally(context)
                repeat(20) {
                    if (!SilentVpnService.isRunning && !WdttTunnelManager.running.value) return@repeat
                    delay(200)
                }
                if (_vpnState.value != VpnState.CONNECTING && _vpnState.value != VpnState.DISCONNECTED) {
                    return
                }
                _vpnState.value = VpnState.CONNECTING
                launchVpnService(context, relaunchConfig, requireGetconf = requireGetconfAccess)
            }

            val waitTicks = if (repo.isLegacyCaptchaStrategy()) 1200 else 450
            var ready = isTunnelReadyForConnect(requireGetconfAccess)
            var escalateEarly = false
            for (tick in 0 until waitTicks) {
                if (ready) break
                delay(100)
                if (_vpnState.value != VpnState.CONNECTING) return
                val err = WdttTunnelManager.lastError.value.orEmpty()
                if (isSubscriptionAccessError(err)) {
                    stopVpnLocally(context)
                    applySubscriptionDeniedFromApi()
                    awaitingGetconfAccess = false
                    pendingGetconfProfile = null
                    _subscriptionProbeActive.value = false
                    _vpnError.value = subscriptionRequiredMessage()
                    _vpnState.value = VpnState.DISCONNECTED
                    return
                }
                if (isTunnelReadyForConnect(requireGetconfAccess)) {
                    ready = true
                    break
                }
                // LEGACY_ESCALATE при 0 воркерах — не ждать 45с с n=63
                if (
                    tick >= 30 &&
                    !repo.isLegacyCaptchaStrategy() &&
                    WdttTunnelManager.activeWorkers.value < 1 &&
                    WdttTunnelManager.consumeFloodEscalate()
                ) {
                    escalateEarly = true
                    break
                }
            }
            if (_vpnState.value != VpnState.CONNECTING) return
            if (ready || isTunnelReadyForConnect(requireGetconfAccess)) {
                if (requireGetconfAccess) {
                    awaitingGetconfAccess = false
                    markLocalSubscriptionActiveFromGetconf()
                }
                _vpnState.value = VpnState.CONNECTED
                onVpnTunnelReady()
                return
            }

            if (!allowEscalation || relaunchConfig == null) break
            val canEscalate = when (repo.getEffectiveVkCredStrategy()) {
                SilentRepository.VK_CRED_MANUAL -> false
                else -> true
            }
            if (!canEscalate) break
            if (!escalateEarly) WdttTunnelManager.consumeFloodEscalate()
        }

        val subDenied = isSubscriptionAccessError(WdttTunnelManager.lastError.value.orEmpty())
        if (!(requireGetconfAccess && subDenied)) logConnectionDiagnostics()
        stopVpnLocally(context)
        withContext(Dispatchers.IO) {
            VpnConnectHelper.ensureCleanSlate(context, force = true)
        }
        if (requireGetconfAccess && subDenied) {
            applySubscriptionDeniedFromApi()
            awaitingGetconfAccess = false
            pendingGetconfProfile = null
            _subscriptionProbeActive.value = false
            _vpnError.value = subscriptionRequiredMessage()
        } else {
            awaitingGetconfAccess = false
            pendingGetconfProfile = null
            _subscriptionProbeActive.value = false
            val err = WdttTunnelManager.lastError.value
                ?: WdttTunnelManager.stats.value.takeIf { it.isNotBlank() }
                ?: "Таймаут: VPN не подключился"
            _vpnError.value = err
        }
        _vpnState.value = VpnState.DISCONNECTED
    }

    private fun isTunnelReadyForConnect(requireGetconfAccess: Boolean): Boolean {
        if (!WdttTunnelManager.running.value) return false
        // Готовый временный туннель экрана входа — не основной: иначе connect()
        // принимает его за свой и завершается «успехом» на 9 воркерах.
        if (WdttTunnelManager.isBootstrapMode()) return false
        return if (requireGetconfAccess) {
            WdttTunnelManager.isGetconfWgUp()
        } else {
            WdttTunnelManager.tunnelReady.value
        }
    }

    private fun isCurrentSessionDevice(d: DeviceInfo, sessionId: String, fp: String): Boolean {
        val did = d.id
        if (did == sessionId) return true
        if (did.length >= 8 && sessionId.length >= 8 && (did.startsWith(sessionId) || sessionId.startsWith(did))) return true
        return fp.isNotBlank() && d.device_fingerprint?.trim() == fp
    }

    private fun markLocalDeviceOffline() {
        val sid = _sessionDeviceId.value ?: repo.getSessionDeviceId() ?: return
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrDefault("")
        val p = _profile.value ?: repo.getCachedProfile() ?: return
        val updated = p.devices.map { d ->
            if (isCurrentSessionDevice(d, sid, fp)) d.copy(is_connected = false) else d
        }
        val connectedCount = updated.count { it.is_connected }
        val next = p.copy(devices = updated, connected_count = connectedCount)
        _profile.value = next
        repo.saveCachedProfile(next)
    }

    private fun removeDeviceFromLocalProfile(deviceId: String) {
        val p = _profile.value ?: repo.getCachedProfile() ?: return
        val updated = p.devices.filter { it.id != deviceId }
        val next = p.copy(
            devices = updated,
            devices_count = updated.size,
            connected_count = updated.count { it.is_connected },
        )
        _profile.value = next
        repo.saveCachedProfile(next)
    }

    private fun renameDeviceInLocalProfile(deviceId: String, name: String) {
        val p = _profile.value ?: repo.getCachedProfile() ?: return
        val updated = p.devices.map { d ->
            if (d.id == deviceId) d.copy(device_name = name) else d
        }
        val next = p.copy(devices = updated)
        _profile.value = next
        repo.saveCachedProfile(next)
    }

    private fun markLocalDeviceOnline() {
        val sid = _sessionDeviceId.value ?: repo.getSessionDeviceId() ?: return
        val fp = runCatching { repo.getDeviceFingerprint() }.getOrDefault("")
        val p = _profile.value ?: repo.getCachedProfile() ?: return
        val updated = p.devices.map { d ->
            if (isCurrentSessionDevice(d, sid, fp)) d.copy(is_connected = true) else d
        }
        val connectedCount = updated.count { it.is_connected }
        val next = p.copy(devices = updated, connected_count = connectedCount)
        _profile.value = next
        repo.saveCachedProfile(next)
    }

    private fun startOlcrtcHeartbeatLoop() {
        // Двойной старт (tunnelReady + connect) раньше cancel'ил job → finally leave
        // рвал комнату и чистил кеш при живом VPN («нет сессии» / зелёный труп).
        if (!com.silent.vpn.policy.OlcrtcSessionPolicy.shouldStartHeartbeat(
                alreadyActive = olcrtcHeartbeatJob?.isActive == true,
            )
        ) {
            DebugLog.d("MainViewModel", "olcrtc heartbeat already running")
            return
        }
        olcrtcHeartbeatJob?.cancel()
        olcrtcHeartbeatJob = viewModelScope.launch {
            while (isActive && _vpnState.value == VpnState.CONNECTED && repo.isOlcrtcBypass()) {
                val prov = olcrtcSessionProvider ?: repo.getOlcrtcProvider()
                val roomDbId = olcrtcSessionRoomDbId
                repo.sendOlcrtcHeartbeat(
                    online = true,
                    provider = prov,
                    roomDbId = roomDbId,
                )
                delay(30_000)
            }
            // Leave только из disconnect — shouldLeaveOnHeartbeatCancel()=false (см. OlcrtcSessionPolicyTest).
        }
    }

    private fun stopOlcrtcHeartbeatLoop() {
        olcrtcHeartbeatJob?.cancel()
        olcrtcHeartbeatJob = null
    }

    /** Остановка heartbeat + leave снимка сессии (не текущего prefs после смены канала). */
    private fun leaveOlcrtcSessionAndStopHeartbeat() {
        val session = olcrtcSessionProvider
        val roomDbId = olcrtcSessionRoomDbId
        stopOlcrtcHeartbeatLoop()
        olcrtcSessionProvider = null
        olcrtcSessionRoomDbId = null
        repo.clearOlcrtcSessionBind()
        // Без снимка не leave по prefs — иначе после Apply late-leave трёт НОВЫЙ слот.
        if (session.isNullOrBlank()) {
            com.silent.vpn.util.OlcrtcDiag.w(
                com.silent.vpn.util.OlcrtcDiag.LEAVE,
                "skip leave — no session snapshot (уже сброшен)",
            )
            return
        }
        val target = com.silent.vpn.policy.OlcrtcSessionPolicy.resolveLeaveTarget(
            sessionProvider = session,
            sessionRoomDbId = roomDbId,
            prefsProvider = session,
        )
        viewModelScope.launch {
            runCatching {
                repo.leaveOlcrtcRoom(provider = target.provider, roomDbId = target.roomDbId)
            }
        }
    }

    fun disconnect(context: Context) {
        SessionTrace.enter("MainViewModel.disconnect")
        abandonPaymentForManualVpnAction()
        if (_vpnState.value == VpnState.DISCONNECTING) {
            SessionTrace.exit("MainViewModel.disconnect", "already disconnecting")
            return
        }
        if (_vpnState.value == VpnState.DISCONNECTED && !SilentVpnService.isRunning) {
            if (
                OlcrtcSessionPolicy.shouldHardResetLeftoverNative(
                    vpnServiceRunning = false,
                    nativeRunning = OlcrtcTunnelManager.running.value,
                    tunnelReady = OlcrtcTunnelManager.tunnelReady.value,
                )
            ) {
                OlcrtcTunnelManager.hardReset("disconnect_leftover")
            }
            SessionTrace.exit("MainViewModel.disconnect", "already off")
            pendingConnectAfterSubscriptionRefresh = false
            awaitingGetconfAccess = false
            getconfGrantedThisVpnSession = false
            getconfConfirmStarted = false
            pendingGetconfProfile = null
            _subscriptionProbeActive.value = false
            return
        }
        pendingConnectAfterSubscriptionRefresh = false
        awaitingGetconfAccess = false
        getconfGrantedThisVpnSession = false
        getconfConfirmStarted = false
        pendingGetconfProfile = null
        _subscriptionProbeActive.value = false
        connectJob?.cancel()
        connectJob = null
        disconnectJob?.cancel()
        tunnelSyncWatchJob?.cancel()
        tunnelSyncWatchJob = null
        backendSyncJob?.cancel()
        backendSyncJob = null
        backendSyncCompleted = false
        VpnSessionState.resetBackendSync()
        lastTunnelAttachAtMs = 0L
        tunnelUpAtMs = 0L
        pendingHashFailures.clear()
        hashFailureFlushJob?.cancel()
        hashFailureFlushJob = null
        bootstrapVpnMode = false
        markLocalDeviceOffline()
        repo.invalidatePublicReachabilityCache()
        _vpnState.value = VpnState.DISCONNECTING
        disconnectJob = viewModelScope.launch {
            try {
                // Leave в фоне с коротким таймаутом: API больше не ждёт restart 8с,
                // но на LTE leave должен уйти до stop VPN. UI не крутим дольше ~2с.
                if (repo.isOlcrtcBypass()) {
                    val target = com.silent.vpn.policy.OlcrtcSessionPolicy.resolveLeaveTarget(
                        sessionProvider = olcrtcSessionProvider,
                        sessionRoomDbId = olcrtcSessionRoomDbId,
                        prefsProvider = repo.getOlcrtcProvider(),
                    )
                    stopOlcrtcHeartbeatLoop()
                    olcrtcSessionProvider = null
                    olcrtcSessionRoomDbId = null
                    repo.clearOlcrtcSessionBind()
                    val leaveJob = launch {
                        runCatching {
                            withTimeout(2_000) {
                                repo.leaveOlcrtcRoom(
                                    provider = target.provider,
                                    roomDbId = target.roomDbId,
                                )
                            }
                        }
                    }
                    stopVpnLocally(context)
                    leaveJob.join()
                } else {
                    stopVpnLocally(context)
                }
                checkForAppUpdate()
            } finally {
                _vpnState.value = VpnState.DISCONNECTED
                SessionTrace.exit("MainViewModel.disconnect")
            }
        }
    }

    private suspend fun checkPromoApi(code: String): String {
        val requestGeneration = logoutGeneration
        val accountId = _profile.value?.id
        val normalized = code.trim().replace(Regex("\\s+"), "")
        val res = repo.getApi().checkPromo(PromoCheckRequest(normalized, "monthly"))
        if (com.silent.vpn.policy.TunnelHttpPolicy.isTunnelBackendFailure(res)) {
            error("VPN upstream failed")
        }
        if (res.isSuccessful) {
            val body = res.body() ?: error("empty promo response")
            if (requestGeneration == logoutGeneration && repo.isLoggedIn()) {
                _profile.value = _profile.value?.copy(payment_previews = emptyMap())
                runCatching {
                    val response = repo.getApi().getProfile()
                    val fresh = response.body()?.takeIf { response.isSuccessful }
                    if (fresh != null && requestGeneration == logoutGeneration && repo.isLoggedIn() &&
                        (accountId == null || fresh.id == accountId)) {
                        applyServerProfile(fresh)
                        repo.saveCachedProfile(fresh)
                    }
                }
            }
            return "Скидка ${body.discount_percent}%!"
        }
        return parseError(res.errorBody()?.string() ?: "") ?: "Не найден"
    }

    fun applyReferralDeepLink(code: String) {
        val cleaned = code.trim()
        if (cleaned.isBlank()) return
        if (repo.isLoggedIn()) return
        _pendingReferralCode.value = cleaned
        _screen.value = AppScreen.LOGIN
    }

    fun clearPendingReferralCode() {
        _pendingReferralCode.value = ""
    }

    fun checkPromo(code: String, onResult: (String) -> Unit) {
        viewModelScope.launch {
            val vpnHeld = repo.isMainVpnTunnelUp() || SilentVpnService.isRunning
            if (vpnHeld) {
                if (WdttTunnelManager.isBootstrapMode()) {
                    DebugLog.i("MainViewModel", "promo: already bootstrap, no switch")
                    runCatching {
                        withEphemeralBackendApi { checkPromoApi(code) }
                    }.onSuccess { onResult(it) }.onFailure { e ->
                        onResult(repo.humanizeHashFetchError(e.message))
                    }
                    return@launch
                }
                DebugLog.i("MainViewModel", "promo: short bootstrap then restore main VPN")
                runCatching {
                    runPromoShortBootstrap(appContext) { checkPromoApi(code) }
                }.onSuccess { onResult(it) }.onFailure { e ->
                    DebugLog.w("MainViewModel", "promo short bootstrap failed: ${e.message}")
                    onResult(repo.humanizeHashFetchError(e.message))
                }
                return@launch
            }
            if (repo.isOnMobileData()) {
                DebugLog.i("MainViewModel", "promo: ephemeral bootstrap (VPN off, LTE)")
                val ok = runEphemeralApiBootstrap(appContext, force = true) {
                    runCatching { checkPromoApi(code) }
                        .fold(
                            onSuccess = { msg -> onResult(msg); true },
                            onFailure = { e ->
                                onResult(repo.humanizeHashFetchError(e.message))
                                false
                            },
                        )
                }
                if (!ok) {
                    onResult("Не удалось проверить промокод. Повторите.")
                }
                return@launch
            }
            runCatching {
                repo.withUserBackendApi { checkPromoApi(code) }
            }.onSuccess { onResult(it) }.onFailure { e ->
                onResult(repo.humanizeHashFetchError(e.message))
            }
        }
    }

    fun loadReferral(onResult: (ReferralInfo?) -> Unit) {
        viewModelScope.launch {
            repo.getCachedReferral()?.let { cached ->
                onResult(cached)
            }
            runCatching {
                repo.withUserBackendApi {
                    val res = repo.getApi().getReferral()
                    if (res.isSuccessful) res.body() else null
                }
            }.onSuccess { fresh ->
                if (fresh != null) {
                    repo.saveCachedReferral(fresh)
                    onResult(fresh)
                } else if (repo.getCachedReferral() == null) {
                    onResult(null)
                }
            }.onFailure {
                if (repo.getCachedReferral() == null) onResult(null)
            }
        }
    }

    fun renameDevice(deviceId: String, name: String, onResult: (Boolean, String?) -> Unit) {
        viewModelScope.launch {
            sessionsProfileVersion++
            runCatching {
                val res = repo.renameSession(deviceId, name)
                sessionsProfileVersion++
                if (res.isSuccessful) {
                    renameDeviceInLocalProfile(deviceId, name)
                    onResult(true, null)
                } else {
                    onResult(false, parseError(res.errorBody()?.string() ?: "") ?: "Ошибка переименования")
                }
            }.onFailure {
                sessionsProfileVersion++
                onResult(false, it.message ?: "Ошибка")
            }
        }
    }

    fun deleteDevice(deviceId: String, onResult: (Boolean, String?) -> Unit) {
        viewModelScope.launch {
            sessionsProfileVersion++
            runCatching {
                // Keep the existing VPN-off mobile bootstrap. A live main VPN uses the relay.
                val res = if (!repo.isMainVpnTunnelUp() && !SilentVpnService.isRunning && repo.isOnMobileData()) {
                    var response: retrofit2.Response<Map<String, String>>? = null
                    runEphemeralApiBootstrap(appContext, force = true) {
                        response = repo.deleteSession(deviceId)
                        true
                    }
                    response ?: error("Не удалось достучаться до сервера")
                } else repo.deleteSession(deviceId)
                sessionsProfileVersion++
                if (res.isSuccessful) {
                    if (deviceId == repo.getSessionDeviceId()) onResult(true, "__logout__")
                    else {
                        removeDeviceFromLocalProfile(deviceId)
                        onResult(true, null)
                    }
                } else {
                    onResult(false, parseError(res.errorBody()?.string() ?: "") ?: "Ошибка удаления")
                }
            }.onFailure {
                sessionsProfileVersion++
                onResult(false, repo.humanizeHashFetchError(it.message))
            }
        }
    }

    private suspend fun initPaymentApi(api: com.silent.vpn.data.SilentApi, planType: String): com.silent.vpn.data.PaymentResponse {
        val res = api.initPayment(com.silent.vpn.data.PaymentInitRequest(planType))
        if (res.isSuccessful) return res.body()!!
        throw IllegalStateException(parseError(res.errorBody()?.string() ?: "") ?: "Ошибка оплаты")
    }

    fun previewPayment(planType: String, onPreview: (com.silent.vpn.data.PaymentPreview) -> Unit,
                       onError: (String) -> Unit) {
        if (_paymentBusyPlan.value != null) return
        val previous = paymentInitJob
        previous?.cancel()
        val cleanup = paymentCleanupJob
        _paymentBusyPlan.value = planType
        paymentInitJob = viewModelScope.launch {
            var previewDelivered = false
            try {
                previous?.join()
                cleanup?.join()
                val preview = PaymentRequest.run(com.silent.vpn.policy.PaymentRouteFailover.PREPARATION_TIMEOUT_MS) {
                    preparePaymentRoute(planType).preview
                }
                onPreview(preview)
                previewDelivered = true
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(paymentInitUserMessage(e))
            } finally {
                if (!previewDelivered && repo.getPendingPaymentLabel().isBlank()) finishPaymentInternet()
                if (paymentInitJob === kotlinx.coroutines.currentCoroutineContext()[Job]) _paymentBusyPlan.value = null
            }
        }
    }

    private fun paymentInitUserMessage(e: Throwable?): String {
        val raw = e?.message.orEmpty()
        if (raw.isBlank() || repo.isPublicConnectFailure(raw) || raw.contains("10.66.66") ||
            raw.contains("tunnel api", ignoreCase = true)
        ) {
            return "Не удалось открыть оплату. Повторите."
        }
        return raw
    }

    /** onUrl(url, label) — клиент открывает url во внешнем браузере и запускает poll по label. */
    fun initPayment(planType: String, onUrl: (String, String) -> Unit, onError: (String) -> Unit) {
        // A second tap must not cancel an in-flight POST and create another payment.
        if (_paymentBusyPlan.value != null) return
        val previous = paymentInitJob
        previous?.cancel()
        val cleanup = paymentCleanupJob
        _paymentBusyPlan.value = planType
        paymentInitJob = viewModelScope.launch {
            try {
                previous?.join()
                cleanup?.join()
                PaymentRequest.run(com.silent.vpn.policy.PaymentRouteFailover.PREPARATION_TIMEOUT_MS) {
                    val route = preparePaymentRoute(planType)
                    val browserRouteReady = if (paymentBootstrapHeld) isPaymentBootstrapTunnelUp()
                        else mainPaymentApiBase() != null
                    check(browserRouteReady && route.identity == paymentRouteIdentity(planType)) {
                        "Сеть изменилась. Повторите оплату."
                    }
                    val pay = PaymentRequest.create { initPaymentApi(route.api, planType) }
                    rememberPaymentAndOpen(pay, onUrl)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(paymentInitUserMessage(e))
            } finally {
                if (repo.getPendingPaymentLabel().isBlank()) finishPaymentInternet()
                if (paymentInitJob === kotlinx.coroutines.currentCoroutineContext()[Job]) {
                    _paymentBusyPlan.value = null
                }
            }
        }
    }

    private suspend fun resolveTBankCheckoutIps(): List<String> {
        val lookup = viewModelScope.async(Dispatchers.IO) {
            val network = VpnNetworkHelper.findUnderlyingNetwork(appContext) ?: return@async emptyList()
            try {
                PaymentTunnelPolicy.tBankDirectAddresses(network.getAllByName(PaymentTunnelPolicy.T_BANK_CHECKOUT_HOST).asList())
            } catch (_: java.net.UnknownHostException) {
                emptyList()
            }
        }
        return try {
            withTimeoutOrNull(1_200) { lookup.await() }.orEmpty()
        } finally {
            lookup.cancel()
        }
    }

    private suspend fun rememberPaymentAndOpen(pay: com.silent.vpn.data.PaymentResponse, onUrl: (String, String) -> Unit) {
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        val label = pay.label
        repo.savePendingPaymentLabel(label)
        try {
            // Init used the pinned API; do not select/probe again before opening the browser.
            val browserReady = if (paymentBootstrapHeld) {
                isPaymentBootstrapTunnelUp() && if (BuildConfig.DEBUG && !BuildConfig.PAYMENT_ROUTE_PROBE && pay.wallet == "rollypay") {
                    WdttTunnelManager.lastParams()?.paymentBankIps?.isNotEmpty() == true ||
                        awaitPaymentBrowserRoutes(resolveTBankCheckoutIps())
                } else awaitPaymentBrowserRoutes()
            } else mainPaymentApiBase() != null
            if (!browserReady) {
                error("Платёжный сайт недоступен через доступные серверы. Попробуйте позже.")
            }
            kotlinx.coroutines.currentCoroutineContext().ensureActive()
            onUrl(pay.url, label)
        } catch (e: Exception) {
            if (e !is CancellationException || e is kotlinx.coroutines.TimeoutCancellationException) {
                // A label already exists: expose the normal poll/cancel path even if opening timed out.
                startPaymentPoll(label)
            } else if (repo.getPendingPaymentLabel() == label) {
                repo.clearPendingPaymentLabel()
            }
            throw e
        }
    }

    private suspend fun paymentStatusApi(label: String): String {
        if (BuildConfig.PAYMENT_RELAY) check(isPaymentBootstrapTunnelUp()) { "Временный VPN для оплаты недоступен" }
        val api = paymentApi ?: if (paymentBootstrapHeld || BuildConfig.PAYMENT_RELAY) paymentBootstrapApi() else repo.getApi()
        val res = api.getPaymentStatus(label)
        if (res.isSuccessful) {
            val payment = res.body()!!
            if (payment.status != "completed") return payment.status
            if (payment.subscription_applied == false) return "activation_pending"
            // Save and publish /users/me before success can release the temporary VPN.
            return if (applyPaidSubscriptionIfReady(payment.plan_type, api)) "completed" else "profile_pending"
        }
        throw IllegalStateException(parseError(res.errorBody()?.string() ?: "") ?: "Ошибка проверки оплаты")
    }

    /** Единый poll: статус оплаты + держим временный VPN, пока пользователь в браузере. */
    fun startPaymentPoll(label: String) {
        paymentPollJob?.cancel()
        repo.savePendingPaymentLabel(label)
        _paymentState.value = PaymentUiState.WAITING
        paymentPollJob = viewModelScope.launch {
            val deadline = System.currentTimeMillis() + 10 * 60 * 1000L
            while (true) {
                val paid = _paymentState.value == PaymentUiState.COMPLETED
                if (paid && isAppForeground()) {
                    releasePaymentBootstrapAfterReturn()
                    return@launch
                }
                val hold = isPaymentConfirmationPending() || paid
                if (hold && (BuildConfig.PAYMENT_RELAY || !repo.isMainVpnTunnelUp()) && !isPaymentBootstrapTunnelUp()) {
                    runCatching { ensurePaymentBootstrapHeld(appContext) }
                }
                if (paid) {
                    markPaymentConfirmedUi()
                    delay(2000)
                    continue
                }
                if (System.currentTimeMillis() >= deadline) {
                    if (_paymentState.value == PaymentUiState.COMPLETED) {
                        markPaymentConfirmedUi()
                        delay(2000)
                        continue
                    }
                    if (_paymentState.value == PaymentUiState.WAITING) {
                        _paymentState.value = PaymentUiState.TIMEOUT
                        repo.clearPendingPaymentLabel()
                        finishPaymentInternet()
                    }
                    return@launch
                }
                delay(4000)
                val status = runCatching {
                    if (paymentBootstrapHeld && !isPaymentBootstrapTunnelUp()) {
                        check(ensurePaymentBootstrapHeld(appContext)) { "Временный интернет недоступен" }
                    }
                    paymentStatusApi(label)
                }.getOrNull()
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
                when (status) {
                    "completed" -> {
                        requestOpenSubscription()
                        markPaymentConfirmedUi()
                        if (isAppForeground()) {
                            releasePaymentBootstrapAfterReturn()
                            return@launch
                        }
                    }
                    "failed", "expired" -> {
                        _paymentState.value = PaymentUiState.FAILED
                        repo.clearPendingPaymentLabel()
                        finishPaymentInternet()
                        return@launch
                    }
                    else -> { /* pending — keep polling */ }
                }
            }
        }
    }

    fun resetPaymentState() {
        val previousInit = paymentInitJob
        previousInit?.cancel()
        paymentInitJob = null
        _paymentBusyPlan.value = null
        paymentPollJob?.cancel()
        paymentPollJob = null
        _paymentState.value = PaymentUiState.IDLE
        repo.clearPendingPaymentLabel()
        val previousCleanup = paymentCleanupJob
        paymentCleanupJob = viewModelScope.launch {
            previousInit?.join()
            previousCleanup?.join()
            finishPaymentInternet()
        }
    }

    /** Main VPN уже в руках пользователя (GETCONF) — HTTP bootstrap не должен его гасить. */
    private fun userOwnsMainVpn(): Boolean {
        if (bootstrapVpnMode || silentBootstrapSync || WdttTunnelManager.isBootstrapMode()) {
            return false
        }
        if (repo.isMainVpnTunnelUp()) return true
        if (_vpnState.value == VpnState.CONNECTED) return true
        return _vpnState.value == VpnState.CONNECTING && SilentVpnService.isRunning
    }

    /** Тумблер в CONNECTING ещё ждёт кеш — это не захват main VPN. */
    private fun ephemeralShouldYieldToUser(): Boolean {
        if (WdttTunnelManager.isBootstrapMode()) return false
        if (repo.isMainVpnTunnelUp()) return true
        if (_vpnState.value == VpnState.CONNECTED) return true
        return _vpnState.value == VpnState.CONNECTING && SilentVpnService.isRunning
    }

    private fun hasVpnAccess(): Boolean {
        if (repo.isVpnAccessDenied()) {
            val p = _profile.value
            return p?.is_admin == true
        }
        return hasVpnAccessForProfile(_profile.value)
    }

    private fun shouldRequireGetconfAccess(): Boolean =
        !hasVpnAccess() || lastVpnConfigDenied || pendingConnectAfterSubscriptionRefresh ||
            repo.isVpnAccessDenied()

    /**
     * Тумблер: GETCONF/DTLS — второй канал сверки подписки, без HTTP и без overlay.
     * Выдали WG — доступ есть, тумблер уже CONNECTED. DENIED обрабатывает lastError.
     */
    private fun markLocalSubscriptionActiveFromGetconf() {
        if (getconfConfirmStarted) return
        getconfConfirmStarted = true
        lastVpnConfigDenied = false
        pendingConnectAfterSubscriptionRefresh = false
        getconfGrantedThisVpnSession = true
        repo.setVpnAccessDenied(false)
        _vpnError.value = null
        _subscriptionProbeActive.value = false
        val pending = pendingGetconfProfile
        pendingGetconfProfile = null
        val paid = when {
            pending != null && profileHasPaidUi(pending) -> pending
            _profile.value?.let { profileHasPaidUi(it) } == true -> _profile.value
            else -> null
        }
        paid?.let {
            applyServerProfile(it, force = true)
            repo.saveCachedProfile(it)
        }
        DebugLog.i("MainViewModel", "GETCONF granted — keep main VPN, no HTTP recheck")
    }

    private fun hasVpnAccessForProfile(p: UserProfile?): Boolean {
        if (p == null) return true
        if (p.is_admin) return true
        return p.subscription.is_active
    }

    /** Есть чем нарисовать «Оплачено» / пробный / бессрочно — без фейка «Подписка активна». */
    private fun profileHasPaidUi(p: UserProfile): Boolean {
        if (p.is_admin) return true
        val s = p.subscription
        if (!s.is_active) return false
        if (s.plan_type == "unlimited" || s.plan_type == "trial" || s.plan_type == "test") return true
        return s.days_left > 0 || !s.expires_at.isNullOrBlank()
    }

    /** Main VPN уже поднят: сервер режет канал. Не гасим сами из stale-кеша «нет». */
    private fun shouldIgnoreInactiveAfterGetconf(profile: UserProfile): Boolean {
        if (hasVpnAccessForProfile(profile)) return false
        if (bootstrapVpnMode || silentBootstrapSync) return false
        return repo.isMainVpnTunnelUp()
    }

    private fun shouldKeepGetconfSessionDespiteInactiveProfile(profile: UserProfile): Boolean =
        shouldIgnoreInactiveAfterGetconf(profile)

    /** Обновить UI; при истёкшей подписке на сервере — отключить main VPN. */
    private suspend fun refreshWifiSubscriptionProfile(): Boolean {
        val result = if (repo.isOnMobileData()) {
            if (!repo.isMainVpnTunnelUp()) return false
            repo.fetchProfileLiveViaUser()
        } else {
            repo.fetchAndSaveProfileViaSync()
        }
        return result.fold(
            onSuccess = { profile ->
                applyServerProfile(profile, force = true)
                DebugLog.i(
                    "MainViewModel",
                    "subscription refresh active=${profile.subscription.is_active} mobile=${repo.isOnMobileData()}",
                )
                true
            },
            onFailure = { e ->
                DebugLog.w("MainViewModel", "subscription refresh: ${e.message}")
                false
            },
        )
    }

    private fun applyServerProfile(profile: UserProfile, force: Boolean = false) {
        val current = _profile.value
        if (current?.id == profile.id && current.payment_previews != profile.payment_previews) {
            _profile.value = current.copy(payment_previews = profile.payment_previews)
        }
        if (!force && shouldDeferProfileUntilSync()) {
            repo.saveCachedProfile(profile)
            return
        }
        val currentPaid = _profile.value?.let { profileHasPaidUi(it) } == true
        val incomingPaid = profileHasPaidUi(profile)
        // После оплаты тумблер мог подтянуть stale client_sync «нет» с force=true — VPN живой, UI ломался.
        if (currentPaid && !incomingPaid && !force) {
            DebugLog.i("MainViewModel", "keep paid UI — ignore inactive profile without force")
            return
        }
        if (currentPaid && !incomingPaid && force && getconfGrantedThisVpnSession) {
            DebugLog.i("MainViewModel", "keep paid UI after GETCONF — ignore inactive force profile")
            return
        }
        if (currentPaid && !incomingPaid && force &&
            (_paymentState.value == PaymentUiState.COMPLETED || _paymentState.value == PaymentUiState.WAITING)
        ) {
            DebugLog.i("MainViewModel", "keep paid UI during payment — ignore inactive force profile")
            return
        }
        if (shouldKeepGetconfSessionDespiteInactiveProfile(profile)) {
            DebugLog.i("MainViewModel", "keep GETCONF session — ignore inactive profile")
            return
        }
        // Сессию удалили с сервера — не разлогиниваем: перерегистрируем устройство.
        val sid = _sessionDeviceId.value ?: repo.getSessionDeviceId()
        if (!sid.isNullOrBlank() && !sid.startsWith("boot:") && profile.devices.none { it.id == sid }) {
            DebugLog.w("MainViewModel", "current session missing in profile — re-register, keep login")
            _profile.value = profile
            viewModelScope.launch {
                runCatching { recoverMissingDeviceSession() }
                    .onFailure { e -> DebugLog.w("MainViewModel", "session recover: ${e.message}") }
            }
            if (profileHasPaidUi(profile) || profile.is_admin || profile.subscription.is_active) {
                repo.markLiveProfileApplied()
            }
            if (silentBootstrapSync || bootstrapVpnMode || WdttTunnelManager.isBootstrapMode()) {
                if (hasVpnAccessForProfile(profile)) repo.setVpnAccessDenied(false)
                else repo.setVpnAccessDenied(true)
                return
            }
            // дальше — подписка/VPN как обычно
        } else {
            _profile.value = profile
            if (profileHasPaidUi(profile) || profile.is_admin || profile.subscription.is_active) {
                repo.markLiveProfileApplied()
            }
            if (silentBootstrapSync || bootstrapVpnMode || WdttTunnelManager.isBootstrapMode()) {
                if (hasVpnAccessForProfile(profile)) repo.setVpnAccessDenied(false)
                else repo.setVpnAccessDenied(true)
                return
            }
        }
        val hasAccess = hasVpnAccessForProfile(profile)
        if (hasAccess) {
            repo.setVpnAccessDenied(false)
            repo.markLiveProfileApplied()
        } else {
            repo.setVpnAccessDenied(true)
        }
        val vpnFullyUp = _vpnState.value == VpnState.CONNECTED ||
            (SilentVpnService.isRunning && repo.isMainVpnApiReady())
        if (pendingConnectAfterSubscriptionRefresh && hasAccess) {
            pendingConnectAfterSubscriptionRefresh = false
            _vpnError.value = null
            if (_vpnState.value == VpnState.DISCONNECTED) {
                DebugLog.i("MainViewModel", "subscription restored — auto reconnect")
                connect(appContext)
                return
            }
            if (_vpnState.value == VpnState.CONNECTING && !SilentVpnService.isRunning) {
                DebugLog.i("MainViewModel", "subscription restored during connect — continue")
            }
        } else if (hasAccess && _vpnError.value == subscriptionRequiredMessage() && !vpnFullyUp) {
            _vpnError.value = null
        }
        if (vpnFullyUp && !hasAccess) {
            if (awaitingGetconfAccess) {
                DebugLog.i("MainViewModel", "GETCONF still confirming — ignore inactive cache")
                return
            }
            MobileSyncLog.w(
                "profile",
                "subscription inactive on server — disconnect VPN sub=${profile.subscription.plan_type}",
            )
            _vpnError.value = subscriptionRequiredMessage()
            viewModelScope.launch { disconnect(appContext) }
        }
    }

    /** Слот сессии пропал в /me — создать заново, токены не трогаем. */
    private suspend fun recoverMissingDeviceSession() {
        if (!repo.isLoggedIn()) return
        if (!repo.hasSessionFingerprint()) {
            runCatching { repo.startNewSession() }
        }
        val boot = repo.getBootstrapHash()
        val res = repo.withUserBackendApi {
            repo.getApi().registerDevice(
                DeviceRegisterRequest(
                    repo.getDeviceDisplayName(),
                    repo.getApiDeviceType(),
                    repo.getDeviceFingerprint(),
                    null,
                    boot,
                    repo.getPreferredServer(),
                ),
            )
        }
        if (!res.isSuccessful) {
            DebugLog.w("MainViewModel", "recover session register HTTP ${res.code()}")
            return
        }
        val cfg = res.body() ?: return
        repo.saveSessionDeviceId(cfg.device_id)
        repo.cacheVpnConfig(Gson().toJson(cfg))
        _sessionDeviceId.value = cfg.device_id
        DebugLog.i("MainViewModel", "session recovered device_id=${cfg.device_id.take(8)}…")
    }

    private fun subscriptionRequiredMessage() =
        "Пробный период закончился. Оформите подписку в меню → Подписка."

    private fun connectFailureMessage(raw: String?): String {
        if (!hasVpnAccess() && (raw.isNullOrBlank() || repo.isPublicConnectFailure(raw))) {
            return subscriptionRequiredMessage()
        }
        return raw ?: "Ошибка подключения"
    }

    private fun isSubscriptionAccessError(message: String): Boolean {
        val lower = message.lowercase()
        return lower.contains("подписка недействительна") ||
            lower.contains("срок пароля истёк") ||
            lower.contains("срок действия пароля") ||
            (lower.contains("истёк") && lower.contains("парол")) ||
            lower.contains("доступ запрещён") ||
            lower.contains("no_subscription")
    }

    private fun markLocalSubscriptionInactive() {
        repo.setVpnAccessDenied(true)
        val p = _profile.value ?: repo.getCachedProfile() ?: return
        val next = p.copy(
            subscription = p.subscription.copy(is_active = false, days_left = 0),
        )
        repo.saveCachedProfile(next)
        _profile.value = next
        DebugLog.i("MainViewModel", "local subscription marked inactive")
    }

    private fun isBootstrapFatalError(message: String): Boolean {
        val lower = message.lowercase()
        return lower.contains("vpn-клиент завершился") ||
            lower.contains("несовместимый wrap") ||
            lower.contains("неверный пароль") ||
            lower.contains("не найден") ||
            lower.contains("binary_error") ||
            lower.contains("circuit_breaker")
    }

    private fun isIgnoredVpnError(message: String?): Boolean {
        if (message.isNullOrBlank()) return true
        val lower = message.lowercase()
        return lower.contains("cancel") ||
            lower.contains("cancellation") ||
            lower.contains("standalonecoroutine")
    }

    private fun shouldSurfaceConnectFailure(t: Throwable): Boolean {
        if (t is CancellationException) return false
        return !isIgnoredVpnError(t.message)
    }

    /** Только для bootstrap-VPN на экране входа: хеш + device_id boot:… + Endpoint живой соты. */
    private fun bootstrapLaunchConfig(config: VpnConfig): VpnConfig {
        val withHash = applyBootstrapHash(config)
        val cells = BootstrapOverlayPolicy.cellIpsFromUrls(
            SilentRepository.BAKED_STANDBY_API_URLS + repo.standbyApiUrlsForOverlay(),
        )
        val overlay = BootstrapOverlayPolicy.pick(
            hiveIp = BootstrapVpnConfig.SERVER_HOST,
            hivePort = BootstrapVpnConfig.SERVER_PORT,
            cellIps = cells,
        )
        val relocated = withHash.copy(server_ip = overlay.ip, server_port = overlay.port)
        if (relocated.device_id.startsWith("boot:")) return relocated
        val fp = repo.getOrCreatePreLoginFingerprint()
        return relocated.copy(device_id = "boot:$fp")
    }

    private fun applyBootstrapHash(config: VpnConfig): VpnConfig {
        val hashes = config.vk_hashes.filter { it.isNotBlank() }
        if (hashes.isNotEmpty()) return config
        val boot = repo.getBootstrapHash() ?: return config
        return config.copy(vk_hashes = listOf(boot))
    }

    private fun parseError(body: String): String? {
        if (body.isBlank()) return null
        return Regex(""""detail"\s*:\s*"([^"]+)"""").find(body)?.groupValues?.get(1)
            ?: body.take(120)
    }
}
