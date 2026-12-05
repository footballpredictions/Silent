import Foundation

/// Same worker target as Android HashChannelHelper: 18 per hash by default,
/// at most 27 per hash, and never below one group of 9 on the main VPN.
enum WorkerPlan {
    static let perGroup = 9
    static let perHashDefault = 18
    static let maxPerHash = 27
    static let maxHashes = 4
    static let maxTotal = 108
    static let bootstrap = 3

    static func mainTotal(hashCount: Int, serverStreamCount: Int) -> Int {
        let hashes = min(max(hashCount, 1), maxHashes)
        let ceiling = min(hashes * maxPerHash, maxTotal)
        let preferred = normalize(hashes * perHashDefault, ceiling: ceiling)
        guard serverStreamCount >= perGroup else { return preferred }
        let server = normalize(serverStreamCount, ceiling: ceiling)
        return server > preferred ? server : preferred
    }

    private static func normalize(_ value: Int, ceiling: Int) -> Int {
        let stepped = ((value + perGroup / 2) / perGroup) * perGroup
        return min(max(stepped, perGroup), ceiling)
    }
}
