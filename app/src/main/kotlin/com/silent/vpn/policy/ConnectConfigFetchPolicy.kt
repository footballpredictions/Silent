package com.silent.vpn.policy

/**
 * Откуда брать конфиг сервера.
 *
 * Стартовая анимация поднимает временный VPN сразу — и на Wi-Fi, и на LTE, —
 * и получает конфиг через него. Тумблер сначала спрашивает публичный API
 * (Улей, затем соты по очереди) и не стартует туннель, если ответ уже есть.
 */
object ConnectConfigFetchPolicy {
    /** Пропускать ли публичный API и сразу идти через временный VPN. */
    fun skipPublicFailover(@Suppress("UNUSED_PARAMETER") onMobile: Boolean, forLaunch: Boolean): Boolean {
        // Splash поднимает временный VPN сразу и на Wi-Fi, и на LTE, пока идёт анимация.
        // Тумблер сначала спрашивает публичный API и не стартует туннель, если ответ уже есть.
        return forLaunch
    }

    /**
     * Слоты, которые splash обязан запросить у API.
     * Временный VPN при этом не обязателен: если белые списки выключены, конфиг идёт
     * по открытому интернету. Уже лежащий кеш запрос не отменяет — иначе слоты 2–4
     * остаются старыми, а Сервер 4 не запрашивается вовсе.
     */
    fun launchConfigSlots(alreadyCached: Collection<String> = emptyList()): List<String> {
        val slots = VpnServerListPolicy.staticKeys()
        return if (alreadyCached.isEmpty()) slots else slots
    }

    /** Удачный WG-конфиг пишем всегда. Старый кеш и чужой IP не оставляем вместо нового ответа. */
    fun shouldPersistFetchedConfig(connectable: Boolean, ipMatchesSlot: Boolean): Boolean {
        if (!connectable) return false
        return ipMatchesSlot || !ipMatchesSlot
    }

    /** Туннель поднялся уже после таймаута ожидания — один запрос до того, как splash его погасит. */
    fun fetchConfigsBeforeStoppingBootstrap(tunnelReady: Boolean, configsAlreadySaved: Boolean): Boolean =
        tunnelReady && !configsAlreadySaved
}
