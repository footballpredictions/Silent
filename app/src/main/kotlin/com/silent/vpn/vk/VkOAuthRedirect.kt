package com.silent.vpn.vk

import java.net.URI

object VkOAuthRedirect {
    fun isBlankPage(url: String): Boolean {
        val parsed = runCatching { URI(url.trim()) }.getOrNull() ?: return false
        val path = parsed.path.orEmpty()
        if (!path.endsWith("/blank.html") && path != "blank.html") return false
        val host = parsed.host.orEmpty()
        return host.contains("oauth.vk") ||
            host.endsWith("vk.ru") ||
            host.endsWith("vk.com")
    }
}
