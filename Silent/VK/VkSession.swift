import Foundation

/// Два способа получения TURN-кредов, как на Android.
///
/// Основной — VK Teams: гость регистрируется сам и создаёт свой звонок, без
/// аккаунта и без ссылки. Слоты — метки звонков, одна запись = один гость.
///
/// Запасной — аккаунт VK (CALL IN): один звонок аккаунта даёт до 15 наборов.
enum VkSession {
    private static let tokenKey = "vk_access_token"
    private static let userKey = "vk_user_id"
    private static let bootstrapKey = "vk_bootstrap_hash"
    private static let mainKey = "vk_main_hashes"
    private static let callHashKey = "vk_account_call_hash"

    /// Слоты звонков VK Teams: первый — временный VPN, остальные шесть — основной.
    static let teamsBootstrapSlot = "vkteams"
    static let teamsMainSlots = ["vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6", "vkteams-7"]

    static var accessToken: String? {
        get {
            let value = KeychainHelper.get(tokenKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return value.isEmpty ? nil : value
        }
        set {
            if let newValue, !newValue.isEmpty { KeychainHelper.set(newValue, key: tokenKey) }
            else { KeychainHelper.delete(tokenKey) }
        }
    }

    static var userId: Int64 {
        get { Int64(UserDefaults.standard.string(forKey: userKey) ?? "") ?? 0 }
        set { UserDefaults.standard.set(String(newValue), forKey: userKey) }
    }

    // ─── Запасной путь: аккаунт VK (CALL IN) ───

    /// Хеш звонка, созданного аккаунтом: один звонок даёт до 15 наборов TURN.
    static var accountCallHash: String {
        UserDefaults.standard.string(forKey: callHashKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    static func saveAccountCallHash(_ hash: String) {
        UserDefaults.standard.set(hash, forKey: callHashKey)
    }

    /// Запасной путь готов: есть и токен аккаунта, и его звонок.
    static var isAccountReady: Bool {
        accessToken?.isEmpty == false && !accountCallHash.isEmpty
    }

    /// true = аккаунт VK (запасной путь), false = VK Teams (основной).
    static var usesAccount: Bool { isAccountReady }

    /// Режим для движка: "vk-account" или "teams".
    static var engineAuthMode: String { usesAccount ? "vk-account" : "teams" }

    // ─── Хеши для туннеля ───

    /// Слот для временного VPN: звонок аккаунта (запасной) или слот Teams.
    static var bootstrapHash: String {
        if usesAccount { return accountCallHash }
        return teamsBootstrapSlot
    }

    /// Для основного VPN: звонок аккаунта (запасной) или шесть слотов Teams.
    static var mainHashes: [String] {
        if usesAccount { return [accountCallHash] }
        return teamsMainSlots
    }

    /// Хеши задаёт приложение, а не сервер (как на Android).
    static var usesDeviceHashes: Bool { true }

    /// Вход через CALL IN прошёл: сохранить токен и звонок аккаунта.
    static func applyAccount(token: String, userId id: Int64, callHash: String) {
        accessToken = token
        if id > 0 { userId = id }
        saveAccountCallHash(callHash)
    }

    /// Выход из ВК: убирает токен и звонок аккаунта, возвращает основной путь.
    static func clear() {
        accessToken = nil
        userId = 0
        UserDefaults.standard.removeObject(forKey: bootstrapKey)
        UserDefaults.standard.removeObject(forKey: mainKey)
        UserDefaults.standard.removeObject(forKey: callHashKey)
    }
}
