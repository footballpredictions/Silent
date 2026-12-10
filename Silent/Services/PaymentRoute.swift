import Foundation

/// A read-only calculation can hand its live route to the subsequent init call.
/// Never share that route across accounts, plans, connections or expiry.
struct PaymentRouteReservation<Value> {
    let account: String
    let plan: String
    let connection: String
    let expires: Date
    let value: Value

    func reuse(account: String, plan: String, connection: String?, now: Date = Date()) -> Value? {
        guard self.account == account, self.plan == plan, self.connection == connection,
              now < expires else { return nil }
        return value
    }
}

enum PaymentRoute {
    static let site = URL(string: "https://yoomoney.ru/")!
    static let rollyPay = URL(string: "https://pay.rollypay.io/")!

    static func isCheckoutURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let host = url.host?.lowercased() else { return false }
        return host == site.host || host == rollyPay.host
    }

    static func check(host: String? = nil) async -> Bool {
        await PaymentConnectivity.check(host: host ?? site.host!)
    }

    /// Connected/handshake can precede propagation of the app's DNS and routes.
    @MainActor
    static func waitUntilReady(attempts: Int, delayNanoseconds: UInt64 = 250_000_000,
                               check: () async throws -> Bool) async throws -> Bool {
        for attempt in 0..<max(0, attempts) {
            try Task.checkCancellation()
            if try await check() { return true }
            if attempt + 1 < attempts { try await Task.sleep(nanoseconds: delayNanoseconds) }
        }
        return false
    }

    @MainActor
    static func choose<Route>(_ routes: [Route], start: (Route) async throws -> Void,
                              probe: () async throws -> Bool, stop: () async -> Bool) async throws -> Int? {
        for (index, route) in routes.enumerated() {
            try Task.checkCancellation()
            do {
                try await start(route)
            } catch {
                try Task.checkCancellation()
                guard await stop() else { return nil }
                continue
            }
            if try await probe() {
                try Task.checkCancellation()
                return index
            }
            try Task.checkCancellation()
            guard await stop() else { return nil }
        }
        return nil
    }

}
