package com.silent.vpn.vk

object HashParser {
    private val joinRegex = Regex("""/join/([A-Za-z0-9_\-]+)""", RegexOption.IGNORE_CASE)
    private val joinCallRegex = Regex("""/joincall/([A-Za-z0-9_\-]+)""", RegexOption.IGNORE_CASE)

    fun extract(raw: String): String? {
        var s = raw.trim()
        if (s.isEmpty()) return null
        s = s.substringBefore('?').substringBefore('#').trim().trimEnd('/')
        joinCallRegex.find(s)?.groupValues?.getOrNull(1)?.let { return it.trimEnd('/') }
        joinRegex.find(s)?.groupValues?.getOrNull(1)?.let { return it.trimEnd('/') }
        Regex("""join/([A-Za-z0-9_\-]+)""", RegexOption.IGNORE_CASE).find(s)?.groupValues?.getOrNull(1)?.let {
            return it.trimEnd('/')
        }
        val last = s.substringAfterLast('/')
        if (last.length in 6..128 && last.all { it.isLetterOrDigit() || it == '-' || it == '_' } &&
            last.contains('.') == false && s.contains('/')
        ) {
            return last
        }
        val bare = s.removePrefix("https://").removePrefix("http://")
            .removePrefix("www.").trim()
        if (bare.length in 6..128 && bare.all { it.isLetterOrDigit() || it == '-' || it == '_' }) {
            return bare
        }
        return null
    }

    /** Хеш из ответа calls.start: ok_join_link (код или страница) либо join_link. */
    fun hashFromStartedCall(okJoinLink: String, joinLink: String): String? {
        val ok = okJoinLink.trim()
        if (ok.isNotBlank()) {
            extract(ok)?.let { return it }
            if (!ok.contains("://") && !ok.contains('/') && ok.length in 6..256) return ok
        }
        extract(joinLink)?.let { return it }
        val last = joinLink.trim().substringBefore('?').substringBefore('#').trimEnd('/').substringAfterLast('/')
        return last.takeIf { it.length in 6..128 && it.all { ch -> ch.isLetterOrDigit() || ch == '-' || ch == '_' } }
    }

    /** Чистый хеш для libclient — из ссылки vk.com/call/join/… или bare token (reference 1.1.8+). */
    fun normalizeList(raw: List<String>): List<String> =
        raw.mapNotNull { extract(it) }.distinct()
}
