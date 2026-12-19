import SwiftUI
import UIKit
import Combine
import Network
import NetworkExtension

enum MenuPage: String {
    case root, subscription, exclusions, dns, server, bonuses, devices, support, about
}

enum PaymentUi { case idle, preparing, waiting, success, failed, timeout }

@MainActor
final class MainViewModel: ObservableObject {
    @Published var vpnState: VpnState = .disconnected
    @Published var profile: UserProfile?
    @Published var sessionsError = ""
    private var sessionsVersion = 0
    private var sessionsFetching = false
    private var sessionsMutation = false
    @Published var theme: ThemeData?
    @Published var errorMessage: String?
    @Published var loggedIn = false
    @Published private(set) var savedAccountPending = false
    @Published private(set) var networkAvailable: Bool?
    @Published private(set) var retryingSavedAccount = false
    @Published private(set) var launchStage: ConnectionStage? = .configuration
    @Published var authLoading = false
    @Published var authLoadingTitle = "Вход…"
    @Published var showVkLogin = false
    @Published private(set) var vkBusy = false
    private var accountCallsTask: Task<Void, Never>?
    @Published var vkMessage = ""
    /// Аккаунт VK привязан (запасной путь включён). Управляет цветом CALL IN.
    @Published private(set) var vkAccountOn = VkSession.usesAccount
    @Published var authError: String?
    @Published var bootstrapDeadline: Date?
    @Published var bootstrapStarting = false
    @Published private(set) var bootstrapReconnecting = false
    @Published private(set) var bootstrapFailed = false
    @Published private(set) var bootstrapExpired = false
    @Published private(set) var bootstrapMailReady = false
    @Published private(set) var connectionLog: [VPNLogEntry] = []
    @Published private(set) var connectionLogSessionID = VPNLog.currentSessionID()
    @Published private(set) var registrationEmail: String?
    @Published private(set) var verificationNotice: String?
    @Published private(set) var verificationResending = false
    @Published var forgotSent = false
    @Published var darkMode = LocalStore.appearanceDark

    @Published var menuOpen = false
    @Published var menuPage: MenuPage = .root

    @Published var plans: [ShopPlan] = []
    @Published var paymentProvider = "yumoney"
    @Published var paymentChoicePlan: String?
    @Published var tier = 3
    @Published var payment: PaymentUi = .idle
    @Published var busyPlan: String?
    @Published var paymentError: String?
    @Published var showSubscriptionShop = false
    @Published var renewalPreview: PaymentPreview?
    @Published var renewalPlan: String?

    @Published var referral: ReferralInfo?
    @Published var promoCode = ""
    @Published var promoMsg = ""
    @Published var copyMsg = ""

    @Published var dnsPreset = LocalStore.dnsPreset
    @Published var customDns = LocalStore.customDns
    @Published var dnsHint = ""

    @Published private(set) var servers = ServerCatalog.fixedList
    @Published private(set) var selectedServer = LocalStore.preferredServer
    @Published var serverHint = ""

    @Published var siteRules: [String] = LocalStore.siteRules
    @Published var sitesWhitelist = LocalStore.sitesWhitelist
    @Published var siteDraft = ""
    @Published var russianDirect = RussianServices.enabled
    @Published var russianBusy = false
    @Published private(set) var russianListReceived = false

    private let api = APIService.shared
    private var logoutTask: Task<Void, Never>?
    private var pollTask: Task<Void, Never>?
    private var paymentTask: Task<Void, Never>?
    private var paymentTunnelActive = false
    private var paymentCleanupActive = false
    private var savedMainForPayment: TunnelConfig?
    private var preparedPaymentRoute: PaymentRouteReservation<(base: String, preview: PaymentPreview)>?
    private let paymentRestoreKey = "ios-payment-main-restore"
    private let vpn = VpnManager.shared
    private var siteRoutingUpdate: Task<Void, Never>?
    private var vpnObserver: AnyCancellable?
    private var bootstrapActive = false
    private var bootstrapAttempted = false
    private var bootstrapCell = BootstrapLaunch.cellHosts.firstIndex(of:
        UserDefaults.standard.string(forKey: "ios-bootstrap-cell-host") ?? "") ?? 0
    @Published private var vpnActionInProgress = false
    var canLogout: Bool {
        !retryingSavedAccount && !vpnActionInProgress && paymentTask == nil && !paymentTunnelActive && !paymentCleanupActive
    }
    private var connectedAt: Date?
    private var canRecoverTunnel = false
    private var didStartInitialData = false
    private var restartExpiredLoginOnOpen = false
    private let networkMonitor = NWPathMonitor()
    private var tunnelRecovery: Task<Void, Never>?
    private var serverSelectionVersion = 0
    private var prefetchTask: Task<Void, Never>?
    private var serverConfigCache: ServerConfigCache?
    private let serverConfigCacheKey = "ios-server-configs-v1"

    /// Слот для временного VPN: звонок аккаунта (запасной) или слот VK Teams.
    private var bootstrapHash: String { VkSession.bootstrapHash }
    private let bootstrapPassword: String = {
        guard let encoded = Bundle.main.object(forInfoDictionaryKey: "SilentBootstrapTransport") as? String,
              let bytes = Data(base64Encoded: encoded), let password = String(data: bytes, encoding: .utf8) else { return "" }
        return password
    }()
    private let bootstrapCacheKey = "ios-vpn-bootstrap-config"

    var palette: Palette { Palette.resolve(theme: theme, dark: darkMode) }
    var hasAccess: Bool { profile?.is_admin == true || profile?.subscription.is_active == true }
    var routingControlsLocked: Bool { russianBusy || vpnState == .connecting || vpnState == .reconnecting || vpnState == .disconnecting }
    var sessionDeviceId: String? {
        guard let profile else { return nil }
        if let id = profile.current_device_id,
           profile.devices.contains(where: { $0.id == id }) { return id }
        if let id = UserDefaults.standard.string(forKey: "vpn-session-\(profile.id)"),
           profile.devices.contains(where: { $0.id == id }) { return id }
        guard let config = AppIdentity.readTunnelConfig(), config.bootstrapDuration == nil,
              profile.devices.contains(where: { $0.id == config.deviceId }) else { return nil }
        return config.deviceId
    }

    func sessionOnline(_ device: DeviceInfo) -> Bool {
        device.is_connected || (device.id == sessionDeviceId && vpnState == .connected)
    }

    init() {
        logConnection(AppIdentity.buildDescription, key: "app-build")
        theme = api.cachedTheme()
        if !api.isLoggedIn { launchStage = nil }
        vpn.onSceneDiscard = { [weak self] in self?.onSceneDiscard() }
        vpnObserver = vpn.$state.removeDuplicates().sink { [weak self] state in
            self?.onVPNStateChanged(state)
        }
    }

    deinit { networkMonitor.cancel() }

    func sceneDidBecomeActive() async {
        await vpn.prepareForegroundScene()
        guard !didStartInitialData else {
            if bootstrapActive || restartExpiredLoginOnOpen { await vpn.refresh() }
            if restartExpiredLoginOnOpen, vpn.state == .disconnected {
                restartExpiredLoginOnOpen = false
                bootstrapActive = false
                bootstrapDeadline = nil
                bootstrapExpired = false
                bootstrapAttempted = false
                dismissRegistrationConfirmation()
                forgotSent = false
                await startBootstrap()
            }
            await retrySavedAccount()
            return
        }
        didStartInitialData = true
        await startNetworkMonitoring()
        let config = AppIdentity.readTunnelConfig()
        bootstrapActive = config?.bootstrapDuration != nil
        await vpn.refresh()
        if config?.paymentRouting == true || KeychainHelper.get(paymentRestoreKey) != nil {
            bootstrapActive = false
            let account = api.isLoggedIn && networkAvailable != false ? (try? await api.getProfile())?.id : nil
            paymentTunnelActive = true
            await finishPaymentTunnel(account: account)
        } else if bootstrapActive && (!api.isLoggedIn || vpn.state == .disconnected) {
            await stopBootstrap()
        } else if !api.isLoggedIn, vpn.state != .disconnected {
            await vpn.disconnect()
        }
        let launchStarted = ProcessInfo.processInfo.systemUptime
        let startedOffline = networkAvailable == false
        await loadInitialData()
        logConnection("Подготовка приложения завершена · \(elapsedConnectionTime(since: launchStarted))", key: "launch-duration")
        if savedAccountPending {
            launchStage = nil
            if startedOffline { await retrySavedAccount() }
            return
        }
        if launchStage != nil {
            launchStage = .complete
            try? await Task.sleep(nanoseconds: 260_000_000)
            launchStage = nil
        }
        await loadAppearanceAndServers()
    }

    private func startNetworkMonitoring() async {
        await withCheckedContinuation { (firstPath: CheckedContinuation<Void, Never>) in
            networkMonitor.pathUpdateHandler = { [weak self] path in
                let available = path.status != .unsatisfied
                Task { @MainActor [weak self] in
                    guard let self else { return }
                    let previous = self.networkAvailable
                    self.networkAvailable = available
                    if previous == nil { firstPath.resume() }
                    if previous == false && available && UIApplication.shared.applicationState == .active {
                        await self.retrySavedAccount()
                    }
                }
            }
            networkMonitor.start(queue: .main)
        }
    }

    private func onSceneDiscard() {
        if bootstrapExpired { restartExpiredLoginOnOpen = true }
        preparedPaymentRoute = nil
        canRecoverTunnel = false
        tunnelRecovery?.cancel()
        paymentTask?.cancel()
        savedMainForPayment = nil
        KeychainHelper.delete(paymentRestoreKey)
        logConnection("Приложение закрыто из списка недавних · отключение VPN")
    }

    private func onVPNStateChanged(_ state: VpnState) {
        if vpn.closingDiscardedScene, state == .disconnected || state == .disconnecting {
            vpnState = state
            connectedAt = nil
            russianListReceived = false
            errorMessage = nil
            if state == .disconnected {
                bootstrapActive = false
                bootstrapDeadline = nil
                bootstrapMailReady = false
                bootstrapReconnecting = false
            }
            return
        }
        if paymentTunnelActive {
            if state == .disconnected, payment == .waiting, !paymentCleanupActive {
                Task { await releasePaymentTunnel() }
            }
            return
        }
        if bootstrapActive {
            bootstrapReconnecting = state == .reconnecting
            guard state == .disconnected else { return }
            let error = vpn.readError()
            let expired = bootstrapExpired || (!api.isLoggedIn && bootstrapDeadline.map {
                $0 <= Date() || error == RegistrationTunnelRoute.expiredMessage
            } == true)
            guard expired || !bootstrapStarting else { return }
            bootstrapActive = false
            bootstrapDeadline = nil
            bootstrapMailReady = false
            bootstrapExpired = expired
            bootstrapFailed = !expired
            logConnection(error ?? (expired ? RegistrationTunnelRoute.expiredMessage : "Временный VPN отключён"))
            return
        }
        guard (loggedIn || api.isLoggedIn), !vpnActionInProgress, state != vpnState else { return }
        let wasActive = vpnState == .connected || vpnState == .connecting || vpnState == .reconnecting || connectedAt != nil
        vpnState = state
        if state != .connected { russianListReceived = false }
        if state == .connected { errorMessage = nil }
        if state == .connected, connectedAt == nil {
            connectedAt = Date()
            canRecoverTunnel = true
        }
        if state == .disconnected, wasActive {
            let uptime = connectedAt.map { max(0, Int(Date().timeIntervalSince($0))) }
            connectedAt = nil
            let reason = vpn.readError() ?? "Соединение VPN завершено"
            let duration = uptime.map { " · \($0) с" } ?? ""
            errorMessage = reason
            logConnection(reason + duration, level: .error)
            let shouldRecover = canRecoverTunnel && loggedIn
            canRecoverTunnel = false
            tunnelRecovery?.cancel()
            tunnelRecovery = Task { [weak self] in
                await self?.recoverAfterDisconnect(allowed: shouldRecover)
            }
        }
    }

    private func recoverAfterDisconnect(allowed: Bool) async {
        guard let error = await vpn.lastDisconnectError(), !Task.isCancelled, vpnState == .disconnected else { return }
        logConnection("iOS: \(error.domain) / \(error.code)", level: .error)
        let recoverable: [NEVPNConnectionError] = [.noNetworkAvailable, .unrecoverableNetworkChange, .overslept, .pluginFailed]
        guard allowed, error.domain == NEVPNConnectionErrorDomain,
              let code = NEVPNConnectionError(rawValue: error.code), recoverable.contains(code),
              hasAccess, let config = AppIdentity.readTunnelConfig(), config.bootstrapDuration == nil,
              config.deviceId == sessionDeviceId else { return }
        do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
        guard !Task.isCancelled, vpnState == .disconnected, loggedIn, !vpnActionInProgress else { return }
        guard !paymentTunnelActive, paymentTask == nil else { return }
        vpnActionInProgress = true
        defer { vpnActionInProgress = false; tunnelRecovery = nil }
        vpnState = .reconnecting
        logConnection("iOS остановила расширение. Восстановление VPN")
        do {
            try await vpn.connect(config)
            try await api.checkTunnelGateway()
            guard vpn.state == .connected else { throw APIError.network }
            vpnState = .connected
            connectedAt = Date()
            canRecoverTunnel = true
            errorMessage = nil
            logConnection("Соединение восстановлено", level: .success)
        } catch {
            await vpn.disconnect()
            vpnState = vpn.state
            if !Task.isCancelled {
                errorMessage = "Не удалось восстановить VPN. Подключитесь снова."
                logConnection(errorMessage ?? "Ошибка восстановления", level: .error)
            }
        }
    }

    private func logConnection(_ text: String, level: VPNLogLevel = .info, key: String? = nil) {
        let currentSession = VPNLog.currentSessionID()
        if connectionLogSessionID != currentSession {
            connectionLogSessionID = currentSession
            connectionLog.removeAll()
        }
        connectionLog.append(VPNLogEntry(date: Date(), level: level, source: "Приложение", message: text, key: key))
        if connectionLog.count > 200 { connectionLog.removeFirst() }
    }

    private func beginVPNLogSession() {
        connectionLogSessionID = VPNLog.beginSession()
        connectionLog.removeAll()
        logConnection(AppIdentity.buildDescription, key: "app-build")
    }

    private func beginAuthLogIfNeeded() {
        if vpn.state == .disconnected {
            beginVPNLogSession()
        }
    }

    func clearVPNLog() {
        connectionLog.removeAll()
        VPNLog.clear()
    }

    func expireBootstrap(at deadline: Date) {
        guard !Task.isCancelled, !loggedIn, !api.isLoggedIn, bootstrapActive, !bootstrapStarting,
              bootstrapDeadline == deadline, deadline <= Date() else { return }
        bootstrapExpired = true
    }

    func prepareToCloseExpiredLogin() async -> Bool {
        guard bootstrapExpired, !loggedIn, !api.isLoggedIn else { return false }
        let stopped = await vpn.disconnect()
        return stopped && bootstrapExpired && !loggedIn && !api.isLoggedIn
    }

    private func startBootstrap(registrationRouting: Bool = false, reportFailure: Bool = true,
                                reuseLogSession: Bool = false) async {
        guard !Task.isCancelled else { return }
        guard !bootstrapHash.isEmpty, !loggedIn, (!authLoading || registrationRouting),
              !bootstrapActive, !bootstrapAttempted, !bootstrapExpired else { return }
        if !reuseLogSession { beginVPNLogSession() }
        bootstrapAttempted = true
        bootstrapActive = true
        bootstrapStarting = true
        bootstrapFailed = false
        bootstrapMailReady = false
        if launchStage != nil { launchStage = .configuration }
        defer { bootstrapStarting = false }
        var stage = "Не удалось запустить временный VPN"
        let discardCount = vpn.sceneDiscardCount
        do {
            let cells = [bootstrapCell, (bootstrapCell + 1) % BootstrapLaunch.cellHosts.count]
            var startedLocal = false
            var lastLocalError: Error?
            for cell in cells {
                guard var local = BootstrapLaunch.configuration(hash: bootstrapHash, fingerprint: api.deviceFingerprint,
                                                                 password: bootstrapPassword, cell: cell,
                                                                 registrationRouting: registrationRouting) else { break }
                local.vkAccessToken = VkSession.accessToken
                local.vkAuthMode = VkSession.engineAuthMode
                startedLocal = true
                logConnection("Временный VPN: канал через Соту \(cell + 1)")
                stage = "Не удалось запустить временный VPN"
                do {
                    try await connectBootstrap(local)
                    bootstrapCell = cell
                    UserDefaults.standard.set(local.serverIP, forKey: "ios-bootstrap-cell-host")
                    return
                } catch {
                    lastLocalError = error
                    await vpn.disconnect()
                    try Task.checkCancellation()
                    guard discardCount == vpn.sceneDiscardCount else { throw CancellationError() }
                    guard vpn.state == .disconnected else { throw error }
                    logConnection("Временный VPN: Сота \(cell + 1) не подняла канал", level: .error)
                }
            }
            if startedLocal {
                throw lastLocalError ?? APIError.server("Временный VPN не поднял канал")
            }

            // Слот VK Teams — не хеш звонка: серверу его не отправляем. Основной
            // путь поднимается локально (BootstrapLaunch.configuration), а если
            // обе соты не подняли канал, остаётся только сохранённый конфиг.
            let serverBootstrap = !VkSession.usesAccount && bootstrapHash == VkSession.teamsBootstrapSlot
            stage = "Не удалось получить настройки временного VPN"
            var config: TunnelConfig
            do {
                if serverBootstrap { throw APIError.server("Временный VPN не поднял канал") }
                let fresh = try await api.bootstrapConfig(hash: bootstrapHash) { [weak self] message in
                    self?.logConnection("Временный VPN: \(message)")
                }
                config = makeTunnel(fresh, bootstrapDuration: BootstrapLaunch.duration)
            } catch APIError.bootstrapUnavailable(let message) {
                guard let value = KeychainHelper.get(bootstrapCacheKey), let data = Data(base64Encoded: value),
                      let saved = try? JSONDecoder().decode(BootstrapCache.self, from: data),
                      saved.config.deviceId == "boot:\(api.deviceFingerprint)",
                      saved.config.hashes.contains(bootstrapHash),
                      saved.savedAt > Date().addingTimeInterval(-86_400) else {
                    throw APIError.server(message)
                }
                logConnection("Сервер конфигурации недоступен. Используем сохранённые настройки временного VPN")
                // Сохранённый конфиг может нести старые хеши: приводим к текущему слоту и режиму.
                config = saved.config
                config.hashes = [VkSession.bootstrapHash]
                config.vkAccessToken = VkSession.accessToken
                config.vkAuthMode = VkSession.engineAuthMode
            }
            stage = "Не удалось запустить временный VPN"
            guard discardCount == vpn.sceneDiscardCount else { throw CancellationError() }
            config.registrationRouting = registrationRouting ? true : nil
            config.paymentRouting = nil
            if registrationRouting { config.dns = RegistrationTunnelRoute.internetDNS }
            try await connectBootstrap(config)
        } catch {
            await vpn.disconnect()
            bootstrapActive = false
            if error is CancellationError { return }
            bootstrapFailed = true
            let message = "\(stage). \(error.localizedDescription)"
            if reportFailure { authError = message }
            logConnection(message, level: .error)
        }
    }

    private func connectBootstrap(_ config: TunnelConfig) async throws {
        let started = ProcessInfo.processInfo.systemUptime
        if launchStage != nil { launchStage = .tunnel }
        try await vpn.connect(config)
        let deadline = Date().addingTimeInterval(TimeInterval(config.bootstrapDuration ?? BootstrapLaunch.duration))
        if launchStage != nil { launchStage = .data }
        guard vpn.state == .connected else { throw APIError.network }
        var gatewayReady = false
        for attempt in 0..<4 {
            guard vpn.state == .connected else { throw APIError.network }
            do {
                try await api.checkTunnelGateway()
                gatewayReady = true
                break
            } catch {
                if attempt == 3 { break }
                try await Task.sleep(nanoseconds: 1_000_000_000)
            }
        }
        bootstrapDeadline = deadline
        bootstrapMailReady = config.registrationRouting == true
        if let data = try? JSONEncoder().encode(BootstrapCache(savedAt: Date(), config: config)) {
            KeychainHelper.set(data.base64EncodedString(), key: bootstrapCacheKey)
        }
        logConnection(config.registrationRouting == true
                      ? "Временный VPN для почты · маршрут включён"
                      : (gatewayReady
                         ? "Временный VPN готов: шлюз ответил · \(elapsedConnectionTime(since: started))"
                         : "Временный VPN подключён, шлюз ещё не ответил · \(elapsedConnectionTime(since: started))"),
                      level: .success)
    }

    private func stopBootstrap() async {
        guard bootstrapActive else { return }
        bootstrapStarting = true
        await vpn.disconnect()
        bootstrapDeadline = nil
        bootstrapMailReady = false
        bootstrapReconnecting = false
        bootstrapActive = false
        bootstrapStarting = false
    }

    func retryBootstrap() async {
        guard !authLoading, !bootstrapStarting, !loggedIn, !bootstrapExpired else { return }
        authError = nil
        if registrationEmail != nil {
            if !bootstrapActive { bootstrapCell = (bootstrapCell + 1) % BootstrapLaunch.cellHosts.count }
            await prepareRegistrationInternet()
        } else if !bootstrapActive {
            bootstrapAttempted = false
            bootstrapCell = (bootstrapCell + 1) % BootstrapLaunch.cellHosts.count
            await startBootstrap()
        }
    }

    private func showEmailConfirmation(_ address: String) async {
        registrationEmail = address
        verificationNotice = nil
        await prepareRegistrationInternet()
    }

    private func prepareRegistrationInternet() async {
        guard registrationEmail != nil, !bootstrapStarting, !bootstrapExpired else { return }
        let discardCount = vpn.sceneDiscardCount
        await vpn.refresh()
        guard discardCount == vpn.sceneDiscardCount, registrationEmail != nil,
              !bootstrapStarting, !bootstrapExpired else { return }
        if vpn.state != .disconnected {
            guard bootstrapActive, vpn.state == .connected else {
                bootstrapFailed = true
                return
            }
            if bootstrapMailReady { return }
            // includeAllNetworks belongs to the profile used to start the
            // connection. Stop the API-only profile before launching Mail.
            let previousDeadline = bootstrapDeadline
            bootstrapDeadline = nil
            bootstrapStarting = true
            let stopped = await vpn.disconnect()
            bootstrapStarting = false
            guard discardCount == vpn.sceneDiscardCount, !bootstrapExpired,
                  registrationEmail != nil else { return }
            guard stopped else {
                bootstrapDeadline = previousDeadline
                bootstrapFailed = true
                logConnection("Не удалось переключить временный VPN для почты", level: .error)
                return
            }
        }
        bootstrapActive = false
        bootstrapDeadline = nil
        bootstrapAttempted = false
        await startBootstrap(registrationRouting: true)
    }

    func toggleAppearance() {
        darkMode.toggle()
        LocalStore.appearanceDark = darkMode
    }

    private func loadInitialData() async {
        let hadSavedAccount = api.isLoggedIn
        defer {
            if !Task.isCancelled { savedAccountPending = hadSavedAccount && api.isLoggedIn && !loggedIn }
        }
        guard !hadSavedAccount || networkAvailable != false else { return }
        if launchStage != nil, hadSavedAccount, networkAvailable == true {
            guard !Task.isCancelled else { return }
            let tunnelActive = await vpn.isApiTunnelActive()
            guard !Task.isCancelled else { return }
            if !tunnelActive { await startBootstrap(reportFailure: false) }
            guard !Task.isCancelled, !loggedIn else { return }
            var tunnelReady = bootstrapDeadline != nil
            if !tunnelReady { tunnelReady = await vpn.isApiTunnelActive() }
            if tunnelReady {
                await restoreSavedAccount(quickPublicAttempt: false)
                if loggedIn { return }
            }
        }
        let tunnelActive = await vpn.isApiTunnelActive()
        await restoreSavedAccount(quickPublicAttempt: !tunnelActive)
        guard !Task.isCancelled, !loggedIn, !(api.isLoggedIn && networkAvailable == false) else { return }
        if !api.isLoggedIn { launchStage = nil }
        let startLoginTunnel = api.isLoggedIn || VkSession.usesDeviceHashes
        if startLoginTunnel {
            await startBootstrap(reportFailure: false)
        }
        guard !Task.isCancelled, !hadSavedAccount || networkAvailable != false else { return }
        // If bootstrap failed, retain the full public fallback for networks where
        // a reserve API is reachable but TURN is not.
        if bootstrapDeadline != nil || api.isLoggedIn { await restoreSavedAccount() }
    }

    func retrySavedAccount() async {
        guard launchStage == nil, savedAccountPending, networkAvailable == true,
              !retryingSavedAccount, !vpnActionInProgress else { return }
        retryingSavedAccount = true
        bootstrapAttempted = false
        await loadInitialData()
        retryingSavedAccount = false
        if loggedIn { await loadAppearanceAndServers() }
    }

    private func restoreSavedAccount(quickPublicAttempt: Bool = false) async {
        guard api.isLoggedIn, !authLoading else { return }
        if quickPublicAttempt, vpn.state == .disconnected {
            beginVPNLogSession()
            logConnection("Восстановление сохранённого входа")
        }
        authLoading = true
        if launchStage != nil { launchStage = .session }
        defer { authLoading = false }
        do {
            if quickPublicAttempt {
                guard let loaded = try await api.probeSavedProfile() else {
                    logConnection("Быстрый вход напрямую не подтверждён · пробуем временный VPN")
                    return
                }
                try await loadAccount(loadedProfile: loaded)
            } else {
                try await loadAccount()
            }
            authError = nil
        } catch is CancellationError {
            return
        } catch APIError.unauthorized, APIError.http(401, _) {
            api.logout()
            profile = nil
            authError = nil
        } catch {
            logConnection("Не удалось восстановить сохранённый вход · \(error.localizedDescription)", level: .error)
        }
    }

    private func loadAccount(loadedProfile: UserProfile? = nil) async throws {
        authLoadingTitle = "Загрузка аккаунта…"
        let loaded: UserProfile
        if let loadedProfile { loaded = loadedProfile }
        else { loaded = try await api.getProfile(tunnelOnly: bootstrapActive && vpn.state == .connected) }
        try Task.checkCancellation()
        profile = loaded
        selectedServer = UserDefaults.standard.string(forKey: "vpn-server-\(loaded.id)") ?? LocalStore.preferredServer
        rememberLoginSession()
        loadServerConfigCache(account: loaded.id)
        if bootstrapActive, vpn.state == .connected, (loaded.is_admin || loaded.subscription.is_active) {
            // Reuse the account/device-bound transport already accepted by the
            // main connect path. A 15-minute background refresh must not hold
            // the splash screen on an otherwise valid 24-hour cache entry.
            if let cached = cachedServerConfig(selectedServer) {
                rememberConfigSession(cached, account: loaded.id)
            } else {
                do {
                    let config: VpnConfig
                    do {
                        config = try await api.previewVpnConfig(server: selectedServer, tunnelActive: true,
                                                               refreshExpiredToken: true)
                    } catch APIError.http(404, _) {
                        // Legacy servers and a missing device still use the
                        // normal config/register path. A network timeout does
                        // not start a second request to the same failed route.
                        config = try await requestMainConfig(selectedServer, tunnelOnly: true)
                    }
                    try Task.checkCancellation()
                    guard let confirmed = config.selected_server,
                          servers.contains(where: { $0.key == confirmed }) else {
                        throw APIError.server("Сервер не подтвердил стартовую конфигурацию")
                    }
                    saveServerConfig(config, slot: confirmed)
                    if confirmed != selectedServer {
                        storeSelectedServer(confirmed)
                        logConnection("Запрошенный сервер недоступен · выбран доступный сервер")
                    }
                    rememberConfigSession(config, account: loaded.id)
                    logConnection("Конфиг выбранного сервера сохранён")
                } catch is CancellationError {
                    throw CancellationError()
                } catch APIError.unauthorized {
                    throw APIError.unauthorized
                } catch APIError.http(401, let detail) {
                    throw APIError.http(401, detail)
                } catch {
                    logConnection("Не удалось сохранить стартовый конфиг · \(error.localizedDescription)", level: .error)
                }
            }
        }
        try Task.checkCancellation()
        if bootstrapActive { logConnection("Вход выполнен · завершаем временный VPN") }
        await stopBootstrap()
        try Task.checkCancellation()
        loggedIn = true
        bootstrapFailed = false
        scheduleServerPrefetch()
    }

    private func rememberLoginSession() {
        guard let profile, let id = profile.current_device_id, profile.devices.contains(where: { $0.id == id }) else { return }
        UserDefaults.standard.set(id, forKey: "vpn-session-\(profile.id)")
    }

    private func rememberConfigSession(_ config: VpnConfig, account: String) {
        guard let profile, profile.id == account,
              profile.devices.contains(where: { $0.id == config.device_id }) else { return }
        UserDefaults.standard.set(config.device_id, forKey: "vpn-session-\(account)")
    }

    private func loadAppearanceAndServers() async {
        theme = (try? await api.getTheme()) ?? theme
        if loggedIn { await refreshServers() }
    }

    /// CALL IN: запасной вход через аккаунт VK. Если аккаунт уже привязан —
    /// повторное нажатие выходит из ВК и возвращает основной путь (VK Teams).
    func toggleCallIn() async {
        if VkSession.usesAccount {
            await signOutVk()
            return
        }
        await beginVkLogin()
    }

    /// Выход из ВК: следующий CALL IN идёт как первый раз, канал — основной путь.
    private func signOutVk() async {
        await vpn.disconnect()
        VkSession.clear()
        VkLoginSheet.signOutVkSite()
        vkAccountOn = false
        vkMessage = ""
        bootstrapExpired = false
        bootstrapDeadline = nil
        bootstrapAttempted = false
        bootstrapActive = false
        await startBootstrap(reportFailure: false)
    }

    func beginVkLogin() async {
        guard !vkBusy, !authLoading else { return }
        vkMessage = ""
        vkBusy = true
        await vpn.disconnect()
        bootstrapActive = false
        bootstrapDeadline = nil
        bootstrapAttempted = true
        // Время временного канала могло истечь: CALL IN это не блокирует,
        // после входа пользователь продолжает без перезапуска приложения.
        bootstrapExpired = false
        showVkLogin = true
    }

    func completeVkLogin(_ result: Result<VkGrant.Accepted, Error>) async {
        showVkLogin = false
        defer { vkBusy = false }
        switch result {
        case .failure(let error):
            vkMessage = error.localizedDescription
            // Вход отменён или не удался: возвращаемся к основному пути.
            bootstrapAttempted = false
            await startBootstrap(reportFailure: false)
        case .success(let grant):
            do {
                // Звонков аккаунта столько, сколько слотов у основного VPN:
                // каждый даёт наборы TURN своим воркерам, поэтому основной VPN
                // набирает те же воркеры, что и на VK Teams.
                let hashes = try await createAccountCalls(accessToken: grant.accessToken)
                guard !hashes.isEmpty else {
                    vkMessage = "VK не вернул звонок"
                    bootstrapAttempted = false
                    await startBootstrap(reportFailure: false)
                    return
                }
                VkSession.applyAccount(token: grant.accessToken, userId: grant.userId, callHashes: hashes)
                vkAccountOn = VkSession.usesAccount
                vkMessage = ""
                bootstrapExpired = false
                bootstrapDeadline = nil
                bootstrapAttempted = false
                bootstrapActive = false
                await startBootstrap(reportFailure: true)
                // Остальные звонки — в фоне: канал уже поднят, основной VPN
                // дождётся этого же задания и не создаст их второй раз.
                Task { await self.completeAccountCalls() }
            } catch {
                vkMessage = error.localizedDescription
                bootstrapAttempted = false
                await startBootstrap(reportFailure: false)
            }
        }
    }

    /// Звонки аккаунта для запасного пути. Временному каналу хватает одного:
    /// шесть звонков с паузами VK держали включение десятки секунд после пароля.
    /// Недостающие добавит `completeAccountCalls` перед основным VPN.
    private func createAccountCalls(accessToken: String) async throws -> [String] {
        let call = try await VkCallClient.createAccountCall(accessToken: accessToken)
        return [call.hash]
    }

    /// Аккаунт привязан, а звонков меньше, чем слотов у основного VPN:
    /// создаём недостающие, не закрывая уже работающие.
    func completeAccountCalls() async {
        if let running = accountCallsTask {
            await running.value
        }
        guard VkSession.usesAccount, VkSession.missingAccountCalls > 0, VkSession.accessToken != nil else { return }
        let task = Task { await self.fillAccountCalls() }
        accountCallsTask = task
        await task.value
        if accountCallsTask == task { accountCallsTask = nil }
    }

    private func fillAccountCalls() async {
        guard VkSession.usesAccount else { return }
        let missing = VkSession.missingAccountCalls
        guard missing > 0, let token = VkSession.accessToken else { return }
        let have = VkSession.accountCallHashes
        let fresh = (try? await VkCallClient.createMoreHashes(accessToken: token, count: missing)) ?? []
        guard !fresh.isEmpty else { return }
        VkSession.saveAccountCallHashes(have + fresh)
    }

    func login(email: String, password: String, remember: Bool) async {
        guard !authLoading, !bootstrapStarting, !bootstrapExpired else { return }
        authLoading = true
        authLoadingTitle = "Вход…"
        authError = nil
        defer { authLoading = false }
        do {
            await logoutTask?.value
            beginAuthLogIfNeeded()
            logConnection("Вход в аккаунт")
            _ = try await api.login(email: email, password: password)
            LocalStore.rememberMe = remember
            if remember {
                LocalStore.rememberedEmail = email
                LocalStore.rememberedPassword = password
            } else {
                LocalStore.rememberedEmail = ""
                LocalStore.rememberedPassword = ""
            }
            try await loadAccount()
            Task { await loadAppearanceAndServers() }
        } catch APIError.http(403, let detail) where detail == "Подтвердите email перед входом" {
            await showEmailConfirmation(email)
        } catch {
            authError = error.localizedDescription
            logConnection("Вход не завершён")
        }
    }

    func register(email: String, password: String, code: String, remember: Bool) async {
        guard !authLoading, !bootstrapStarting, !bootstrapExpired else { return }
        authLoading = true
        authLoadingTitle = "Создание аккаунта…"
        authError = nil
        registrationEmail = nil
        verificationNotice = nil
        defer { authLoading = false }
        do {
            await logoutTask?.value
            beginAuthLogIfNeeded()
            logConnection("Регистрация аккаунта")
            let entered = try await api.register(email: email, password: password, referralOrPromo: code)
            if remember {
                LocalStore.rememberMe = true
                LocalStore.rememberedEmail = email
                LocalStore.rememberedPassword = password
            }
            if entered {
                try await loadAccount()
                Task { await loadAppearanceAndServers() }
            } else {
                await showEmailConfirmation(email)
            }
        } catch {
            authError = error.localizedDescription
        }
    }

    func dismissRegistrationConfirmation() {
        registrationEmail = nil
        verificationNotice = nil
        authError = nil
    }

    func resendVerification(password: String) async {
        guard let address = registrationEmail, !verificationResending, !password.isEmpty, !bootstrapExpired else { return }
        verificationResending = true
        authError = nil
        verificationNotice = nil
        defer { verificationResending = false }
        do {
            let sent = try await api.resendVerification(email: address, password: password)
            guard registrationEmail == address else { return }
            verificationNotice = sent ? "Почтовый сервер принял письмо. Проверьте «Входящие» и «Спам»." :
                "Email уже подтверждён. Можно войти."
        } catch {
            if registrationEmail == address { authError = error.localizedDescription }
        }
    }

    func forgot(email: String) async {
        guard !authLoading, !bootstrapStarting, !bootstrapExpired else { return }
        authLoading = true
        authLoadingTitle = "Отправка…"
        authError = nil
        defer { authLoading = false }
        do {
            await logoutTask?.value
            beginAuthLogIfNeeded()
            logConnection("Восстановление пароля")
            try await api.forgotPassword(email: email)
            forgotSent = true
        } catch {
            authError = error.localizedDescription
        }
    }

    func logout() {
        guard (loggedIn || savedAccountPending), canLogout else { return }
        vpnActionInProgress = true
        canRecoverTunnel = false
        errorMessage = nil
        menuOpen = false
        if vpnState != .disconnected { vpnState = .disconnecting }
        tunnelRecovery?.cancel()
        prefetchTask?.cancel()
        siteRoutingUpdate?.cancel()
        logoutTask = Task {
            defer {
                logoutTask = nil
                vpnActionInProgress = false
            }
            // Пока туннель жив, серверу хватает двух секунд. После его остановки
            // публичные адреса часто молчат, и выход висел на них до 8 секунд.
            if let access = api.accessToken { await api.logoutSession(access: access) }
            let stopped = await vpn.disconnect()
            vpnState = vpn.state
            guard stopped else {
                errorMessage = "Не удалось отключить VPN. Повторите выход из аккаунта."
                return
            }
            connectedAt = nil
            russianListReceived = false
            beginVPNLogSession()
            api.logout()
            serverConfigCache = nil
            KeychainHelper.delete(serverConfigCacheKey)
            sessionsVersion += 1
            serverSelectionVersion += 1
            bootstrapAttempted = false
            bootstrapActive = false
            bootstrapDeadline = nil
            bootstrapMailReady = false
            bootstrapReconnecting = false
            bootstrapFailed = false
            bootstrapExpired = false
            profile = nil
            savedAccountPending = false
            servers = ServerCatalog.fixedList
            serverHint = ""
            menuOpen = false
            menuPage = .root
            payment = .idle
            loggedIn = false
            await startBootstrap(reuseLogSession: true)
        }
    }

    func toggleVPN() async {
        guard loggedIn, !vpnActionInProgress, !paymentTunnelActive, !paymentCleanupActive, paymentTask == nil else { return }
        prefetchTask?.cancel()
        tunnelRecovery?.cancel()
        vpnActionInProgress = true
        defer { vpnActionInProgress = false }
        errorMessage = nil
        if vpnState == .connected || vpnState == .connecting || vpnState == .reconnecting {
            vpnState = .disconnecting
            russianListReceived = false
            logConnection("Отключение VPN")
            // Report while the tunnel still provides the API route. Do not
            // retain the action lock on public failover after local teardown,
            // or let a detached old disconnect race a new connect.
            canRecoverTunnel = false
            try? await api.disconnect()
            await vpn.disconnect()
            vpnState = vpn.state
            connectedAt = nil
            if vpnState == .disconnected { logConnection("VPN отключён") }
            return
        }
        guard hasAccess else {
            menuOpen = false
            menuPage = .subscription
            return
        }
        beginVPNLogSession()
        vpnState = .connecting
        serverHint = ""
        let preferred = selectedServer
        let title = servers.first(where: { $0.key == preferred })?.title ?? "Выбранный сервер"
        let started = ProcessInfo.processInfo.systemUptime
        logConnection("\(title) · запрос настроек VPN")
        var sessionStarted = false
        var stage = "Не удалось получить настройки VPN"
        let discardCount = vpn.sceneDiscardCount
        do {
            try Task.checkCancellation()
            let cfg: VpnConfig
            let cached = cachedServerConfig(preferred)
            if let cached {
                cfg = cached
                logConnection("Используем сохранённый конфиг выбранного сервера")
            } else {
                cfg = try await fetchMainConfig(preferred)
            }
            try Task.checkCancellation()
            guard discardCount == vpn.sceneDiscardCount else { throw CancellationError() }
            if let profile { UserDefaults.standard.set(cfg.device_id, forKey: "vpn-session-\(profile.id)") }
            logConnection("Конфигурация готова · \(elapsedConnectionTime(since: started))", key: "config-ready")
            if let confirmed = cfg.selected_server?.lowercased(), confirmed != selectedServer,
               servers.contains(where: { $0.key == confirmed }) {
                serverSelectionVersion += 1
                storeSelectedServer(confirmed)
                if let title = servers.first(where: { $0.key == confirmed })?.title {
                    logConnection("API подтвердил другой сервер: \(title)")
                    serverHint = "Запрошенный сервер недоступен. Выбран «\(title)»."
                }
            }
            stage = "Не удалось запустить туннель"
            logConnection("Ожидание ответа сервера VPN")
            // Запасной путь (CALL IN): звонков аккаунта должно быть по числу
            // слотов основного VPN, иначе он наберёт четверть воркеров. Аккаунт,
            // привязанный в версии с одним звонком, дополняется здесь.
            if VkSession.usesAccount, VkSession.missingAccountCalls > 0 {
                await completeAccountCalls()
                try Task.checkCancellation()
            }
            let tunnel = makeTunnel(cfg)
            logConnection(dnsPreset == "custom" && DnsInput.sanitize(customDns) != nil
                          ? "DNS: Свой DNS" : "DNS: Как на сервере")
            try await vpn.connect(tunnel)
            stage = "VPN не передаёт данные"
            logConnection("Проверка передачи данных через VPN")
            try await api.checkTunnelGateway()
            guard vpn.state == .connected else {
                throw APIError.server(vpn.readError() ?? "VPN отключился во время подключения")
            }
            sessionStarted = true
            stage = "Не удалось подтвердить сессию через VPN"
            let connectedSlot = cfg.selected_server ?? preferred
            if let confirmed = try await api.connect(preferredServer: connectedSlot), confirmed != connectedSlot {
                serverConfigCache?.remove(server: connectedSlot)
                persistServerConfigCache()
                throw APIError.server("Конфигурация сервера изменилась. Выберите сервер и подключитесь снова.")
            }
            guard vpn.state == .connected else {
                throw APIError.server(vpn.readError() ?? "VPN отключился во время подключения")
            }
            vpnState = .connected
            connectedAt = Date()
            canRecoverTunnel = true
            logConnection("VPN подключён · \(elapsedConnectionTime(since: started))", level: .success, key: "vpn-ready")
            Task { await refreshSessions() }
        } catch {
            if !(error is CancellationError), cachedServerConfig(preferred) != nil, !sessionStarted {
                // Refresh a stale endpoint or relay hash on the next attempt.
                serverConfigCache?.remove(server: preferred)
                persistServerConfigCache()
            }
            await vpn.disconnect()
            vpnState = vpn.state
            connectedAt = nil
            if error is CancellationError { return }
            errorMessage = "\(stage). \(error.localizedDescription)"
            logConnection("\(stage). \(error.localizedDescription)", level: .error)
            if sessionStarted { try? await api.disconnect() }
        }
    }

    private func fetchMainConfig(_ slot: String) async throws -> VpnConfig {
        let discardCount = vpn.sceneDiscardCount
        do {
            return try await requestMainConfig(slot)
        } catch APIError.network {
            logConnection("Публичный API недоступен · запрос конфига через временный VPN")
            var lastError: Error = APIError.network
            for cell in BootstrapLaunch.cellHosts.indices {
                guard discardCount == vpn.sceneDiscardCount else { throw CancellationError() }
                guard var route = BootstrapLaunch.configuration(hash: bootstrapHash, fingerprint: api.deviceFingerprint,
                                                                 password: bootstrapPassword, cell: cell) else { break }
                route.vkAccessToken = VkSession.accessToken
                route.vkAuthMode = VkSession.engineAuthMode
                do {
                    try await vpn.connect(route)
                    try await api.checkTunnelGateway()
                } catch {
                    lastError = error
                    await vpn.disconnect()
                    try Task.checkCancellation()
                    guard vpn.state == .disconnected else { throw error }
                    continue
                }
                do {
                    let config = try await requestMainConfig(slot, tunnelOnly: true)
                    await vpn.disconnect()
                    guard vpn.state == .disconnected else { throw APIError.network }
                    return config
                } catch APIError.network {
                    await vpn.disconnect()
                    try Task.checkCancellation()
                    guard vpn.state == .disconnected else { throw APIError.network }
                    lastError = APIError.network
                } catch {
                    await vpn.disconnect()
                    throw error
                }
            }
            throw lastError
        }
    }

    private func requestMainConfig(_ slot: String, tunnelOnly: Bool = false) async throws -> VpnConfig {
        let config: VpnConfig
        do {
            if tunnelOnly {
                config = try await api.vpnConfig(preferredServer: slot, tunnelOnly: true)
            } else {
                config = try await api.vpnConfigQuick(preferredServer: slot)
            }
        } catch APIError.http(404, _) {
            config = try await api.registerDevice(name: UIDevice.current.name, preferredServer: slot, tunnelOnly: tunnelOnly)
        }
        if let confirmed = config.selected_server { saveServerConfig(config, slot: confirmed) }
        return config
    }

    private func elapsedConnectionTime(since started: TimeInterval) -> String {
        String(format: "%.1f с", ProcessInfo.processInfo.systemUptime - started)
    }

    private func makeTunnel(_ cfg: VpnConfig, bootstrapDuration: Int? = nil) -> TunnelConfig {
        let dns: [String]
        if dnsPreset == "custom", let custom = DnsInput.sanitize(customDns) {
            dns = custom
        } else {
            dns = cfg.wg_dns.split { $0 == "," || $0 == " " }.map { String($0) }.filter { !$0.isEmpty }
        }
        // Хеши задаёт приложение: слоты VK Teams (основной путь) либо звонок
        // аккаунта (запасной). Серверные хеши больше не используются.
        let hashes = bootstrapDuration == nil ? VkSession.mainHashes : [VkSession.bootstrapHash]
        let workers = bootstrapDuration == nil
            ? WorkerPlan.mainTotal(hashCount: hashes.count, serverStreamCount: cfg.stream_count)
            : min(max(cfg.stream_count, 1), WorkerPlan.bootstrap)
        return TunnelConfig(
            deviceId: bootstrapDuration == nil ? cfg.device_id : "boot:\(api.deviceFingerprint)",
            serverIP: cfg.server_ip,
            serverPort: cfg.server_port,
            password: cfg.wdtt_password,
            hashes: hashes,
            workers: workers,
            address: cfg.wg_address,
            dns: dns,
            mtu: ServerCatalog.mtu(slot: cfg.selected_server ?? selectedServer, ip: cfg.server_ip, recommended: cfg.wg_mtu),
            excludeCIDRs: bootstrapDuration == nil ? siteRules : [],
            sitesWhitelist: bootstrapDuration == nil && sitesWhitelist,
            russian: bootstrapDuration == nil ? RussianServices.policy(enabled: russianDirect) : nil,
            bootstrapDuration: bootstrapDuration,
            vkAccessToken: VkSession.accessToken,
            vkAuthMode: VkSession.engineAuthMode
        )
    }

    func loadPlans() async {
        plans = (try? await api.getPlans()) ?? plans
        paymentProvider = await api.paymentProvider()
        let version = sessionsVersion
        let account = profile?.id
        if api.isLoggedIn, let fresh = try? await api.getProfile(), version == sessionsVersion,
           api.isLoggedIn, account == nil || fresh.id == account {
            profile = fresh
        }
    }

    func buy(_ planId: String, provider: String? = nil) async {
        guard busyPlan == nil, paymentTask == nil, !paymentCleanupActive, !vpnActionInProgress, payment != .waiting,
              vpnState == .connected || vpnState == .disconnected, let account = profile?.id else { return }
        busyPlan = planId
        paymentError = nil
        payment = .preparing
        prefetchTask?.cancel()
        tunnelRecovery?.cancel()
        let task = Task<Void, Never> { [weak self] in
            guard let self else { return }
            await self.openPayment(planId, account: account, provider: provider)
        }
        paymentTask = task
        await task.value
    }

    private func openPayment(_ planId: String, account: String, provider: String?) async {
        defer { busyPlan = nil; paymentTask = nil }
        do {
            if let provider {
                if paymentProvider != provider { preparedPaymentRoute = nil }
                paymentProvider = provider
                paymentChoicePlan = nil
            } else {
                let options: APIService.PaymentOptions
                if let direct = try? await api.paymentOptions() {
                    options = direct
                } else {
                    let route = try await preparePaymentRoute(planId)
                    options = try await api.paymentOptions(base: route.base)
                    if let connection = vpn.connectionIdentity {
                        preparedPaymentRoute = PaymentRouteReservation(account: account, plan: planId,
                            connection: connection, expires: Date().addingTimeInterval(60), value: route)
                    }
                }
                if options.providers?.contains("yumoney") == true && options.providers?.contains("rollypay") == true {
                    paymentChoicePlan = planId
                    payment = .idle
                    return
                }
                if paymentProvider != options.provider { preparedPaymentRoute = nil }
                paymentProvider = options.provider
            }
            let route: (base: String, preview: PaymentPreview)
            if let ready = preparedPaymentRoute?.reuse(account: account, plan: planId, connection: vpn.connectionIdentity) {
                route = ready
                logConnection("Оплата · используем готовый маршрут расчёта")
            } else {
                route = try await preparePaymentRoute(planId)
            }
            preparedPaymentRoute = nil
            let base = route.base
            try Task.checkCancellation()
            guard profile?.id == account else { throw CancellationError() }
            guard (vpn.state == .connected) == (base == PublicApiFailover.tunnelAPI) else { throw APIError.network }
            if paymentTunnelActive, var config = AppIdentity.readTunnelConfig(), config.paymentRouting == true,
               !config.deviceId.hasPrefix("boot:pay:"), let lease = try await api.paymentLease(base: base) {
                config.deviceId = lease.device_ref
                config.bootstrapDuration = min(config.bootstrapDuration ?? 120, lease.remaining_seconds)
                await vpn.disconnect()
                try Task.checkCancellation()
                try await vpn.connect(config, timeout: 48)
                try await api.checkTunnelGateway()
            }
            let res = try await api.initPayment(plan: planId, base: base, provider: provider)
            try Task.checkCancellation()
            guard let url = URL(string: res.url), PaymentRoute.isCheckoutURL(url) else {
                throw APIError.server("Не удалось получить ссылку на оплату")
            }
            guard (vpn.state == .connected) == (base == PublicApiFailover.tunnelAPI) else { throw APIError.network }
            guard await UIApplication.shared.open(url) else { throw APIError.server("Не удалось открыть оплату") }
            try Task.checkCancellation()
            payment = .waiting
            startPoll(res.label)
        } catch {
            let cancelled = Task.isCancelled || error is CancellationError
            await releasePaymentTunnel()
            if !cancelled {
                payment = .failed
                paymentError = paymentErrorMessage(error)
            }
        }
    }

    private func preparePaymentRoute(_ planId: String) async throws -> (base: String, preview: PaymentPreview) {
        let current = vpn.state
        let isRollyPay = paymentProvider == "rollypay"
        let paymentHost = isRollyPay ? PaymentRoute.rollyPay.host : PaymentRoute.site.host
        let canCheckDirect = !isRollyPay && current == .disconnected && !paymentTunnelActive
        var directSiteReady = false
        if (current == .connected || canCheckDirect),
           await PaymentRoute.check(host: paymentHost), vpn.state == current {
            directSiteReady = current == .disconnected
            let bases = current == .connected ? [PublicApiFailover.tunnelAPI] : PublicApiFailover.paymentPublicBases
            if let route = try await selectPaymentAPI(planId, bases: bases), vpn.state == current {
                logConnection(current == .connected ? "Оплата · сайт и API доступны через VPN"
                              : "Оплата · сайт и API доступны напрямую", level: .success)
                return route
            }
            if current == .disconnected, vpn.state == current {
                logConnection("Оплата · ЮMoney доступна напрямую, API оплаты не подтвердился")
            }
        }
        try Task.checkCancellation()
        guard vpn.state == current else { throw APIError.network }
        let preferredExit = UserDefaults.standard.string(forKey: "payment-preferred-exit") ?? BootstrapLaunch.paymentHosts[1]
        let orderedHosts = BootstrapLaunch.paymentHosts.indices.sorted {
            (BootstrapLaunch.paymentHosts[$0] == preferredExit ? 0 : 1, $0) <
            (BootstrapLaunch.paymentHosts[$1] == preferredExit ? 0 : 1, $1)
        }
        let candidates = orderedHosts.compactMap { index in
            var config = BootstrapLaunch.configuration(hash: bootstrapHash, fingerprint: api.deviceFingerprint,
                                                       password: bootstrapPassword, cell: index, payment: true)
            config?.vkAccessToken = VkSession.accessToken
            config?.vkAuthMode = VkSession.engineAuthMode
            return config
        }
        guard !candidates.isEmpty else {
            throw APIError.server("Не удалось проверить доступ к оплате. Попробуйте другую сеть.")
        }
        if current == .connected, !paymentTunnelActive {
            guard let config = AppIdentity.readTunnelConfig(), config.bootstrapDuration == nil else { throw APIError.network }
            savedMainForPayment = config
            if let account = profile?.id, let data = try? JSONEncoder().encode(PaymentMainSnapshot(account: account, config: config)) {
                KeychainHelper.set(data.base64EncodedString(), key: paymentRestoreKey)
            }
        }
        paymentTunnelActive = true
        let retainedPayment = [.connected, .reconnecting].contains(vpn.state) &&
            AppIdentity.readTunnelConfig()?.paymentRouting == true
        if retainedPayment {
            directSiteReady = AppIdentity.readTunnelConfig()?.paymentAPIOnly == true
        } else {
            if vpn.state != .disconnected { await vpn.disconnect() }
            try Task.checkCancellation()
            guard vpn.state == .disconnected else { throw APIError.network }
            if !canCheckDirect { directSiteReady = await PaymentRoute.check(host: paymentHost) }
            try Task.checkCancellation()
            guard vpn.state == .disconnected else { throw APIError.network }
            beginVPNLogSession()
        }
        // Keep public DNS and the browser's route on the physical network when
        // the site answers there. The VPN then claims only the private API gateway.
        let routes = candidates.map { candidate in
            var route = candidate
            if directSiteReady {
                route.paymentAPIOnly = true
                route.dns = []
            }
            return route
        }
        var preview: PaymentPreview?
        let picked = try await PaymentRoute.choose(Array(routes.enumerated()), start: { entry in
            let (index, route) = entry
            logConnection("Оплата · проверка временного маршрута №\(index + 1)")
            do {
                if [.connected, .reconnecting].contains(vpn.state), AppIdentity.readTunnelConfig()?.paymentRouting == true {
                    if vpn.state != .connected || AppIdentity.readTunnelConfig()?.serverIP != route.serverIP {
                        if !(try await vpn.switchPaymentExit(to: route.serverIP)) {
                            await vpn.disconnect()
                            try await vpn.connect(route, timeout: 48)
                        }
                    }
                } else {
                    guard vpn.state == .disconnected else { throw APIError.network }
                    try await vpn.connect(route, timeout: 48)
                }
                logConnection("Оплата · WireGuard готов · ожидаем доступ к шлюзу")
                var gatewayError: Error = APIError.network
                let ready = try await PaymentRoute.waitUntilReady(attempts: 6) {
                    do {
                        try await self.api.checkTunnelGateway(timeout: 1)
                        return self.vpn.state == .connected
                    } catch {
                        try Task.checkCancellation()
                        gatewayError = error
                        return false
                    }
                }
                guard ready else { throw gatewayError }
                logConnection("Оплата · шлюз VPN ответил", level: .success)
            } catch {
                if let network = error as? URLError {
                    logConnection("Оплата · ошибка запуска/шлюза · код сети \(network.code.rawValue)", level: .error)
                } else {
                    logConnection("Оплата · ошибка запуска/шлюза · \(error.localizedDescription)", level: .error)
                }
                throw error
            }
        }, probe: {
            let siteReady = try await PaymentRoute.waitUntilReady(attempts: 2) {
                await PaymentRoute.check(host: paymentHost)
            }
            guard siteReady, vpn.state == .connected else {
                logConnection("Оплата · DNS/HTTPS ЮMoney не подтвердился после готовности шлюза", level: .error)
                if directSiteReady, vpn.state == .connected {
                    throw APIError.server("Прямой доступ к оплате прервался. Проверьте сеть и повторите оплату.")
                }
                return false
            }
            logConnection("Оплата · HTTPS ЮMoney подтверждён · запрос API")
            preview = try await selectPaymentAPI(planId, bases: [PublicApiFailover.tunnelAPI])?.preview
            if preview == nil { logConnection("Оплата · API расчёта не ответил через VPN", level: .error) }
            return preview != nil && vpn.state == .connected
        }, stop: {
            logConnection("Оплата · маршрут не подтвердился", level: .error)
            if [.connected, .reconnecting].contains(vpn.state), AppIdentity.readTunnelConfig()?.paymentRouting == true {
                return true
            }
            await vpn.disconnect()
            return vpn.state == .disconnected
        })
        if let picked, let preview {
            UserDefaults.standard.set(routes[picked].serverIP, forKey: "payment-preferred-exit")
            logConnection(directSiteReady ? "Оплата · ЮMoney напрямую, API через временный VPN"
                          : "Оплата · ЮMoney доступна через маршрут №\(picked + 1)", level: .success)
            return (PublicApiFailover.tunnelAPI, preview)
        }
        throw APIError.server("Не удалось включить временный интернет для оплаты. Повторите.")
    }

    private func selectPaymentAPI(_ planId: String, bases: [String]) async throws -> (base: String, preview: PaymentPreview)? {
        for base in bases {
            try Task.checkCancellation()
            do {
                let preview = try await api.previewPayment(plan: planId, base: base)
                return (base, preview)
            } catch let error as APIError {
                switch error {
                case .network, .invalidURL: break
                case .http(404, _), .http(408, _): break
                case .http(let code, _) where (500...599).contains(code): break
                default: throw error
                }
            } catch is URLError {
                try Task.checkCancellation()
            }
        }
        return nil
    }

    private func paymentErrorMessage(_ error: Error) -> String {
        if error is URLError {
            return "Связь с API оплаты прервалась. Проверьте соединение и попробуйте снова."
        }
        if case APIError.network = error {
            return "Связь с API оплаты прервалась. Проверьте соединение и попробуйте снова."
        }
        return error.localizedDescription
    }

    private func releasePaymentTunnel() async {
        // Cleanup must finish even when the preparation task was cancelled.
        await Task { await self.finishPaymentTunnel(account: self.loggedIn ? self.profile?.id : nil) }.value
    }

    private func finishPaymentTunnel(account: String?) async {
        preparedPaymentRoute = nil
        guard paymentTunnelActive, !paymentCleanupActive else { return }
        paymentCleanupActive = true
        defer { paymentCleanupActive = false }
        let stored = KeychainHelper.get(paymentRestoreKey).flatMap { Data(base64Encoded: $0) }
        let snapshot = stored.flatMap { try? JSONDecoder().decode(PaymentMainSnapshot.self, from: $0) }
        let config = savedMainForPayment ?? (snapshot?.account == account ? snapshot?.config : nil)
        let discardCount = vpn.sceneDiscardCount
        savedMainForPayment = nil
        KeychainHelper.delete(paymentRestoreKey)
        if AppIdentity.readTunnelConfig()?.paymentRouting == true { await vpn.disconnect() }
        if account != nil, let config, config.bootstrapDuration == nil, vpn.state == .disconnected,
           discardCount == vpn.sceneDiscardCount {
            beginVPNLogSession()
            vpnState = .connecting
            logConnection("Оплата · восстановление основного VPN")
            do {
                try await vpn.connect(config)
                try await api.checkTunnelGateway()
                logConnection("Оплата · основной VPN восстановлен", level: .success)
            } catch {
                await vpn.disconnect()
                errorMessage = "Не удалось восстановить основной VPN после оплаты. Подключитесь снова."
            }
        }
        vpnState = vpn.state
        connectedAt = vpnState == .connected ? Date() : nil
        canRecoverTunnel = vpnState == .connected
        paymentTunnelActive = false
    }

    func preparePayment(_ planId: String) async {
        guard busyPlan == nil, paymentTask == nil, !paymentTunnelActive, !paymentCleanupActive, !vpnActionInProgress,
              vpnState == .connected || vpnState == .disconnected else { return }
        guard profile?.subscription.is_active == true else { await buy(planId); return }
        if let cached = profile?.payment_previews?[planId], cached.isFresh {
            renewalPlan = planId
            renewalPreview = cached
            return
        }
        busyPlan = planId
        defer { busyPlan = nil }
        payment = .preparing
        paymentError = nil
        prefetchTask?.cancel()
        tunnelRecovery?.cancel()
        let task = Task { @MainActor in
            defer { paymentTask = nil }
            do {
                let route = try await preparePaymentRoute(planId)
                try Task.checkCancellation()
                if let account = profile?.id, let connection = vpn.connectionIdentity {
                    preparedPaymentRoute = PaymentRouteReservation(account: account, plan: planId,
                        connection: connection, expires: Date().addingTimeInterval(60), value: route)
                }
                renewalPlan = planId
                renewalPreview = route.preview
                payment = .idle
            } catch {
                await releasePaymentTunnel()
                if !Task.isCancelled {
                    payment = .failed
                    paymentError = paymentErrorMessage(error)
                }
            }
        }
        paymentTask = task
        await task.value
    }

    func confirmRenewalPayment() {
        guard let plan = renewalPlan else { return }
        renewalPlan = nil
        renewalPreview = nil
        Task { await buy(plan) }
    }

    func cancelRenewalPayment() {
        guard renewalPlan != nil else { return }
        renewalPlan = nil
        renewalPreview = nil
        preparedPaymentRoute = nil
        if paymentTask == nil { Task { await releasePaymentTunnel() } }
    }

    func cancelPaymentChoice() {
        guard paymentChoicePlan != nil else { return }
        paymentChoicePlan = nil
        preparedPaymentRoute = nil
        if paymentTask == nil { Task { await releasePaymentTunnel() } }
    }

    func startPoll(_ label: String) {
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            for _ in 0..<45 {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                if Task.isCancelled { return }
                guard let self else { return }
                if let status = try? await self.api.paymentStatus(label: label) {
                    if status.status == "completed" && status.subscription_applied != false {
                        guard let fresh = try? await self.api.getProfile() else { continue }
                        if Task.isCancelled { return }
                        guard fresh.is_admin || (fresh.subscription.is_active &&
                            fresh.subscription.plan_type != "trial" &&
                            fresh.subscription.plan_type != "test" &&
                            (status.plan_type == nil || fresh.subscription.plan_type == status.plan_type)) else { continue }
                        self.profile = fresh
                        let slot = self.selectedServer
                        if let config = try? await self.api.previewVpnConfig(server: slot,
                                                                          tunnelActive: self.vpn.state == .connected),
                           !Task.isCancelled, self.profile?.id == fresh.id {
                            self.saveServerConfig(config, slot: slot)
                        }
                        if Task.isCancelled { return }
                        self.payment = .success
                        self.showSubscriptionShop = false
                        await self.releasePaymentTunnel()
                        return
                    }
                    if status.status == "failed" || status.status == "expired" || status.status == "cancelled" {
                        self.payment = .failed
                        await self.releasePaymentTunnel()
                        return
                    }
                }
            }
            self?.payment = .timeout
            await self?.releasePaymentTunnel()
        }
    }

    func resetPayment() {
        paymentTask?.cancel()
        pollTask?.cancel()
        payment = .idle
        paymentError = nil
        if paymentTask == nil { Task { await releasePaymentTunnel() } }
    }

    func onPaymentReturn() async {
        let account = profile?.id
        if let fresh = try? await api.getProfile(), profile?.id == account, fresh.id == account { profile = fresh }
    }

    func loadReferral() async {
        referral = try? await api.referral()
    }

    func checkPromo() async {
        let version = sessionsVersion
        let account = profile?.id
        let code = promoCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !code.isEmpty else { return }
        do {
            let res = try await api.checkPromo(code: code, plan: tier == 5 ? "monthly_5" : "monthly")
            guard version == sessionsVersion, api.isLoggedIn else { return }
            profile?.payment_previews = [:]
            if let fresh = try? await api.getProfile(), version == sessionsVersion,
               api.isLoggedIn, account == nil || fresh.id == account {
                profile = fresh
            }
            guard version == sessionsVersion, api.isLoggedIn else { return }
            var text = "Скидка \(Int(res.discount_percent))%"
            if res.extra_days > 0 { text += ", +\(res.extra_days) дн." }
            text += " · \(ShopPlan.currencyLabel(res.discounted_price)) вместо \(ShopPlan.currencyLabel(res.original_price))"
            promoMsg = text
        } catch {
            if version == sessionsVersion { promoMsg = error.localizedDescription }
        }
    }

    func copy(_ text: String, ok: String) {
        UIPasteboard.general.string = text
        copyMsg = ok
    }

    func saveDns(preset: String) {
        if vpnState == .connected || vpnState == .connecting {
            dnsHint = "Отключите VPN перед сменой DNS."
            return
        }
        if preset == "custom" {
            guard DnsInput.sanitize(customDns) != nil else {
                dnsHint = "Нужны IP-адреса, например 1.1.1.1, до 3 штук."
                return
            }
        }
        dnsPreset = preset
        LocalStore.dnsPreset = preset
        LocalStore.customDns = customDns
        dnsHint = "Применится при следующем подключении."
    }

    func refreshServers() async {
        guard loggedIn else { return }
        serverSelectionVersion += 1
        let version = serverSelectionVersion
        let account = profile?.id
        do {
            let body = try await api.fetchServers()
            guard !Task.isCancelled, loggedIn, profile?.id == account, version == serverSelectionVersion else { return }
            applyServers(body)
            scheduleServerPrefetch()
        } catch { /* The built-in slots are available without the catalog. */ }
    }

    func selectServer(_ key: String) {
        guard loggedIn, !paymentTunnelActive, paymentTask == nil,
              key != selectedServer, servers.contains(where: { $0.key == key }) else { return }
        guard vpnState == .disconnected, !vpnActionInProgress else {
            serverHint = "Отключите VPN перед сменой сервера."
            return
        }
        storeSelectedServer(key)
        serverHint = ""
        scheduleServerPrefetch()
    }

    private func storeSelectedServer(_ key: String) {
        selectedServer = key
        LocalStore.preferredServer = key
        if let account = profile?.id {
            UserDefaults.standard.set(key, forKey: "vpn-server-\(account)")
        }
    }

    private func applyServers(_ body: VpnServersBody) {
        servers = ServerCatalog.displayList(body.servers)
        if let account = profile?.id, UserDefaults.standard.string(forKey: "vpn-server-\(account)") == nil,
           vpnState == .disconnected, !vpnActionInProgress,
           let selected = body.selected_server?.lowercased(), servers.contains(where: { $0.key == selected }) {
            storeSelectedServer(selected)
        }
    }

    private func loadServerConfigCache(account: String) {
        let fingerprint = api.deviceFingerprint
        if let stored = KeychainHelper.get(serverConfigCacheKey), let bytes = Data(base64Encoded: stored),
           let saved = try? JSONDecoder().decode(ServerConfigCache.self, from: bytes),
           saved.account == account, saved.fingerprint == fingerprint {
            serverConfigCache = saved
        } else {
            serverConfigCache = ServerConfigCache(account: account, fingerprint: fingerprint)
        }
    }

    private func saveServerConfig(_ config: VpnConfig, slot: String) {
        serverConfigCache?.save(config, for: slot)
        persistServerConfigCache()
    }

    private func persistServerConfigCache() {
        if let cache = serverConfigCache, let bytes = try? JSONEncoder().encode(cache) {
            KeychainHelper.set(bytes.base64EncodedString(), key: serverConfigCacheKey)
        }
    }

    private func cachedServerConfig(_ slot: String, maxAge: TimeInterval = ServerConfigCache.lifetime) -> VpnConfig? {
        guard let account = profile?.id, let deviceId = sessionDeviceId else { return nil }
        return serverConfigCache?.config(server: slot, account: account, fingerprint: api.deviceFingerprint,
                                        deviceId: deviceId, maxAge: maxAge)
    }

    private func scheduleServerPrefetch() {
        guard loggedIn, hasAccess, let account = profile?.id, !vpnActionInProgress,
              paymentTask == nil, !paymentTunnelActive else { return }
        prefetchTask?.cancel()
        let slots = [selectedServer] + servers.map(\.key).filter { $0 != selectedServer }
        prefetchTask = Task { [weak self] in
            guard let self else { return }
            await self.prefetchServerConfigs(account: account, slots: Array(slots.prefix(8)), tunnelActive: self.vpn.state == .connected)
        }
    }

    private func prefetchServerConfigs(account: String, slots: [String], tunnelActive: Bool) async {
        var loaded = 0
        for slot in slots {
            guard !Task.isCancelled, profile?.id == account, !vpnActionInProgress, paymentTask == nil else { break }
            if cachedServerConfig(slot, maxAge: ServerConfigCache.refreshInterval) != nil { continue }
            do {
                let config = try await api.previewVpnConfig(server: slot, tunnelActive: tunnelActive)
                guard !Task.isCancelled, profile?.id == account, !vpnActionInProgress, paymentTask == nil else { break }
                if config.selected_server == slot {
                    saveServerConfig(config, slot: slot)
                    if sessionDeviceId == nil, profile?.devices.contains(where: { $0.id == config.device_id }) == true {
                        UserDefaults.standard.set(config.device_id, forKey: "vpn-session-\(account)")
                        objectWillChange.send()
                    }
                    loaded += 1
                }
            } catch APIError.http(404, _) {
                break
            } catch APIError.http(402, _) {
                break
            } catch APIError.http(401, _) {
                break
            } catch {
                if error is URLError { break }
            }
        }
        if !Task.isCancelled, profile?.id == account, loaded > 0 {
            logConnection("Предварительно загружены конфиги VPN: \(loaded)")
        }
    }

    func addSite() {
        guard !russianDirect else { return }
        let rule = siteDraft.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !rule.isEmpty else { return }
        if siteRules.contains(rule) { siteDraft = ""; return }
        guard siteRules.count < 100 else { return }
        siteRules.append(rule)
        siteDraft = ""
        LocalStore.siteRules = siteRules
        applySiteRouting()
    }

    func removeSite(_ rule: String) {
        guard !russianDirect else { return }
        siteRules.removeAll { $0 == rule }
        LocalStore.siteRules = siteRules
        applySiteRouting()
    }

    func switchSitesMode(_ whitelist: Bool) {
        guard !russianDirect else { return }
        guard sitesWhitelist != whitelist else { return }
        sitesWhitelist = whitelist
        LocalStore.sitesWhitelist = whitelist
        siteRules = LocalStore.siteRules
        siteDraft = ""
        applySiteRouting()
    }

    func setRussianDirect(_ enabled: Bool) {
        guard !routingControlsLocked, !enabled || RussianServices.policy(enabled: true) != nil else { return }
        let old = russianDirect
        let rules = siteRules
        let whitelist = sitesWhitelist
        russianBusy = true
        russianListReceived = false
        russianDirect = enabled
        RussianServices.enabled = enabled
        let previous = siteRoutingUpdate
        siteRoutingUpdate = Task {
            await previous?.value
            guard !Task.isCancelled else { russianBusy = false; return }
            do { try await vpn.updateSiteRouting(rules: rules, whitelist: whitelist, russianEnabled: enabled) }
            catch {
                russianDirect = old
                RussianServices.enabled = old
                errorMessage = error.localizedDescription
            }
            russianBusy = false
        }
    }

    func updateRussianListStatus() async {
        guard russianDirect, vpnState == .connected, !russianBusy else {
            russianListReceived = false
            return
        }
        let revision = await vpn.receivedPolicyRevision()
        guard !Task.isCancelled else { return }
        russianListReceived = russianDirect && vpnState == .connected && !russianBusy && revision != nil
    }

    private func applySiteRouting() {
        let rules = siteRules
        let whitelist = sitesWhitelist
        let russian = russianDirect
        let previous = siteRoutingUpdate
        siteRoutingUpdate = Task {
            await previous?.value
            guard !Task.isCancelled, loggedIn else { return }
            do { try await vpn.updateSiteRouting(rules: rules, whitelist: whitelist, russianEnabled: russian) }
            catch { errorMessage = error.localizedDescription }
        }
    }

    func refreshSessions() async {
        guard loggedIn, !sessionsFetching, !sessionsMutation else { return }
        sessionsFetching = true
        let version = sessionsVersion
        defer { sessionsFetching = false }
        do {
            let fresh = try await api.getProfile()
            guard !Task.isCancelled, loggedIn, version == sessionsVersion else { return }
            profile = fresh
            rememberLoginSession()
            sessionsError = ""
        } catch {
            if !Task.isCancelled, loggedIn, version == sessionsVersion {
                sessionsError = "Не удалось обновить сессии. Показаны последние данные."
            }
        }
    }

    func renameDevice(_ id: String, _ name: String) async -> String? {
        guard !sessionsMutation else { return "Дождитесь завершения операции" }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 64 else { return "Введите имя до 64 символов" }
        sessionsMutation = true
        sessionsVersion += 1
        let version = sessionsVersion
        defer { sessionsMutation = false }
        do {
            try await api.renameDevice(id: id, name: trimmed)
            guard loggedIn, version == sessionsVersion else { return nil }
            sessionsVersion += 1
            if var current = profile {
                current.devices = current.devices.map { device in
                    var updated = device
                    if updated.id == id { updated.device_name = trimmed }
                    return updated
                }
                profile = current
            }
            sessionsMutation = false
            await refreshSessions()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func deleteDevice(_ id: String) async -> String? {
        guard !sessionsMutation else { return "Дождитесь завершения операции" }
        sessionsMutation = true
        sessionsVersion += 1
        let version = sessionsVersion
        defer { sessionsMutation = false }
        do {
            try await api.deleteDevice(id: id)
            guard loggedIn, version == sessionsVersion else { return nil }
            if id == sessionDeviceId { logout(); return nil }
            sessionsVersion += 1
            if var current = profile {
                current.devices.removeAll { $0.id == id }
                current.devices_count = current.devices.count
                current.connected_count = current.devices.filter { $0.is_connected }.count
                profile = current
            }
            sessionsMutation = false
            await refreshSessions()
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}

private struct BootstrapCache: Codable {
    let savedAt: Date
    let config: TunnelConfig
}

private struct PaymentMainSnapshot: Codable {
    let account: String
    let config: TunnelConfig
}

enum ConnectionStage: Double {
    case configuration = 0.18, session = 0.40, tunnel = 0.65, data = 0.90, complete = 1

    var title: String {
        switch self {
        case .configuration: return "Получение конфигурации…"
        case .session: return "Подготовка сессии…"
        case .tunnel: return "Подключение к серверу…"
        case .data: return "Проверка передачи данных…"
        case .complete: return "Готово"
        }
    }
}
