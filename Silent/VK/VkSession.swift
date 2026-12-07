import Foundation

/// Два способа получения TURN-кредов, как на Android.
///
/// Основной — VK Teams: гость регистрируется сам и создаёт свой звонок, без
/// аккаунта и без ссылки. Слоты — метки звонков, одна запись = один гость.
///
/// Запасной — аккаунт VK (CALL IN): звонков столько, сколько слотов у основного
/// VPN, каждый даёт до 15 наборов своим воркерам.
enum VkSession {
    private static let tokenKey = "vk_access_token"
    private static let userKey = "vk_user_id"
    private static let bootstrapKey = "vk_bootstrap_hash"
    private static let mainKey = "vk_main_hashes"
    private static let callHashKey = "vk_account_call_hash"
    private static let callHashesKey = "vk_account_call_hashes"

    /// Слоты звонков VK Teams: первый — временный VPN, остальные шесть — основной.
    static let teamsBootstrapSlot = "vkteams"
    static let teamsMainSlots = ["vkteams-2", "vkteams-3", "vkteams-4", "vkteams-5", "vkteams-6", "vkteams-7"]

    /// Сколько звонков аккаунта нужно: по одному на каждый слот основного VPN.
    static let accountCallTarget = 6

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

    /// Звонки, созданные аккаунтом. Старая запись с одним звонком читается как
    /// набор из одного.
    static var accountCallHashes: [String] {
        let joined = UserDefaults.standard.string(forKey: callHashesKey)
            ?? UserDefaults.standard.string(forKey: callHashKey)
            ?? ""
        return uniqueInOrder(joined.split(separator: ",").compactMap { VkHash.extract(String($0)) })
    }

    /// Хеш первого звонка аккаунта — слот временного VPN.
    static var accountCallHash: String { accountCallHashes.first ?? "" }

    static func saveAccountCallHashes(_ hashes: [String]) {
        let clean = uniqueInOrder(hashes.compactMap { VkHash.extract($0) })
        if clean.isEmpty {
            UserDefaults.standard.removeObject(forKey: callHashesKey)
            UserDefaults.standard.removeObject(forKey: callHashKey)
        } else {
            UserDefaults.standard.set(clean.joined(separator: ","), forKey: callHashesKey)
            // Первый звонок дублируется в старый ключ: его читает сборка,
            // которая знает только один звонок.
            UserDefaults.standard.set(clean.first, forKey: callHashKey)
        }
    }

    static func saveAccountCallHash(_ hash: String) { saveAccountCallHashes([hash]) }

    /// Убирает повторы, сохраняя порядок: первый звонок остаётся первым.
    private static func uniqueInOrder(_ values: [String]) -> [String] {
        var seen = Set<String>()
        return values.filter { seen.insert($0).inserted }
    }

    /// Запасной путь готов: есть и токен аккаунта, и его звонок.
    static var isAccountReady: Bool {
        accessToken?.isEmpty == false && !accountCallHashes.isEmpty
    }

    /// true = аккаунт VK (запасной путь), false = VK Teams (основной).
    static var usesAccount: Bool { isAccountReady }

    /// Режим для движка: "vk-account" или "teams".
    static var engineAuthMode: String { usesAccount ? "vk-account" : "teams" }

    /// Скольких звонков не хватает до полного набора.
    static var missingAccountCalls: Int { max(0, accountCallTarget - accountCallHashes.count) }

    // ─── Хеши для туннеля ───

    /// Слот для временного VPN: звонок аккаунта (запасной) или слот Teams.
    static var bootstrapHash: String {
        if usesAccount { return accountCallHash }
        return teamsBootstrapSlot
    }

    /// Для основного VPN: звонки аккаунта (запасной) или шесть слотов Teams.
    /// Звонков столько же, сколько слотов Teams, поэтому число воркеров
    /// в обоих путях одинаковое.
    static var mainHashes: [String] {
        if usesAccount { return accountCallHashes }
        return teamsMainSlots
    }

    /// Хеши задаёт приложение, а не сервер (как на Android).
    static var usesDeviceHashes: Bool { true }

    /// Вход через CALL IN прошёл: сохранить токен и звонки аккаунта.
    static func applyAccount(token: String, userId id: Int64, callHashes: [String]) {
        accessToken = token
        if id > 0 { userId = id }
        saveAccountCallHashes(callHashes)
    }

    /// Выход из ВК: убирает токен и звонки аккаунта, возвращает основной путь.
    static func clear() {
        accessToken = nil
        userId = 0
        UserDefaults.standard.removeObject(forKey: bootstrapKey)
        UserDefaults.standard.removeObject(forKey: mainKey)
        UserDefaults.standard.removeObject(forKey: callHashKey)
        UserDefaults.standard.removeObject(forKey: callHashesKey)
    }
}
