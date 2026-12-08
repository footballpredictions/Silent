package com.silent.vpn.policy

/**
 * Годится ли сохранённый конфиг сервера для подключения.
 *
 * Вход начинает новую сессию устройства. Конфиги, полученные до входа или для
 * временного канала, принадлежат другой сессии: по ним подключаться нельзя.
 */
object CachedConfigPolicy {
    /**
     * @param deviceId устройство, для которого выдан конфиг
     * @param sessionDeviceId устройство текущей сессии (null — сессии нет)
     * @param bootstrap конфиг получен для временного канала экрана входа
     * @param loggedIn пользователь вошёл
     */
    fun usableForSession(
        deviceId: String?,
        sessionDeviceId: String?,
        bootstrap: Boolean,
        loggedIn: Boolean,
    ): Boolean {
        if (deviceId.isNullOrBlank()) return false
        if (loggedIn && (bootstrap || deviceId.startsWith("boot:"))) return false
        if (sessionDeviceId.isNullOrBlank()) return false
        return deviceId == sessionDeviceId
    }
}
