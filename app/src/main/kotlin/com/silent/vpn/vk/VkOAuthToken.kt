package com.silent.vpn.vk

object VkOAuthToken {
    data class Result(val accessToken: String, val userId: Long, val expiresIn: Long = 0L)

    fun parse(url: String): Result? {
        val raw = url.trim()
        if (raw.isEmpty() || !raw.contains("access_token=")) return null
        val fragment = when {
            raw.contains('#') -> raw.substringAfter('#')
            raw.contains('?') && raw.substringAfter('?').contains("access_token=") -> raw.substringAfter('?')
            else -> raw
        }
        val params = fragment.split('&').mapNotNull { part ->
            val idx = part.indexOf('=')
            if (idx <= 0) null else part.substring(0, idx) to part.substring(idx + 1)
        }.toMap()
        val token = params["access_token"]?.trim().orEmpty()
        if (token.isBlank()) return null
        val userId = params["user_id"]?.toLongOrNull() ?: 0L
        val expiresIn = params["expires_in"]?.toLongOrNull() ?: 0L
        return Result(accessToken = token, userId = userId, expiresIn = expiresIn)
    }
}
