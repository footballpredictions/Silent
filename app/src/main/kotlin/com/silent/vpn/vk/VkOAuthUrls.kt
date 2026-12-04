package com.silent.vpn.vk

import java.net.URLEncoder

/** Вход VK: сначала сайт, затем token через implicit OAuth клиента звонков. */
object VkOAuthUrls {
    const val SITE_LOGIN = "https://vk.ru/"

    /** Лента / главная VK — не форма входа. Уже авторизованных нельзя оставлять внутри сайта. */
    fun isLoggedInSitePage(url: String): Boolean {
        val raw = url.trim().substringBefore('#').substringBefore('?').lowercase()
        if (raw.isBlank()) return false
        if (raw.contains("oauth.vk") || raw.contains("/authorize") || raw.contains("id.vk")) return false
        if (raw.contains("/login") || raw.contains("act=auth")) return false
        val hostPath = raw.removePrefix("https://").removePrefix("http://").trimEnd('/')
        if (hostPath == "vk.ru" || hostPath == "vk.com" || hostPath == "m.vk.ru" || hostPath == "m.vk.com") {
            return true
        }
        return hostPath.contains("/feed") ||
            hostPath.endsWith("/im") ||
            hostPath.contains("/feed/")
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
}
