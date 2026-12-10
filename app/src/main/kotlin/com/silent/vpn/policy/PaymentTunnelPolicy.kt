package com.silent.vpn.policy

import java.net.Inet4Address
import java.net.InetAddress

/** Payment depends on connectivity, not cached subscription/profile state or plan tier. */
internal object PaymentTunnelPolicy {
    const val T_BANK_CHECKOUT_HOST = "tbank-online.com"

    fun tBankDirectAddresses(addresses: Iterable<InetAddress>): List<String> = addresses
        .filterIsInstance<Inet4Address>()
        .filterNot {
            it.isAnyLocalAddress || it.isLoopbackAddress || it.isSiteLocalAddress ||
                it.isLinkLocalAddress || it.isMulticastAddress
        }
        .mapNotNull { it.hostAddress }
        .distinct()

    fun withPaymentBankExclusions(transport: List<String>, bank: List<String>): List<String> =
        if (transport.isEmpty() || bank.isEmpty()) transport else (transport + bank).distinct()

    fun canReuseBrowserPath(
        mainVpn: Boolean,
        nativeMain: Boolean,
        splitBrowserRoute: Boolean,
    ): Boolean = mainVpn && nativeMain && !splitBrowserRoute

    // Payment includes the app from the first start. Background API calls must
    // not replace its browser tunnel with the legacy API-only overlay.
    fun needsApiOverlay(appExcluded: Boolean, payment: Boolean): Boolean = appExcluded && !payment

    /**
     * Browser routes: WG up + TURN outside tunnel.
     * Не ждём activeWorkers — stats приходят раз в ~10с и только тормозят оплату.
     */
    fun canPrepareBrowser(
        bootstrap: Boolean,
        running: Boolean,
        tunnelReady: Boolean,
        activeWorkers: Int,
        overlayActive: Boolean,
        hasTurnExclusions: Boolean,
    ): Boolean = bootstrap && running && tunnelReady &&
        !overlayActive && hasTurnExclusions

    fun isIpv4Host(value: String): Boolean {
        val parts = value.split('.')
        return parts.size == 4 && parts.all { part ->
            part.isNotEmpty() && part.all { it in '0'..'9' } &&
                part.toIntOrNull()?.let { it in 0..255 } == true
        }
    }
}
