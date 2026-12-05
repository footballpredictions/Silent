import Foundation

enum VkSession {
    private static let tokenKey = "vk_access_token"
    private static let userKey = "vk_user_id"
    private static let bootstrapKey = "vk_bootstrap_hash"
    private static let mainKey = "vk_main_hashes"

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

    static var bootstrapHash: String {
        UserDefaults.standard.string(forKey: bootstrapKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    static var mainHashes: [String] {
        guard let data = UserDefaults.standard.data(forKey: mainKey),
              let values = try? JSONDecoder().decode([String].self, from: data) else { return [] }
        return values.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    }

    static var usesDeviceHashes: Bool {
        accessToken?.isEmpty == false && !bootstrapHash.isEmpty && !mainHashes.isEmpty
    }

    static func apply(created: [String]) {
        let unique = created.compactMap(VkHash.extract).reduce(into: [String]()) { list, hash in
            if !list.contains(hash) { list.append(hash) }
        }
        UserDefaults.standard.removeObject(forKey: bootstrapKey)
        UserDefaults.standard.removeObject(forKey: mainKey)
        guard unique.count >= 5 else { return }
        UserDefaults.standard.set(unique[0], forKey: bootstrapKey)
        let main = Array(unique.dropFirst().prefix(4))
        if let data = try? JSONEncoder().encode(main) {
            UserDefaults.standard.set(data, forKey: mainKey)
        }
    }

    static func clear() {
        accessToken = nil
        userId = 0
        UserDefaults.standard.removeObject(forKey: bootstrapKey)
        UserDefaults.standard.removeObject(forKey: mainKey)
    }
}
