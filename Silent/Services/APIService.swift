import Foundation
import UIKit

// MARK: - API Service

class APIService: ObservableObject {
    static let shared = APIService()
    private let defaults = UserDefaults.standard

    var serverURL: String {
        get {
            let raw = (defaults.string(forKey: "server_url") ?? "")
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let fixed = PublicApiFailover.rewriteStoredBase(raw)
            if fixed != raw { defaults.set(fixed, forKey: "server_url") }
            return fixed
        }
        set { defaults.set(PublicApiFailover.rewriteStoredBase(newValue), forKey: "server_url") }
    }
    var accessToken: String? {
        get { KeychainHelper.get("access_token") }
        set { if let v = newValue { KeychainHelper.set(v, key: "access_token") } else { KeychainHelper.delete("access_token") } }
    }
    var refreshToken: String? {
        get { KeychainHelper.get("refresh_token") }
        set { if let v = newValue { KeychainHelper.set(v, key: "refresh_token") } else { KeychainHelper.delete("refresh_token") } }
    }
    var isLoggedIn: Bool { accessToken?.isEmpty == false }
    var deviceFingerprint: String {
        if let fp = defaults.string(forKey: "device_fp") { return fp }
        let fp = UUID().uuidString
        defaults.set(fp, forKey: "device_fp")
        return fp
    }

    private func request<T: Decodable>(
        _ path: String,
        method: String = "GET",
        body: Encodable? = nil,
        auth: Bool = true,
        tunnelOnly: Bool = false
    ) async throws -> T {
        let data = try await requestData(path, method: method, body: body, auth: auth, tunnelOnly: tunnelOnly)
        return try JSONDecoder().decode(T.self, from: data)
    }

    private func requestData(
        _ path: String,
        method: String = "GET",
        body: Encodable? = nil,
        auth: Bool = true,
        allowRefresh: Bool = true,
        accessOverride: String? = nil,
        tunnelOnly: Bool = false
    ) async throws -> Data {
        let tunnelActive = await VpnManager.shared.isApiTunnelActive()
        let bases = tunnelOnly
            ? (tunnelActive ? [PublicApiFailover.tunnelAPI] : [])
            : PublicApiFailover.bases(preferred: serverURL, tunnelActive: tunnelActive)
        if tunnelOnly && bases.isEmpty { throw APIError.network }
        guard !bases.isEmpty else { throw APIError.noServer }
        var lastError: Error = APIError.network
        for base in bases {
            try Task.checkCancellation()
            do {
                return try await requestOnce(path, method: method, body: body, auth: auth, base: base,
                                             allowRefresh: allowRefresh, timeout: tunnelOnly ? 5 : nil,
                                             accessOverride: accessOverride, refreshOnSameBase: tunnelOnly)
            } catch let e as APIError {
                switch e {
                case .network, .invalidURL:
                    lastError = e
                    continue
                default:
                    throw e
                }
            } catch {
                lastError = error
                continue
            }
        }
        throw lastError
    }

    private func requestOnce(
        _ path: String,
        method: String,
        body: Encodable?,
        auth: Bool,
        base: String,
        allowRefresh: Bool,
        verifyTLS: Bool = false,
        timeout: TimeInterval? = nil,
        accessOverride: String? = nil,
        preserveServerError: Bool = false,
        refreshOnSameBase: Bool = false
    ) async throws -> Data {
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        guard let url = URL(string: "\(base)/\(trimmed)") else { throw APIError.invalidURL }

        var req = URLRequest(url: url)
        req.httpMethod = method
        let requestTimeout = timeout ?? PublicApiFailover.timeoutSeconds(base)
        req.timeoutInterval = requestTimeout
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String {
            req.setValue(version, forHTTPHeaderField: "X-App-Version")
        }
        if auth, let token = accessOverride ?? accessToken {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if VkSession.usesDeviceHashes {
            req.setValue("1", forHTTPHeaderField: "X-Device-Owned-Hashes")
        }
        if let body { req.httpBody = try JSONEncoder().encode(AnyEncodable(body)) }

        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = requestTimeout
        cfg.timeoutIntervalForResource = requestTimeout + 2
        let session = URLSession(configuration: cfg, delegate: verifyTLS ? nil : TrustAllDelegate(), delegateQueue: nil)
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            session.invalidateAndCancel()
            try Task.checkCancellation()
            if verifyTLS { throw error }
            throw APIError.network
        }
        session.finishTasksAndInvalidate()

        guard let httpResp = response as? HTTPURLResponse else { throw APIError.network }
        if httpResp.statusCode == 401 && auth && allowRefresh {
            try await refreshTokens(base: refreshOnSameBase ? base : nil)
            return try await requestOnce(path, method: method, body: body, auth: auth, base: base, allowRefresh: false,
                                         verifyTLS: verifyTLS, timeout: timeout, accessOverride: accessOverride,
                                         preserveServerError: preserveServerError)
        }
        if !preserveServerError && PublicApiFailover.shouldTryNextBase(httpCode: httpResp.statusCode) {
            throw APIError.network
        }
        guard (200..<300).contains(httpResp.statusCode) else {
            let detail = serverDetail(data) ?? "Ошибка \(httpResp.statusCode)"
            throw APIError.http(httpResp.statusCode, detail)
        }
        return data
    }

    private func serverDetail(_ data: Data) -> String? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let s = obj["detail"] as? String { return s }
        if let list = obj["detail"] as? [[String: Any]] {
            let msgs = list.compactMap { $0["msg"] as? String }
            if !msgs.isEmpty { return msgs.joined(separator: " ") }
        }
        return nil
    }

    private func refreshTokens(base: String? = nil) async throws {
        guard let rt = refreshToken else { throw APIError.unauthorized }
        let oldAccess = accessToken
        struct RefReq: Encodable { let refresh_token: String }
        let body = RefReq(refresh_token: rt)
        let data: Data
        if let base {
            data = try await requestOnce("api/auth/refresh", method: "POST", body: body, auth: false, base: base,
                                         allowRefresh: false, verifyTLS: true, timeout: 5, preserveServerError: true)
        } else {
            data = try await requestData("api/auth/refresh", method: "POST", body: body, auth: false, allowRefresh: false)
        }
        let resp = try JSONDecoder().decode(TokenResponse.self, from: data)
        guard refreshToken == rt, accessToken == oldAccess else { throw APIError.unauthorized }
        accessToken = resp.access_token
        refreshToken = resp.refresh_token
    }

    // ─── API Methods ─────────────────────────────────────────────────────────

    func login(email: String, password: String) async throws -> TokenResponse {
        let deviceName = await MainActor.run { UIDevice.current.name }
        let device = LoginRequest.Device(device_fingerprint: deviceFingerprint, device_name: deviceName)
        let resp: TokenResponse = try await request("api/auth/login", method: "POST", body: LoginRequest(email: email, password: password, device: device), auth: false)
        accessToken = resp.access_token
        refreshToken = resp.refresh_token
        return resp
    }

    /// true — сразу вошли. false — нужно подтвердить почту.
    func register(email: String, password: String, referralOrPromo: String?) async throws -> Bool {
        let code = referralOrPromo?.trimmingCharacters(in: .whitespacesAndNewlines)
        let data = try await requestData(
            "api/auth/register",
            method: "POST",
            body: RegisterRequest(email: email, password: password, referral_or_promo: (code?.isEmpty == false) ? code : nil),
            auth: false
        )
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let flag: String? = {
            if let s = obj?["email_confirmation_required"] as? String { return s }
            if let b = obj?["email_confirmation_required"] as? Bool { return b ? "true" : "false" }
            return nil
        }()
        let themeSkip = (try? await getTheme())?.skip_email_confirmation == true
        if EmailConfirmationPolicy.skipConfirmation(themeSkip: themeSkip, requiredFlag: flag) {
            _ = try await login(email: email, password: password)
            return true
        }
        return false
    }

    func forgotPassword(email: String) async throws {
        struct Req: Encodable { let email: String }
        _ = try await requestData("api/auth/forgot-password", method: "POST", body: Req(email: email), auth: false)
    }

    func resendVerification(email: String, password: String) async throws -> Bool {
        struct Credentials: Encodable { let email: String; let password: String }
        struct Reply: Decodable { let status: String }
        let tunnelActive = await VpnManager.shared.isApiTunnelActive()
        let bases = (tunnelActive ? [PublicApiFailover.tunnelAPI] : []) + PublicApiFailover.paymentPublicBases
        let body = Credentials(email: email, password: password)
        for base in bases {
            let data: Data
            do {
                try Task.checkCancellation()
                data = try await requestOnce("api/auth/resend-verification", method: "POST", body: body,
                                             auth: false, base: base, allowRefresh: false, verifyTLS: true,
                                             timeout: 30, preserveServerError: true)
            } catch is URLError {
                try Task.checkCancellation()
                continue
            } catch APIError.http(let code, _) where [502, 504].contains(code) {
                continue
            }
            let reply = try JSONDecoder().decode(Reply.self, from: data)
            guard reply.status == "accepted" || reply.status == "verified" else {
                throw APIError.server("Сервер не подтвердил отправку письма.")
            }
            return reply.status == "accepted"
        }
        throw APIError.network
    }

    func getProfile(tunnelOnly: Bool = false) async throws -> UserProfile {
        guard isLoggedIn else { throw APIError.unauthorized }
        return try await request(PublicApiFailover.serverQuery("api/users/me", fingerprint: deviceFingerprint),
                                 tunnelOnly: tunnelOnly)
    }

    /// Do not walk every public endpoint before bootstrap on an unreachable Wi-Fi network.
    func probeSavedProfile() async throws -> UserProfile? {
        guard let token = accessToken, !token.isEmpty else { return nil }
        let path = PublicApiFailover.serverQuery("api/users/me", fingerprint: deviceFingerprint)
        guard let url = URL(string: "\(PublicApiFailover.hiveHttps)/\(path)") else { return nil }
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        guard let data = try await SavedLoginProbe.fetch(url: url, token: token, appVersion: version) else { return nil }
        // A probe must never restore a profile after another action replaced the login.
        guard accessToken == token else { throw CancellationError() }
        return try? JSONDecoder().decode(UserProfile.self, from: data)
    }

    func getTheme() async throws -> ThemeData {
        let data = try await requestData("api/vpn/theme", auth: false)
        defaults.set(data, forKey: "cached_theme_json")
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let theme = ThemeData(dict: obj)
        let extra = theme.hive_standby_api_urls
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        PublicApiFailover.extraBases = extra
        return theme
    }

    func cachedTheme() -> ThemeData? {
        guard let data = defaults.data(forKey: "cached_theme_json"),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        return ThemeData(dict: obj)
    }

    func getPlans() async throws -> [ShopPlan] {
        try await request("api/payments/plans?all=1", auth: false)
    }

    struct PaymentOptions: Decodable { let provider: String; let providers: [String]? }

    func paymentOptions(base: String? = nil) async throws -> PaymentOptions {
        if let base {
            let data = try await requestOnce("api/payments/provider", method: "GET", body: nil,
                auth: false, base: base, allowRefresh: false, verifyTLS: true, timeout: 4)
            return try JSONDecoder().decode(PaymentOptions.self, from: data)
        }
        return try await request("api/payments/provider", auth: false)
    }

    func paymentProvider() async -> String {
        (try? await paymentOptions().provider) == "rollypay" ? "rollypay" : "yumoney"
    }

    struct PaymentLease: Decodable { let device_ref: String; let remaining_seconds: Int }

    func paymentLease(base: String) async throws -> PaymentLease? {
        struct Req: Encodable { let device_fingerprint: String; let resume_only = false }
        do {
            let data = try await requestOnce("api/payments/vpn-lease", method: "POST",
                body: Req(device_fingerprint: deviceFingerprint), auth: true, base: base,
                allowRefresh: true, verifyTLS: true, timeout: 4, preserveServerError: true, refreshOnSameBase: true)
            let lease = try JSONDecoder().decode(PaymentLease.self, from: data)
            guard lease.device_ref.hasPrefix("boot:pay:"), (1...120).contains(lease.remaining_seconds) else {
                throw APIError.server("Сервер не подтвердил доступ к оплате")
            }
            return lease
        } catch APIError.http(404, _) { return nil }
    }

    func bootstrapConfig(hash: String, onAttempt: (String) -> Void) async throws -> VpnConfig {
        struct Req: Encodable {
            let bootstrap_hash: String
            let device_fingerprint: String
            let device_type = "ios"
        }
        let req = Req(bootstrap_hash: hash, device_fingerprint: deviceFingerprint)
        let body = try JSONEncoder().encode(req)
        let path = "api/vpn/bootstrap-config"
        for port in PublicApiFailover.bootstrapPorts {
            for direct in [false, true] {
                try Task.checkCancellation()
                let label = "HTTPS :\(port)" + (direct ? " без DNS" : "")
                onAttempt("\(label): запрос конфигурации")
                do {
                    let data: Data
                    if direct {
                        let response = try await BootstrapHTTPS.post(body, port: port)
                        if PublicApiFailover.shouldTryNextBase(httpCode: response.status) { throw APIError.network }
                        guard (200..<300).contains(response.status) else {
                            throw APIError.http(response.status, serverDetail(response.body) ?? "Ошибка \(response.status)")
                        }
                        data = response.body
                    } else {
                        let base = port == 443 ? PublicApiFailover.hiveHttps : PublicApiFailover.hiveAlternateHTTPS
                        data = try await requestOnce(path, method: "POST", body: req,
                                                     auth: false, base: base, allowRefresh: false, verifyTLS: true, timeout: 5)
                    }
                    let config = try JSONDecoder().decode(VpnConfig.self, from: data)
                    onAttempt("\(label): конфигурация получена")
                    return config
                } catch let error as APIError {
                    if case .http = error { throw error }
                    onAttempt("\(label): сервер не ответил")
                } catch {
                    try Task.checkCancellation()
                    if let network = error as? URLError {
                        onAttempt("\(label): ошибка сети \(network.code.rawValue)")
                    } else {
                        onAttempt("\(label): не получен корректный ответ")
                    }
                }
            }
        }
        throw APIError.bootstrapUnavailable("Сервер временного VPN не ответил. Попробуйте другую сеть или повторите подключение.")
    }

    func checkTunnelGateway(timeout: TimeInterval = 5) async throws {
        struct Health: Decodable { let status: String }
        let data = try await requestOnce("api/health", method: "GET", body: nil,
                                         auth: false, base: PublicApiFailover.tunnelAPI,
                                         allowRefresh: false, verifyTLS: true, timeout: timeout)
        guard try JSONDecoder().decode(Health.self, from: data).status == "ok" else {
            throw APIError.server("Шлюз VPN не подтвердил передачу данных")
        }
    }

    func registerDevice(name: String, preferredServer: String, tunnelOnly: Bool = false) async throws -> VpnConfig {
        struct Req: Encodable {
            let device_name: String
            let device_type: String
            let device_fingerprint: String
            let wg_public_key: String?
            let preferred_server: String
        }
        return try await request(
            "api/vpn/device/register",
            method: "POST",
            body: Req(
                device_name: name,
                device_type: "ios",
                device_fingerprint: deviceFingerprint,
                wg_public_key: nil,
                preferred_server: preferredServer
            ),
            tunnelOnly: tunnelOnly
        )
    }

    @discardableResult
    func connect(preferredServer: String) async throws -> String? {
        struct Req: Encodable {
            let device_fingerprint: String
            let device_type: String
            let preferred_server: String
        }
        struct Reply: Decodable { let selected_server: String? }
        let reply: Reply = try await request(
            "api/vpn/connect",
            method: "POST",
            body: Req(device_fingerprint: deviceFingerprint, device_type: "ios", preferred_server: preferredServer),
            tunnelOnly: true
        )
        return reply.selected_server
    }

    func disconnect() async throws {
        // This is a best-effort stop notification, not a route-discovery job.
        // Once the local tunnel is gone, WDTT's offline report handles it.
        guard await VpnManager.shared.isApiTunnelActive() else { return }
        struct Req: Encodable { let device_fingerprint: String }
        _ = try await requestOnce("api/vpn/disconnect", method: "POST", body: Req(device_fingerprint: deviceFingerprint),
                                  auth: true, base: PublicApiFailover.tunnelAPI,
                                  allowRefresh: false, verifyTLS: true, timeout: 2)
    }

    func logoutSession(access: String) async {
        guard await VpnManager.shared.isApiTunnelActive() else { return }
        struct Req: Encodable { let device_fingerprint: String }
        _ = try? await requestOnce("api/users/logout", method: "POST",
                                   body: Req(device_fingerprint: deviceFingerprint),
                                   auth: true, base: PublicApiFailover.tunnelAPI,
                                   allowRefresh: false, verifyTLS: true, timeout: 2, accessOverride: access)
    }

    func initPayment(plan: String, promo: String? = nil, base: String, provider: String? = nil) async throws -> PaymentResponse {
        struct Req: Encodable { let plan_type: String; let promo_code: String?; let provider: String? }
        // Creating a payment is a write. Do not replay it on another API base
        // when the first response times out after the backend may have committed.
        let data = try await requestOnce("api/payments/init", method: "POST", body: Req(plan_type: plan, promo_code: promo, provider: provider),
                                         auth: true, base: base, allowRefresh: false, verifyTLS: true, preserveServerError: true)
        return try JSONDecoder().decode(PaymentResponse.self, from: data)
    }

    func previewPayment(plan: String, base: String) async throws -> PaymentPreview {
        struct Req: Encodable { let plan_type: String }
        let data = try await requestOnce("api/payments/preview", method: "POST", body: Req(plan_type: plan),
                                         auth: true, base: base, allowRefresh: true, verifyTLS: true,
                                         timeout: 4, preserveServerError: true, refreshOnSameBase: true)
        return try JSONDecoder().decode(PaymentPreview.self, from: data)
    }

    func paymentStatus(label: String) async throws -> PaymentStatus {
        let safe = label.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? label
        return try await request("api/payments/status/\(safe)")
    }

    func referral() async throws -> ReferralInfo {
        try await request("api/users/me/referral")
    }

    func checkPromo(code: String, plan: String) async throws -> PromoCheck {
        struct Req: Encodable { let code: String; let plan_type: String }
        return try await request("api/payments/promo/check", method: "POST", body: Req(code: code, plan_type: plan))
    }

    func fetchServers() async throws -> VpnServersBody {
        try await request(PublicApiFailover.serverQuery("api/vpn/servers", fingerprint: deviceFingerprint))
    }

    func vpnConfig(preferredServer: String, tunnelOnly: Bool = false) async throws -> VpnConfig {
        try await request(PublicApiFailover.serverQuery("api/vpn/config", fingerprint: deviceFingerprint, preferred: preferredServer),
                          tunnelOnly: tunnelOnly)
    }

    /// Один запрос к Улью. Оборот змейки на тумблере — 2.2 с, поэтому молчащий
    /// адрес не должен съедать больше секунды: дальше конфиг берёт временный VPN.
    func vpnConfigQuick(preferredServer: String) async throws -> VpnConfig {
        let path = PublicApiFailover.serverQuery("api/vpn/config", fingerprint: deviceFingerprint, preferred: preferredServer)
        let data = try await requestOnce(path, method: "GET", body: nil, auth: true,
                                         base: PublicApiFailover.hiveHttps, allowRefresh: true, timeout: 1)
        return try JSONDecoder().decode(VpnConfig.self, from: data)
    }

    func previewVpnConfig(server: String, tunnelActive: Bool, refreshExpiredToken: Bool = false) async throws -> VpnConfig {
        let path = PublicApiFailover.serverQuery("api/vpn/config-preview", fingerprint: deviceFingerprint, preferred: server)
        let bases = tunnelActive ? [PublicApiFailover.tunnelAPI] : PublicApiFailover.paymentPublicBases
        var lastError: Error = APIError.network
        for base in bases {
            do {
                let data = try await requestOnce(path, method: "GET", body: nil, auth: true, base: base,
                                                 allowRefresh: refreshExpiredToken, verifyTLS: true, timeout: 3,
                                                 refreshOnSameBase: tunnelActive && refreshExpiredToken)
                return try JSONDecoder().decode(VpnConfig.self, from: data)
            } catch let error as APIError {
                guard case .network = error else { throw error }
                lastError = error
            } catch let error as URLError {
                lastError = error
            }
            try Task.checkCancellation()
        }
        throw lastError
    }

    func renameDevice(id: String, name: String) async throws {
        struct Req: Encodable { let device_name: String }
        _ = try await requestData("api/users/devices/\(id)", method: "PATCH", body: Req(device_name: name))
    }

    func deleteDevice(id: String) async throws {
        _ = try await requestData("api/users/devices/\(id)", method: "DELETE")
    }

    func logout() { accessToken = nil; refreshToken = nil }
}

// MARK: - Errors

enum APIError: LocalizedError {
    case noServer, invalidURL, network, unauthorized
    case server(String)
    case http(Int, String)
    case bootstrapUnavailable(String)
    var errorDescription: String? {
        switch self {
        case .noServer: return "Сервер не настроен"
        case .invalidURL: return "Неверный URL"
        case .network: return "Ошибка сети"
        case .unauthorized: return "Необходима авторизация"
        case .server(let msg), .http(_, let msg), .bootstrapUnavailable(let msg): return msg
        }
    }
}

// MARK: - Helpers

struct AnyEncodable: Encodable {
    private let _encode: (Encoder) throws -> Void
    init(_ value: Encodable) { _encode = value.encode }
    func encode(to encoder: Encoder) throws { try _encode(encoder) }
}

class TrustAllDelegate: NSObject, URLSessionDelegate {
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.useCredential, URLCredential(trust: challenge.protectionSpace.serverTrust!))
    }
}

struct KeychainHelper {
    static func set(_ value: String, key: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key]
        let attributes = [kSecValueData as String: Data(value.utf8)]
        if SecItemUpdate(query as CFDictionary, attributes as CFDictionary) == errSecItemNotFound {
            SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
        }
    }
    static func get(_ key: String) -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var result: AnyObject?
        SecItemCopyMatching(query as CFDictionary, &result)
        return (result as? Data).flatMap { String(data: $0, encoding: .utf8) }
    }
    static func delete(_ key: String) {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key]
        SecItemDelete(query as CFDictionary)
    }
}
