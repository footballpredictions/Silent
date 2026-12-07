package com.silent.vpn.vk

import android.content.SharedPreferences
import com.silent.vpn.data.HashChannelHelper

/**
 * Звонки, созданные аккаунтом VK после входа через CALL IN.
 *
 * Звонков столько же, сколько слотов у основного VPN: каждый отдаёт наборы TURN
 * только своим воркерам. Один звонок на весь основной VPN давал 27 воркеров
 * вместо 63, поэтому список хранится целиком, а не первый звонок.
 */
object VkAccountCalls {
    /** Все звонки через запятую. */
    const val HASHES_KEY = "vk_account_call_hashes"

    /** Первый звонок: его читает сборка, которая знает только один звонок. */
    const val FIRST_KEY = "vk_account_call_hash"

    /** Сколько звонков нужно: по одному на каждый слот основного VPN. */
    const val TARGET = HashChannelHelper.MAX_HASHES

    fun load(prefs: SharedPreferences): List<String> {
        val joined = prefs.getString(HASHES_KEY, null) ?: prefs.getString(FIRST_KEY, null).orEmpty()
        return normalize(joined)
    }

    fun save(prefs: SharedPreferences, hashes: List<String>) {
        val clean = HashParser.normalizeList(hashes)
        prefs.edit().apply {
            if (clean.isEmpty()) {
                remove(HASHES_KEY)
                remove(FIRST_KEY)
            } else {
                putString(HASHES_KEY, clean.joinToString(","))
                putString(FIRST_KEY, clean.first())
            }
        }.apply()
    }

    fun clear(prefs: SharedPreferences) {
        prefs.edit().remove(HASHES_KEY).remove(FIRST_KEY).apply()
    }

    /** Сколько звонков не хватает до полного набора. */
    fun missing(current: Int): Int = (TARGET - current).coerceAtLeast(0)

    fun normalize(joined: String): List<String> =
        joined.split(',').mapNotNull { HashParser.extract(it) }.distinct()
}
