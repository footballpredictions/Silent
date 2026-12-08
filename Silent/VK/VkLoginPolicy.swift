import Foundation

enum VkGrant {
    struct Accepted: Equatable {
        let accessToken: String
        let userId: Int64
    }

    enum Step: Equatable {
        case accept(Accepted)
        case retry
        case reject(String)
        case hold
        case ignore
    }

    static func read(_ url: String) -> Step {
        let raw = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.isEmpty { return .ignore }
        let payload: String
        if raw.contains("#") {
            payload = String(raw.split(separator: "#", maxSplits: 1).last ?? "")
        } else if raw.contains("?") {
            payload = String(raw.split(separator: "?", maxSplits: 1).last ?? "")
        } else {
            payload = raw
        }
        let before = raw.split(separator: "#", maxSplits: 1).first.map(String.init) ?? raw
        let beforeQuery = before.split(separator: "?", maxSplits: 1).first.map(String.init) ?? before
        if payload.isEmpty || payload == beforeQuery {
            if !payload.contains("=") { return .ignore }
        }
        var params: [String: String] = [:]
        for part in payload.split(separator: "&") {
            guard let idx = part.firstIndex(of: "="), idx != part.startIndex else { continue }
            let key = String(part[..<idx])
            let value = String(part[part.index(after: idx)...]).removingPercentEncoding ?? ""
            params[key] = value
        }
        let token = params["access_token"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if token.isEmpty && (params["error"] != nil || payload.contains("error=")) {
            let message = params["error_description"].flatMap { $0.isEmpty ? nil : $0 }
                ?? params["error"].flatMap { $0.isEmpty ? nil : $0 }
                ?? "Ошибка входа VK"
            return .reject(message)
        }
        // silent_token — промежуточный шаг: за ним идёт подтверждение доступа.
        if token.isEmpty && payload.contains("silent_token") { return .hold }
        if token.isEmpty { return .ignore }
        // Токен со сроком тоже подходит для звонков: вход завершаем сразу.
        return .accept(Accepted(accessToken: token, userId: Int64(params["user_id"] ?? "") ?? 0))
    }
}

enum VkOAuthUrls {
    static let siteLogin = "https://m.vk.ru/login"
    static let clientID = "7793118"
    static let scope = "1073737727"
    static let apiVersion = "5.199"
    static let redirect = "https://oauth.vk.ru/blank.html"

    static func isLoggedInSitePage(_ url: String) -> Bool {
        let raw = url.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: "#").first.map(String.init)?
            .split(separator: "?").first.map(String.init)?.lowercased() ?? ""
        if raw.isEmpty || isAuthChallenge(url) { return false }
        if raw.contains("oauth.vk") || raw.contains("/authorize") || raw.contains("id.vk") { return false }
        let hostPath = raw.replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return hostPath.contains("/feed") || hostPath.hasSuffix("/im") || hostPath.contains("/feed/")
    }

    static func isAuthChallenge(_ url: String) -> Bool {
        let raw = url.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if raw.isEmpty || raw == "about:blank" || raw.hasPrefix("about:") { return true }
        if raw.contains("not_robot") || raw.contains("captcha") { return true }
        if raw.contains("/login") || raw.contains("act=auth") || raw.contains("password") { return true }
        let idHost = raw.contains("id.vk.ru") || raw.contains("id.vk.com")
        return idHost && (raw.contains("auth") || raw.contains("login"))
    }

    /// Страница VK, на которую приходит redirect с токеном (или с предупреждением).
    static func isBlankPage(_ url: String) -> Bool {
        guard let parts = URLComponents(string: url.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", parts.path == "/blank.html",
              let host = parts.host?.lowercased() else { return false }
        return host == "vk.ru" || host.hasSuffix(".vk.ru") || host == "vk.com" || host.hasSuffix(".vk.com")
    }

    /// OAuth клиента звонков открываем только когда сессия сайта уже есть и
    /// на экране не форма пароля, не проверка и не пустой redirect.
    /// Иначе страница пароля сменяется белым oauth-спиннером.
    static func shouldOpenGrant(url: String, hasSession: Bool) -> Bool {
        guard hasSession else { return false }
        if isAuthChallenge(url) || isBlankPage(url) { return false }
        return true
    }

    static func authorizeURL() -> String {
        let encoded = redirect.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? redirect
        return "https://oauth.vk.com/authorize?client_id=\(clientID)&display=mobile&redirect_uri=\(encoded)&response_type=token&scope=\(scope)&v=\(apiVersion)&revoke=1"
    }

    static func interactiveAuthorizeURL(_ authorizeURL: String) -> String {
        authorizeURL.replacingOccurrences(of: "display=mobile", with: "display=page")
    }
}

enum VkHash {
    static func extract(_ raw: String) -> String? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if let query = text.firstIndex(of: "?") { text = String(text[..<query]) }
        if let hash = text.firstIndex(of: "#") { text = String(text[..<hash]) }
        text = text.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let found = firstMatch(text, pattern: #"/joincall/([A-Za-z0-9_\-]+)"#) { return found }
        if let found = firstMatch(text, pattern: #"/join/([A-Za-z0-9_\-]+)"#) { return found }
        if let found = firstMatch(text, pattern: #"join/([A-Za-z0-9_\-]+)"#) { return found }
        let last = text.split(separator: "/").last.map(String.init) ?? text
        if text.contains("/"), (6...128).contains(last.count), isToken(last) { return last }
        let bare = text.replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "www.", with: "")
        if (6...128).contains(bare.count), isToken(bare), !bare.contains("/") { return bare }
        return nil
    }

    static func fromStartedCall(okJoinLink: String, joinLink: String) -> String? {
        let ok = okJoinLink.trimmingCharacters(in: .whitespacesAndNewlines)
        if !ok.isEmpty {
            if let hash = extract(ok) { return hash }
            if !ok.contains("://"), !ok.contains("/"), (6...256).contains(ok.count) { return ok }
        }
        if let hash = extract(joinLink) { return hash }
        let last = pathTail(joinLink)
        return isToken(last) && (6...128).contains(last.count) ? last : nil
    }

    private static func pathTail(_ raw: String) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let beforeQuery = text.split(separator: "?").first else { return "" }
        text = String(beforeQuery)
        guard let beforeHash = text.split(separator: "#").first else { return "" }
        text = String(beforeHash)
        text = text.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let segment = text.split(separator: "/").last else { return "" }
        return String(segment)
    }

    private static func isToken(_ value: String) -> Bool {
        !value.isEmpty && value.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
    }

    private static func firstMatch(_ text: String, pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return nil }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, range: range), match.numberOfRanges > 1,
              let hit = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[hit]).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }
}

