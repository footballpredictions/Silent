package com.silent.vpn.policy

/**
 * Что делает стартовая анимация с туннелем, который остался к её завершению.
 *
 * Анимация показывается и тому, кто уже вошёл, и тому, кто на экране входа.
 * Экран входа поднимает временный VPN, как только появляется, — анимация в это
 * время ещё идёт. К её завершению временный туннель уже работает, и старое
 * условие принимало его за остаточный и останавливало: туннель поднимался и
 * через пару секунд гас. Поэтому для экрана входа туннель не трогаем: это его
 * собственный рабочий временный VPN.
 */
object LaunchTunnelPolicy {
    /**
     * Туннель принадлежит экрану входа: пользователь не вошёл, а туннель работает.
     * Анимация в этом случае ничего не сбрасывает и не останавливает.
     */
    fun ownsLoginTunnel(loggedIn: Boolean, serviceRunning: Boolean): Boolean = !loggedIn && serviceRunning

    /**
     * Останавливать ли туннель по завершении анимации — только для того, кто вошёл.
     *
     * @param loggedIn пользователь вошёл
     * @param paymentOwnsTunnel открытая оплата владеет туннелем — его не рвём
     * @param userOwnsMainVpn пользователь сам включил основной VPN — его не рвём
     * @param serviceRunning сервис VPN ещё работает
     * @param bootstrapMode туннель работает в режиме временного
     * @param mainTunnelUp работает основной туннель
     */
    fun shouldStopLeftover(
        loggedIn: Boolean,
        paymentOwnsTunnel: Boolean,
        userOwnsMainVpn: Boolean,
        serviceRunning: Boolean,
        bootstrapMode: Boolean,
        mainTunnelUp: Boolean,
    ): Boolean {
        if (!loggedIn || paymentOwnsTunnel || userOwnsMainVpn) return false
        return bootstrapMode || (serviceRunning && !mainTunnelUp)
    }
}
