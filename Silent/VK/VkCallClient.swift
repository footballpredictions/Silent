import Foundation

enum VkCallClient {
    struct StartedCall {
        let callId: String
        let hash: String
        let joinLink: String
        let okJoinLink: String
    }

    private static let callsHost = "https://calls.okcdn.ru"
    private static let appKey = "CGMMEJLGDIHBABABA"

    /// Звонки аккаунта для запасного пути (CALL IN). Движок получает из каждого
    /// до 15 разных наборов TURN-кредов, поэтому шести звонков хватает на
    /// все слоты основного VPN. Звонки не завершаются: они живут, пока
    /// работает туннель.
    static func createAccountCall(accessToken: String) async throws -> StartedCall {
        _ = try? await closeOpenCalls(accessToken)
        return try await createCall(accessToken)
    }

    /// Ещё несколько звонков, не закрывая открытые: так дополняется набор
    /// аккаунта, не трогая звонки, которые уже работают.
    static func createMoreHashes(accessToken: String, count: Int) async throws -> [String] {
        var hashes: [String] = []
        var attempts = 0
        while hashes.count < count && attempts < count + 4 {
            if attempts > 0 { try await Task.sleep(nanoseconds: 380_000_000) }
            attempts += 1
            guard let call = try? await createCall(accessToken) else { continue }
            _ = try? await hangup(accessToken: accessToken, call: call)
            if !hashes.contains(call.hash) { hashes.append(call.hash) }
        }
        return hashes
    }

    static func createHashes(accessToken: String, count: Int = 5) async throws -> [String] {
        try await closeOpenCalls(accessToken)
        var hashes: [String] = []
        var attempts = 0
        while hashes.count < count && attempts < count + 4 {
            if attempts > 0 { try await Task.sleep(nanoseconds: 380_000_000) }
            attempts += 1
            guard let call = try? await createCall(accessToken) else { continue }
            _ = try? await hangup(accessToken: accessToken, call: call)
            if !hashes.contains(call.hash) { hashes.append(call.hash) }
        }
        if hashes.count < count { throw VkCallError("Не удалось создать звонки VK") }
        return hashes
    }

    static func createCall(_ accessToken: String) async throws -> StartedCall {
        let body = try await vkPost("calls.start", token: accessToken)
        if let error = body["error"] as? [String: Any] {
            let code = error["error_code"] as? Int ?? 0
            let message = error["error_msg"] as? String ?? "calls.start error"
            throw VkCallError(code > 0 ? "[\(code)] \(message)" : message)
        }
        let response = body["response"] as? [String: Any] ?? [:]
        let callId = (response["call_id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let joinLink = response["join_link"] as? String ?? ""
        let okJoinLink = response["ok_join_link"] as? String ?? ""
        guard let hash = VkHash.fromStartedCall(okJoinLink: okJoinLink, joinLink: joinLink) else {
            throw VkCallError("join_link без хеша")
        }
        if callId.isEmpty { throw VkCallError("пустой call_id") }
        return StartedCall(callId: callId, hash: hash, joinLink: joinLink, okJoinLink: okJoinLink)
    }

    static func closeOpenCalls(_ accessToken: String) async throws {
        let ids = try await currentCallIds(accessToken)
        if ids.isEmpty { return }
        if let session = try? await sessionKey(accessToken) {
            for id in ids {
                _ = try? await okPost("vchat.hangupConversation", fields: [
                    "session_key": session,
                    "conversationId": id,
                    "reason": "HUNGUP",
                ])
            }
        }
        let leftover = (try? await currentCallIds(accessToken)) ?? []
        for id in leftover {
            _ = try? await vkPost("calls.forceFinish", token: accessToken, extra: ["call_id": id])
            try? await Task.sleep(nanoseconds: 80_000_000)
        }
    }

    private static func hangup(accessToken: String, call: StartedCall) async throws {
        let session = try await sessionKey(accessToken)
        let join = VkHash.fromStartedCall(okJoinLink: call.okJoinLink, joinLink: call.joinLink) ?? ""
        if !join.isEmpty {
            _ = try? await okPost("vchat.joinConversationByLink", fields: [
                "session_key": session,
                "joinLink": join,
                "isVideo": "false",
                "protocolVersion": "5",
                "capabilities": "2F7F",
            ])
        }
        _ = try await okPost("vchat.hangupConversation", fields: [
            "session_key": session,
            "conversationId": call.callId,
            "reason": "HUNGUP",
        ])
        try await Task.sleep(nanoseconds: 400_000_000)
    }

    private static func currentCallIds(_ accessToken: String) async throws -> [String] {
        let body = try await vkPost("messages.getCurrentCalls", token: accessToken)
        if body["error"] != nil { return [] }
        let root = body["response"] as? [String: Any] ?? body
        let items = root["items"] as? [[String: Any]] ?? []
        return items.compactMap { item in
            let call = item["active_call"] as? [String: Any] ?? item
            let id = [call["call_id"] as? String, call["id"] as? String, item["call_id"] as? String]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .first { !$0.isEmpty }
            return id
        }
    }

    private static func sessionKey(_ accessToken: String) async throws -> String {
        let tokenBody = try await vkPost("messages.getCallToken", token: accessToken, extra: ["env": "production"])
        if tokenBody["error"] != nil { throw VkCallError("getCallToken") }
        let issued = tokenBody["response"] as? [String: Any] ?? tokenBody
        let callToken = issued["token"] as? String ?? ""
        if callToken.isEmpty { throw VkCallError("пустой token звонка") }
        let sessionData: [String: Any] = [
            "version": 3,
            "device_id": UUID().uuidString,
            "client_version": "2.8.12",
            "client_type": "SDK_JS",
            "auth_token": callToken,
        ]
        let encoded = String(data: try JSONSerialization.data(withJSONObject: sessionData), encoding: .utf8) ?? "{}"
        let session = try await okPost("auth.anonymLogin", fields: ["session_data": encoded])
        let key = session["session_key"] as? String ?? ""
        if key.isEmpty { throw VkCallError("нет session_key") }
        return key
    }

    private static func vkPost(_ method: String, token: String, extra: [String: String] = [:]) async throws -> [String: Any] {
        var last: [String: Any] = [:]
        for attempt in 0..<3 {
            var fields = ["v": "5.199"]
            for (key, value) in extra where key != "access_token" { fields[key] = value }
            let body = try await form("https://api.vk.ru/method/\(method)", fields: fields, bearer: token)
            last = body
            let code = (body["error"] as? [String: Any])?["error_code"] as? Int ?? 0
            if code != 10 || attempt == 2 { return body }
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
        return last
    }

    private static func okPost(_ method: String, fields: [String: String]) async throws -> [String: Any] {
        var payload = fields
        payload["method"] = method
        payload["format"] = "JSON"
        payload["application_key"] = appKey
        let body = try await form("\(callsHost)/fb.do", fields: payload, bearer: nil)
        if let code = body["error_code"] as? Int, code != 0 {
            throw VkCallError(body["error_msg"] as? String ?? method)
        }
        return body
    }

    private static func form(_ url: String, fields: [String: String], bearer: String?) async throws -> [String: Any] {
        var request = URLRequest(url: URL(string: url)!)
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        if let bearer { request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        request.httpBody = fields.map { key, value in
            "\(key.formEscaped)=\(value.formEscaped)"
        }.joined(separator: "&").data(using: .utf8)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw VkCallError("VK HTTP")
        }
        return (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}

struct VkCallError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private extension String {
    var formEscaped: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? self
    }
}
