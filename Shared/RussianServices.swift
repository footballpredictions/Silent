import Foundation

struct RussianRoutingPolicy: Codable {
    var schema_version: Int
    var revision: String
    var profile: String? = nil
    var direct_domains: [String]
    var direct_exact_domains: [String]? = nil
    var vpn_domains: [String]
    var enabled: Bool? = nil

    var valid: Bool {
        guard schema_version == 1, revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { return false }
        return [direct_domains, direct_exact_domains ?? [], vpn_domains].allSatisfy { domains in
            domains.count <= (profile == "unified" ? 4096 : 2000) && domains.allSatisfy { domain in
                !domain.isEmpty && domain.utf8.count <= 253 && domain.split(separator: ".", omittingEmptySubsequences: false).allSatisfy {
                    $0.range(of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", options: .regularExpression) != nil
                }
            }
        }
    }
}

enum RussianServices {
    static let legacyPolicyPath = "/api/vpn/routing-policy"
    static let policyPath = legacyPolicyPath + "?profile=unified"

    static var enabled: Bool {
        get { UserDefaults.standard.bool(forKey: "ru_direct") }
        set { UserDefaults.standard.set(newValue, forKey: "ru_direct") }
    }
    private static var cacheURL: URL? { AppIdentity.groupURL?.appendingPathComponent("russian-policy.json") }
    static func policy(enabled: Bool) -> RussianRoutingPolicy? {
        let urls = [cacheURL, Bundle.main.url(forResource: "russian-services-policy", withExtension: "json")].compactMap { $0 }
        for url in urls {
            if let data = try? Data(contentsOf: url), data.count <= 262144,
               var value = try? JSONDecoder().decode(RussianRoutingPolicy.self, from: data), value.valid {
                value.enabled = enabled
                return value
            }
        }
        return nil
    }
    static func refresh(fetchGateway: (() async throws -> Data)? = nil) async -> RussianRoutingPolicy? {
        func validated(_ data: Data) throws -> RussianRoutingPolicy? {
            guard data.count <= 262144 else { return nil }
            var value = try JSONDecoder().decode(RussianRoutingPolicy.self, from: data)
            guard value.valid else { return nil }
            value.enabled = true
            if let url = cacheURL { try data.write(to: url, options: .atomic) }
            return value
        }
        guard !Task.isCancelled else { return nil }
        // The provider supplies an explicit through-tunnel connection. Its
        // ordinary sockets follow the physical path, including private IPs.
        if let fetchGateway {
            do {
                let data = try await fetchGateway()
                guard !Task.isCancelled else { return nil }
                if let value = try validated(data) { return value }
            } catch { /* Preserve the existing public fallbacks and cache. */ }
        }
        guard !Task.isCancelled else { return nil }
        let bases = ["https://89-125-188-100.nip.io", "http://87.58.213.193:9100", "http://78.17.74.27:9100", "http://192.177.26.38:9100", "http://89.37.192.241:9100"]
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 2.5
        configuration.timeoutIntervalForResource = 3
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        for base in bases {
            if Task.isCancelled { return nil }
            do {
                var (data, response) = try await session.data(from: URL(string: base + policyPath)!)
                if let status = (response as? HTTPURLResponse)?.statusCode, status == 400 || status == 404 {
                    (data, response) = try await session.data(from: URL(string: base + legacyPolicyPath)!)
                }
                guard !Task.isCancelled else { return nil }
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { continue }
                if let value = try validated(data) { return value }
            } catch { /* Keep the last validated policy when offline. */ }
        }
        return nil
    }
}
