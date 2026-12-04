package com.silent.vpn.vk

import java.net.HttpURLConnection
import java.net.URL

/** После сессии сайта VK проходит OAuth-редиректы и забирает token из Location. */
object VkAccountTokenScraper {
    private const val MAX_HOPS = 15

    fun scrape(cookies: String, userAgent: String, authorizeUrl: String): Result<VkOAuthToken.Result> {
        return runCatching {
            var endpoint = authorizeUrl
            repeat(MAX_HOPS) {
                val connection = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    requestMethod = "GET"
                    setRequestProperty("Cookie", cookies)
                    setRequestProperty("User-Agent", userAgent)
                    setRequestProperty("Accept", "text/html,application/xhtml+xml")
                    connectTimeout = 15_000
                    readTimeout = 15_000
                }
                val code = connection.responseCode
                if (code in 300..399) {
                    val next = connection.getHeaderField("Location")
                        ?: throw IllegalStateException("редирект без Location")
                    VkOAuthToken.parse(next)?.let { return@runCatching it }
                    endpoint = next
                    return@repeat
                }
                if (code != 200) {
                    throw IllegalStateException("OAuth HTTP $code")
                }
                val html = connection.inputStream.bufferedReader().use { it.readText() }
                val jsTarget = Regex("location\\.href\\s*=\\s*[\"']([^\"']+)[\"']")
                    .find(html)?.groupValues?.getOrNull(1)
                if (jsTarget != null) {
                    VkOAuthToken.parse(jsTarget)?.let { return@runCatching it }
                    endpoint = jsTarget
                    return@repeat
                }
                val grant = Regex("""(https://login\.vk\.(?:com|ru)/\?act=grant_access[^"'\\\s<]+)""")
                    .find(html)?.groupValues?.getOrNull(1)?.replace("&amp;", "&")
                if (grant != null) {
                    endpoint = grant
                    return@repeat
                }
                throw IllegalStateException("не удалось перехватить access_token")
            }
            error("не удалось перехватить access_token")
        }
    }
}
