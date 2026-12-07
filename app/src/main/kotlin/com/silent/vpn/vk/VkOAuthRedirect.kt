package com.silent.vpn.vk

import java.net.URI

object VkOAuthRedirect {
    fun isBlankPage(url: String): Boolean {
        val parsed = runCatching { URI(url.trim()) }.getOrNull() ?: return false
        if (!parsed.scheme.equals("https", ignoreCase = true) || parsed.rawPath != "/blank.html") return false
        val host = parsed.host?.lowercase() ?: return false
        return host == "vk.ru" || host.endsWith(".vk.ru") || host == "vk.com" || host.endsWith(".vk.com")
    }
}
