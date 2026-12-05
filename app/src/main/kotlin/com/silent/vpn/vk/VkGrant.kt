package com.silent.vpn.vk

import java.net.URLDecoder

/** Разбор ответа implicit OAuth: постоянный доступ принимаем, короткий — один повтор. */
object VkGrant {
    data class Accepted(val accessToken: String, val userId: Long)

    sealed class Step {
        data class Accept(val grant: Accepted) : Step()
        data object Retry : Step()
        data class Reject(val message: String) : Step()
        data object Hold : Step()
        data object Ignore : Step()
    }

    fun read(url: String): Step {
        val raw = url.trim()
        if (raw.isEmpty()) return Step.Ignore
        val payload = when {
            raw.contains('#') -> raw.substringAfter('#')
            raw.contains('?') -> raw.substringAfter('?')
            else -> raw
        }
        if (payload.isBlank() || payload == raw.substringBefore('#').substringBefore('?')) {
            if (!payload.contains('=')) return Step.Ignore
        }
        val params = payload.split('&').mapNotNull { part ->
            val idx = part.indexOf('=')
            if (idx <= 0) null else {
                val key = part.substring(0, idx)
                val value = runCatching {
                    URLDecoder.decode(part.substring(idx + 1), Charsets.UTF_8.name())
                }.getOrDefault("")
                key to value
            }
        }.toMap()
        val token = params["access_token"]?.trim().orEmpty()
        if (token.isBlank() && (params.containsKey("error") || payload.contains("error="))) {
            val message = params["error_description"]?.takeIf { it.isNotBlank() }
                ?: params["error"]?.takeIf { it.isNotBlank() }
                ?: "Ошибка входа VK"
            return Step.Reject(message)
        }
        if (token.isBlank() && payload.contains("silent_token")) return Step.Hold
        if (token.isBlank()) return Step.Ignore
        val expires = params["expires_in"]?.toLongOrNull() ?: 0L
        if (expires != 0L) return Step.Retry
        return Step.Accept(Accepted(token, params["user_id"]?.toLongOrNull() ?: 0L))
    }
}
