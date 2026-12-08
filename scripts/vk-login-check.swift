@main
enum VkLoginCheck {
    static func main() {
        precondition(VkOAuthUrls.isLoggedInSitePage("https://vk.ru/") == false)
        precondition(VkOAuthUrls.isLoggedInSitePage("https://m.vk.ru/") == false)
        precondition(VkOAuthUrls.isLoggedInSitePage("https://vk.ru/feed") == true)
        precondition(VkOAuthUrls.isAuthChallenge("https://id.vk.ru/not_robot_captcha") == true)
        precondition(VkOAuthUrls.isAuthChallenge("https://id.vk.ru/auth?uuid=1") == true)
        precondition(VkOAuthUrls.isAuthChallenge("https://id.vk.ru/") == false)
        precondition(VkOAuthUrls.isAuthChallenge("about:blank") == true)
        precondition(VkOAuthUrls.isAuthChallenge("https://m.vk.ru/login") == true)
        precondition(VkOAuthUrls.isAuthChallenge("https://vk.ru/feed") == false)
        precondition(VkOAuthUrls.interactiveAuthorizeURL(VkOAuthUrls.authorizeURL()).contains("display=page"))
        // Пароль, пустое окно и blank.html не подменяются OAuth: иначе белый экран и кружок.
        precondition(VkOAuthUrls.shouldOpenGrant(url: "about:blank", hasSession: true) == false)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://m.vk.ru/login", hasSession: true) == false)
        precondition(VkOAuthUrls.isAuthChallenge("https://id.vk.com/auth/password") == true)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://id.vk.ru/auth?uuid=1", hasSession: true) == false)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://id.vk.com/auth/password", hasSession: true) == false)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://oauth.vk.ru/blank.html", hasSession: true) == false)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://vk.ru/feed", hasSession: false) == false)
        precondition(VkOAuthUrls.shouldOpenGrant(url: "https://vk.ru/feed", hasSession: true) == true)

        let permanent = "https://oauth.vk.ru/blank.html#access_token=abc&expires_in=0&user_id=7"
        guard case .accept(let grant) = VkGrant.read(permanent) else { preconditionFailure("permanent token") }
        precondition(grant.accessToken == "abc" && grant.userId == 7)
        // A token with an expiry still works for calls: it is a success, not a retry.
        guard case .accept(let timed) = VkGrant.read("https://oauth.vk.ru/blank.html#access_token=abc&expires_in=3600&user_id=7") else {
            preconditionFailure("timed token")
        }
        precondition(timed.accessToken == "abc" && timed.userId == 7)
        precondition(VkGrant.read("https://oauth.vk.ru/blank.html#silent_token=temp") == .hold)
        precondition(VkGrant.read("https://oauth.vk.ru/blank.html") == .ignore)
        if case .reject = VkGrant.read("https://oauth.vk.ru/blank.html#error=access_denied&error_description=no") {} else {
            preconditionFailure("oauth error")
        }

        precondition(VkHash.extract("https://vk.ru/call/join/Example_VK-hash-123456789") == "Example_VK-hash-123456789")
        precondition(VkHash.fromStartedCall(okJoinLink: "room-hash", joinLink: "") == "room-hash")
        precondition(VkHash.fromStartedCall(okJoinLink: "", joinLink: "?Example_VK-hash-123456789") == "Example_VK-hash-123456789")
        precondition(VkHash.fromStartedCall(okJoinLink: "", joinLink: "short") == nil)
        print("PASS: VK login grant, site page and call hash")
    }
}
