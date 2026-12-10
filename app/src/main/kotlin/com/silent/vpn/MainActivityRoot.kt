package com.silent.vpn

import android.content.Intent
import android.net.VpnService
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.silent.vpn.ui.qr.QrConfirmSheet
import com.silent.vpn.ui.screens.LoginScreen
import com.silent.vpn.ui.screens.MainScreen
import com.silent.vpn.ui.screens.VpnState
import com.silent.vpn.ui.theme.AppearanceMode
import com.silent.vpn.ui.theme.resolveThemePalette
import com.silent.vpn.ui.theme.DarkSystemBarStrip
import com.silent.vpn.ui.theme.SilentTheme
import com.silent.vpn.util.LocalIsTv
import com.silent.vpn.vpn.WdttTunnelManager
import kotlinx.coroutines.delay
import android.app.Activity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import com.silent.vpn.vk.VkOAuthActivity

/** Основной UI — монтируется только после splash, чтобы не блокировать первый кадр ViewModel-ом. */
@Composable
fun MainActivityRoot(
    activity: MainActivity,
    vm: MainViewModel,
    isTv: Boolean,
    vpnPermissionGranted: MutableState<Boolean>,
    pendingBootstrapAfterPermission: MutableState<Boolean>,
    onLaunchVpnPermission: (Intent) -> Unit,
    onLaunchApkInstall: (Intent) -> Unit,
    initialIntent: Intent?,
) {
    val screen by vm.screen.collectAsState()
    val profile by vm.profile.collectAsState()
    val sessionsError by vm.sessionsError.collectAsState()
    val vpnState by vm.vpnState.collectAsState()
    val theme by vm.theme.collectAsState()
    val authLoading by vm.authLoading.collectAsState()
    val authError by vm.authError.collectAsState()
    val vpnError by vm.vpnError.collectAsState()
    val regDone by vm.regDone.collectAsState()
    val regEmail by vm.regEmail.collectAsState()
    val statusMsg by vm.statusMsg.collectAsState()
    val bootstrapConnecting by vm.bootstrapConnecting.collectAsState()
    val bootstrapReady by vm.bootstrapReady.collectAsState()
    val bootstrapSecondsLeft by vm.bootstrapSecondsLeft.collectAsState()
    val vkAccountBusy by vm.vkAccountBusy.collectAsState()
    val vkAccountMsg by vm.vkAccountMsg.collectAsState()
    val sessionDeviceId by vm.sessionDeviceId.collectAsState()
    val updateInfo by vm.updateInfo.collectAsState()
    val updateProgress by vm.updateProgress.collectAsState()
    val updateDownloading by vm.updateDownloading.collectAsState()
    val forgotSent by vm.forgotSent.collectAsState()
    val qrPayload by vm.qrPayload.collectAsState()
    val qrWaiting by vm.qrWaiting.collectAsState()
    val qrExpired by vm.qrExpired.collectAsState()
    val qrStatusText by vm.qrStatusText.collectAsState()
    val qrPending by vm.qrPending.collectAsState()
    val qrConfirmBusy by vm.qrConfirmBusy.collectAsState()
    val qrConfirmError by vm.qrConfirmError.collectAsState()
    val bootstrapExpired by vm.bootstrapExpired.collectAsState()
    val pendingReferralCode by vm.pendingReferralCode.collectAsState()
    val paymentState by vm.paymentState.collectAsState()
    val shopPlans by vm.shopPlans.collectAsState()
    val paymentProvider by vm.paymentProvider.collectAsState()
    val paymentBusyPlan by vm.paymentBusyPlan.collectAsState()
    val openSubscriptionMenu by vm.openSubscriptionMenu.collectAsState()
    val subscriptionProbeActive by vm.subscriptionProbeActive.collectAsState()

    LaunchedEffect(Unit) {
        activity.handleTileConnectIntent(initialIntent)
        activity.handleReferralDeepLink(initialIntent)
        activity.handlePaymentDeepLink(initialIntent)
        activity.handleQrDeepLink(initialIntent)
    }

    LaunchedEffect(vpnPermissionGranted.value) {
        if (vpnPermissionGranted.value) {
            vpnPermissionGranted.value = false
            vm.connect(activity)
        }
    }

    LaunchedEffect(screen) {
        if (screen != AppScreen.LOGIN) return@LaunchedEffect
        if (isTv) delay(150)
        vm.reconcileLoginBootstrapSession(activity)
        val prep = VpnService.prepare(activity)
        if (prep != null) {
            pendingBootstrapAfterPermission.value = true
            WdttTunnelManager.traceApp("vpn_permission", "запрос разрешения VPN у системы")
            onLaunchVpnPermission(prep)
        } else {
            WdttTunnelManager.traceApp("vpn_permission", "разрешение VPN уже есть")
            vm.ensureBootstrapForAuthFlow(activity)
        }
    }

    CompositionLocalProvider(LocalIsTv provides isTv) {
        var appearanceDark by remember { mutableStateOf(vm.repository.getAppearanceMode() == "dark") }
        // CALL IN: запасной вход через аккаунт VK. Успех включает запасной путь,
        // отказ оставляет основной (VK Teams) без изменений.
        val vkLoginLauncher = rememberLauncherForActivityResult(
            ActivityResultContracts.StartActivityForResult(),
        ) { result ->
            if (result.resultCode == Activity.RESULT_OK) {
                val token = result.data?.getStringExtra(VkOAuthActivity.EXTRA_ACCESS_TOKEN)
                val userId = result.data?.getLongExtra(VkOAuthActivity.EXTRA_USER_ID, 0L) ?: 0L
                vm.onVkAccountLinked(token, userId, activity)
            } else {
                vm.onVkLoginFailed(result.data?.getStringExtra(VkOAuthActivity.EXTRA_ERROR), activity)
            }
        }
        val appearanceMode = if (appearanceDark) AppearanceMode.DARK else AppearanceMode.LIGHT
        SilentTheme(themeData = theme, darkTheme = appearanceDark) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        if (appearanceDark) DarkSystemBarStrip
                        else MaterialTheme.colorScheme.background,
                    ),
            ) {
                when (screen) {
                    AppScreen.LOGIN -> LoginScreen(
                        theme = theme,
                        initialEmail = vm.lastEmail,
                        initialPassword = vm.lastPassword,
                        initialRememberMe = vm.rememberMe,
                        initialReferralOrPromo = pendingReferralCode,
                        forgotSent = forgotSent,
                        onLogin = { email, password, remember ->
                            vm.login(email, password, remember, activity)
                        },
                        onRegister = { email, password, remember, referral ->
                            vm.register(email, password, remember, referral)
                        },
                        onForgotPassword = vm::forgotPassword,
                        onClearForgotSent = vm::clearForgotSent,
                        loading = authLoading,
                        error = authError,
                        regDone = regDone,
                        regEmail = regEmail,
                        statusMsg = statusMsg,
                        bootstrapConnecting = bootstrapConnecting,
                        bootstrapReady = bootstrapReady,
                        bootstrapSecondsLeft = bootstrapSecondsLeft,
                        bootstrapExpired = bootstrapExpired,
                        onClearError = vm::clearAuthError,
                        onRegDoneDismiss = vm::dismissRegDone,
                        onSyncBootstrap = {
                            vm.reconcileLoginBootstrapSession(activity)
                            vm.ensureBootstrapForAuthFlow(activity)
                        },
                        vkAccountReady = vm.vkAccountReady,
                        vkAccountBusy = vkAccountBusy,
                        vkAccountMsg = vkAccountMsg,
                        onCallIn = {
                            if (vm.vkAccountReady) {
                                vm.vkAccountLogout(activity)
                            } else {
                                vkLoginLauncher.launch(vm.vkLoginIntent(activity))
                            }
                        },
                        onCloseApp = {
                            vm.shutdownBeforeExit(activity)
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                                activity.finishAndRemoveTask()
                            } else {
                                activity.finishAffinity()
                            }
                        },
                        appearanceMode = appearanceMode,
                        qrPayload = qrPayload,
                        qrWaiting = qrWaiting,
                        qrExpired = qrExpired,
                        qrStatusText = qrStatusText,
                        onStartQrSession = { vm.startQrLoginSession(activity) },
                        onRefreshQr = { vm.startQrLoginSession(activity, forceRefresh = true) },
                        onStopQr = vm::stopQrLogin,
                        onToggleAppearance = {
                            val next = vm.repository.toggleAppearanceMode()
                            appearanceDark = next == "dark"
                        },
                    )
                    AppScreen.MAIN -> MainScreen(
                        profile = profile,
                        vpnState = vpnState,
                        theme = theme,
                        repo = vm.repository,
                        sessionDeviceId = sessionDeviceId,
                        sessionsError = sessionsError,
                        vpnError = vpnError,
                        subscriptionProbeActive = subscriptionProbeActive,
                        onToggle = {
                            when (vpnState) {
                                VpnState.DISCONNECTED -> {
                                    val prep = VpnService.prepare(activity)
                                    if (prep != null) onLaunchVpnPermission(prep)
                                    else vm.connect(activity)
                                }
                                VpnState.CONNECTED -> vm.disconnect(activity)
                                VpnState.CONNECTING, VpnState.DISCONNECTING -> Unit
                            }
                        },
                        onLogout = { vm.logout(activity) },
                        onClearVpnError = vm::clearVpnError,
                        onCheckPromo = vm::checkPromo,
                        onLoadReferral = vm::loadReferral,
                        onInitPayment = vm::initPayment,
                        onPreviewPayment = vm::previewPayment,
                        paymentState = paymentState,
                        shopPlans = shopPlans,
                        paymentProvider = paymentProvider,
                        paymentBusyPlan = paymentBusyPlan,
                        onRefreshShopPlans = vm::refreshShopPlans,
                        openSubscriptionMenu = openSubscriptionMenu,
                        onSubscriptionMenuOpened = vm::consumeOpenSubscriptionMenu,
                        onStartPaymentPoll = vm::startPaymentPoll,
                        onResetPaymentState = vm::resetPaymentState,
                        onOpenUrl = { url ->
                            com.silent.vpn.util.PaymentBrowser.openPaymentUrl(activity, url)
                        },
                        onShowError = vm::showError,
                        onRenameDevice = vm::renameDevice,
                        onDeleteDevice = { deviceId, onResult ->
                            vm.deleteDevice(deviceId) { ok, msg ->
                                if (ok && msg == "__logout__") {
                                    vm.logout(activity)
                                    onResult(true, null)
                                } else {
                                    if (!ok && msg != null) vm.showError(msg)
                                    onResult(ok, msg)
                                }
                            }
                        },
                        onDevicesScreenActive = vm::setSessionsScreenActive,
                        onVpnProfilePolling = vm::setVpnProfilePolling,
                        updateInfo = updateInfo,
                        updateDownloading = updateDownloading,
                        updateProgress = updateProgress,
                        onUpdateClick = {
                            vm.downloadAndInstallUpdate(activity, onLaunchApkInstall)
                        },
                        onUpdatePolling = vm::setUpdatePolling,
                        appearanceMode = appearanceMode,
                        onToggleAppearance = {
                            val next = vm.repository.toggleAppearanceMode()
                            appearanceDark = next == "dark"
                        },
                        onEnsureOlcrtcApi = { providers ->
                            vm.cancelPendingOlcrtcConnectForApply()
                            vm.ensureOlcrtcConfigApi(activity, *providers)
                        },
                    )
                }
                val palette = theme.resolveThemePalette(appearanceMode)
                QrConfirmSheet(
                    visible = qrPending != null && !isTv,
                    theme = theme,
                    fg = palette.fg,
                    hint = palette.hint,
                    red = palette.red,
                    bg = palette.bg,
                    primaryBtnBg = palette.primaryBtnBg,
                    primaryBtnFg = palette.primaryBtnFg,
                    busy = qrConfirmBusy,
                    error = qrConfirmError,
                    loggedIn = screen == AppScreen.MAIN || vm.repository.isLoggedIn(),
                    onConfirm = { vm.confirmPendingQr(activity) },
                    onDismiss = vm::dismissQrConfirm,
                )
            }
        }
    }
}
