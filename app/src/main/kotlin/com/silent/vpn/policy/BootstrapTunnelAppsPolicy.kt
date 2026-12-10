package com.silent.vpn.policy

/**
 * Временный интернет на экране входа.
 * [VpnService.Builder.addAllowedApplication] (includeApplications) на OEM
 * (vivo/Xiaomi/Huawei) часто no-op: в туннеле остаётся только Silent VPN,
 * почтовый клиент сидит на заблокированном LTE.
 * Поэтому bootstrap — полный туннель через excludeApplications: наружу только VK.
 */
object BootstrapTunnelAppsPolicy {
    const val YOOMONEY_WALLET = "ru.yoo.money"

    fun excludeFromTunnel(
        vkPackages: Set<String>,
        installedPackages: Set<String>,
        selfPackage: String,
        directPaymentWallet: Boolean = false,
    ): Set<String> {
        val candidates = if (directPaymentWallet) vkPackages + YOOMONEY_WALLET else vkPackages
        return candidates.filter { it != selfPackage && it in installedPackages }.toSet()
    }
}
