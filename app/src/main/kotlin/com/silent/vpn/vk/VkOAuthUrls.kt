package com.silent.vpn.vk

import java.net.URLEncoder

/** Вход VK: сначала сайт, затем token через implicit OAuth клиента звонков. */
object VkOAuthUrls {
    const val SITE_LOGIN = "https://m.vk.ru/login"

    /** Лента уже после входа. Голая главная — это ещё форма, не сессия. */
    fun isLoggedInSitePage(url: String): Boolean {
        val raw = url.trim().substringBefore('#').substringBefore('?').lowercase()
        if (raw.isBlank() || isAuthChallenge(url)) return false
        if (raw.contains("oauth.vk") || raw.contains("/authorize") || raw.contains("id.vk")) return false
        val hostPath = raw.removePrefix("https://").removePrefix("http://").trimEnd('/')
        return hostPath.contains("/feed") || hostPath.endsWith("/im") || hostPath.contains("/feed/")
    }

    /** Пароль, VK ID и проверка «не робот» — со страницы нельзя уходить. */
    fun isAuthChallenge(url: String): Boolean {
        val raw = url.trim().lowercase()
        if (raw.isBlank()) return false
        if (raw.contains("not_robot") || raw.contains("captcha")) return true
        if (raw.contains("/login") || raw.contains("act=auth")) return true
        val idHost = raw.contains("id.vk.ru") || raw.contains("id.vk.com")
        return idHost && (raw.contains("auth") || raw.contains("login"))
    }

    fun scrapeAuthorizeUrl(): String {
        val redirect = URLEncoder.encode(VkOAuthConfig.REDIRECT_URI, Charsets.UTF_8.name())
        return "https://oauth.vk.com/authorize" +
            "?client_id=${VkOAuthConfig.CLIENT_ID}" +
            "&display=mobile" +
            "&redirect_uri=$redirect" +
            "&response_type=token" +
            "&scope=${VkOAuthConfig.SCOPE}" +
            "&v=${VkOAuthConfig.API_VERSION}" +
            "&revoke=1"
    }

    fun buildAuthorizeUrl(state: String): String {
        val encodedState = URLEncoder.encode(state, Charsets.UTF_8.name())
        return scrapeAuthorizeUrl() + "&state=$encodedState"
    }

    /** Страница с именем аккаунта и «Продолжить», без мобильного спиннера. */
    fun interactiveAuthorizeUrl(authorizeUrl: String): String =
        if (authorizeUrl.contains("display=mobile")) {
            authorizeUrl.replace("display=mobile", "display=page")
        } else {
            authorizeUrl
        }
}
