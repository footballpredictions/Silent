import Foundation

/// Same worker target as Android HashChannelHelper after 1.0.178: 63 by
/// default on the main VPN (seven groups), at most 27 per call slot, never
/// more than 108 in total, and never below one group of 9.
enum WorkerPlan {
    static let perGroup = 9
    static let maxPerHash = 27
    /// Six independent VK Teams call slots, as on Android.
    static let maxHashes = 6
    static let maxTotal = 108
    /// Default for the user: seven groups of nine.
    static let defaultTotal = 63
    static let bootstrap = 3

    static func maxTotal(hashCount: Int) -> Int {
        min(min(max(hashCount, 1), maxHashes) * maxPerHash, maxTotal)
    }

    static func mainTotal(hashCount: Int, serverStreamCount: Int) -> Int {
        let ceiling = maxTotal(hashCount: hashCount)
        let preferred = normalize(defaultTotal, ceiling: ceiling)
        guard serverStreamCount >= perGroup else { return preferred }
        let server = normalize(serverStreamCount, ceiling: ceiling)
        return server > preferred ? server : preferred
    }

    private static func normalize(_ value: Int, ceiling: Int) -> Int {
        let stepped = ((value + perGroup / 2) / perGroup) * perGroup
        return min(max(stepped, perGroup), ceiling)
    }
}
