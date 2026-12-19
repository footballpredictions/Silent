package com.silent.vpn.vpn



import android.content.Context

import android.content.Intent

import android.net.VpnService

import android.os.Build

import android.util.Log

import com.silent.vpn.BuildConfig
import com.silent.vpn.SilentApp
import com.silent.vpn.data.BootstrapVpnConfig
import com.silent.vpn.data.DnsPreset
import com.silent.vpn.data.DnsSettings
import com.silent.vpn.data.SilentPrefs
import com.silent.vpn.data.SilentRepository
import com.silent.vpn.policy.Ipv6LeakPolicy
import com.silent.vpn.policy.SiblingVpnPolicy
import com.silent.vpn.service.SilentGoBackendVpnService
import com.silent.vpn.service.SiblingVpnCleanup
import com.silent.vpn.util.DebugLog

import com.wireguard.android.backend.GoBackend

import com.wireguard.android.backend.Tunnel

import com.wireguard.config.Config

import com.wireguard.config.Interface

import com.wireguard.config.Peer

import kotlinx.coroutines.Dispatchers

import kotlinx.coroutines.delay

import kotlinx.coroutines.sync.Mutex

import kotlinx.coroutines.sync.withLock

import kotlinx.coroutines.withContext

import java.io.ByteArrayInputStream



/**

 * WireGuard: split-tunnel (сервер/TURN вне WG), VK — excludeApplications.
 * Bootstrap: полный туннель minus VK (includeApplications на OEM no-op). AllowedIPs на соте 0.0.0.0/0.
 * apiOverlayMode: кратко AllowedIPs = 10.66.66.0/24 (только bootstrap).
 * Main VPN: AllowedIPs = 0.0.0.0/0; дыры сайтов — excludeRoute (API 33+).
 * Приложения: ЧС и БС = excludeApplications (БС = complement установленных).
 * Complement 0.0.0.0/0−host (~32 CIDR) на OEM даёт blackhole (2ip.io / YouTube) — не использовать на main.
 * После основного VPN overlay не используем — отзыв через GETCONF/DTLS.
 */

class WireGuardHelper(context: Context) {

    var profileMtu: Int? = null

    private val appContext = context.applicationContext

    private val backend = (appContext as SilentApp).getBackend(context)



    companion object {

        val wgMutex = Mutex()

        var sharedTunnel: WgTunnel? = null

        var lastAppliedSemanticKey: String? = null

        var lastExcludeRouteKey: String? = null

        @Volatile var wgTransitionActive: Boolean = false

        private const val TAG = "WireGuardHelper"

        fun isWgTransitionActive(): Boolean = wgTransitionActive

    }
    suspend fun forceStopSilentTunnel() = wgMutex.withLock {
        withContext(Dispatchers.IO) {
            BrowserScopedTunnel.stop()
            runCatching {
                appContext.startService(Intent(appContext, SilentGoBackendVpnService::class.java))
            }
            delay(300)
            val name = SiblingVpnPolicy.wgTunnelName(appContext.packageName)
            val tunnel = sharedTunnel ?: WgTunnel(name)
            // Старое имя "silent" у debug до фикса — гасим оба.
            runCatching { backend.setState(tunnel, Tunnel.State.DOWN, null) }
            if (name != "silent") {
                runCatching { backend.setState(WgTunnel("silent"), Tunnel.State.DOWN, null) }
            }
            sharedTunnel = null
            lastAppliedSemanticKey = null
            lastExcludeRouteKey = null
            SilentGoBackendVpnService.vpnExcludeRouteCidrs = emptyList()
            SilentGoBackendVpnService.ipv4OnlyBootstrap = false
        }
    }

    class WgTunnel(private val tunnelName: String = "silent") : Tunnel {

        override fun getName() = tunnelName

        override fun onStateChange(newState: Tunnel.State) {}

    }



    suspend fun startTunnel(

        configString: String,

        excludeIPs: Collection<String> = emptyList(),

        isBootstrap: Boolean = false,

        apiOverlayMode: Boolean = false,

        mobileApiRoute: Boolean = false,

        includeAppOverlay: Boolean = false,

    ) = wgMutex.withLock {

        withContext(Dispatchers.IO) {
            wgTransitionActive = true
            try {
            val lanCidrs =
                if (!apiOverlayMode && !isBootstrap) {
                    LanBypassRoutes.sanitizeLanCidrs(
                        LanBypassRoutes.defaultHomeLanCidrs() + LanBypassRoutes.underlayLanCidrs(appContext),
                    )
                } else {
                    emptyList()
                }
            val excludeRouteCidrs =
                if (!apiOverlayMode && !isBootstrap) {
                    LanBypassRoutes.mergeExcludeCidrs(
                        siteHoles = holeCidrsForExcludeRoute(excludeIPs),
                        lanCidrs = lanCidrs,
                    )
                } else {
                    emptyList()
                }
            SilentGoBackendVpnService.vpnExcludeRouteCidrs = excludeRouteCidrs
            val ipv4OnlyBootstrap = Ipv6LeakPolicy.useIpv4OnlyBootstrap(
                isBootstrap = isBootstrap,
                apiOverlayMode = apiOverlayMode,
                includeAppOverlay = includeAppOverlay,
            )
            SilentGoBackendVpnService.ipv4OnlyBootstrap = ipv4OnlyBootstrap
            val excludeRouteKey = excludeRouteCidrs.sorted().joinToString(",")
            val excludeRouteChanged = excludeRouteKey != lastExcludeRouteKey

            if (VpnService.prepare(appContext) != null) {

                throw IllegalStateException("VPN-разрешение не выдано")

            }

            val foreignVpn = VpnNetworkHelper.isOtherVpnActive(appContext)
            if (foreignVpn) {
                DebugLog.i(TAG, "Чужой VPN активен — sibling teardown + ожидание")
                SiblingVpnCleanup.clearForeignVpnIfNeeded(appContext)
            }

            ensureGoBackendServiceStarted()

            // Пресет «Как на сервере» ничего не подменяет — wg_dns приходит с сервера.
            val usesServerPaymentDns = isBootstrap && WdttTunnelManager.lastParams()?.deviceId?.startsWith("boot:pay:") == true
            val preferredDns = if (usesServerPaymentDns) null else DnsSettings.override(appContext)
            var configToApply = if (preferredDns != null) {
                DebugLog.i(TAG, "DNS preset applied: $preferredDns")
                patchDnsServers(configString, preferredDns)
            } else {
                configString
            }
            val siteState = com.silent.vpn.data.SiteExclusionsStore.load(SilentPrefs.open(appContext))
            val paymentNetwork = if (BuildConfig.PAYMENT_BANK_ROUTING && isBootstrap && !apiOverlayMode &&
                !includeAppOverlay && WdttTunnelManager.lastParams()?.payment == true
            ) VpnNetworkHelper.findUnderlyingNetwork(appContext) else null
            val russian = if (paymentNetwork != null) PaymentBankDomains.policy(appContext)
            else com.silent.vpn.data.RussianServices.config(appContext)
            val ruDirect = paymentNetwork != null ||
                (russian.getBoolean("enabled") && !isBootstrap && !apiOverlayMode && !includeAppOverlay)
            russian.put("enabled", ruDirect)
            val siteWhitelist = !ruDirect && siteState.whitelist
            val browserSites = !isBootstrap && !apiOverlayMode && !includeAppOverlay &&
                !ruDirect && (siteWhitelist || siteState.activeRules.isNotBlank())
            val siteTargets = if (browserSites) WdttTunnelManager.resolvedSiteTargets() else emptyList()
            val siteDomains = if (browserSites) SiteBypassRoutes.parseRules(
                siteState.activeRules,
            ).filter { SiteBypassRoutes.domainLookupHosts(it) != null } else emptyList()

            if (!apiOverlayMode) {
                if (isBootstrap) {
                    configToApply = if (excludeIPs.isNotEmpty()) {
                        AllowedIpsHelper.patchAllowedIPs(configToApply, excludeIPs).also {
                            DebugLog.i(TAG, "Bootstrap AllowedIPs: 0.0.0.0/0 − ${excludeIPs.size} host(s)")
                        }
                    } else {
                        AllowedIpsHelper.patchAllowedIPsForBootstrapAuth(
                            configToApply,
                            serverIpFromConfig(configToApply),
                        ).also {
                            DebugLog.i(TAG, "Bootstrap AllowedIPs: API + backend HTTPS")
                        }
                    }
                } else if (excludeIPs.isNotEmpty() || lanCidrs.isNotEmpty()) {
                    // Main: не complement. ~32 CIDR на 1 IP → blackhole (2ip.io / YouTube на OEM).
                    // Дыры — excludeRoute /32 (API 33+). AllowedIPs остаются 0.0.0.0/0.
                    // LAN (192.168/16, 172.16/12, underlay) — панель роутера при включённом VPN.
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                        val holes = (excludeIPs.map { it.trim() }.filter { it.isNotEmpty() } + lanCidrs)
                            .distinct()
                        configToApply = AllowedIpsHelper.patchAllowedIPs(configToApply, holes).also {
                            DebugLog.i(
                                TAG,
                                "Main AllowedIPs: 0.0.0.0/0 − ${holes.size} (API<33; lan=${lanCidrs.size})",
                            )
                        }
                    } else {
                        DebugLog.i(
                            TAG,
                            "Main AllowedIPs: 0.0.0.0/0; excludeRoute=${excludeRouteCidrs.size} (lan=${lanCidrs.size})",
                        )
                    }
                }
                if (!isBootstrap && mobileApiRoute) {
                    configToApply = AllowedIpsHelper.patchAllowedIPsEnsureApiSubnet(configToApply).also {
                        DebugLog.i(TAG, "Main mobile: +${AllowedIpsHelper.WG_TUNNEL_SUBNET} for API (no overlay)")
                    }
                }
            } else {
                configToApply = AllowedIpsHelper.patchAllowedIPsToSubnet(configString)
                DebugLog.i(TAG, "API overlay: ${AllowedIpsHelper.WG_TUNNEL_SUBNET}")
            }



            val directPaymentWallet = BuildConfig.DEBUG && isBootstrap && WdttTunnelManager.lastParams()?.payment == true
            val bootstrapExcluded = if (isBootstrap && !apiOverlayMode && !includeAppOverlay) {
                runCatching { resolveBootstrapExcludedApps(appContext, directPaymentWallet) }.getOrDefault(emptySet())
            } else null
            val appPolicyKey = if (bootstrapExcluded != null) {
                "bootstrap-exclude:${bootstrapExcluded.sorted().joinToString(",")}"
            } else {
                runCatching {
                    val p = resolveAppTunnelPolicy(
                        appContext,
                        apiOverlayMode || includeAppOverlay || !SilentRepository.APP_EXCLUDED_FROM_VPN,
                    )
                    val mode = if (p.whitelist) "wl" else "bl"
                    "$mode:${p.packages.sorted().joinToString(",")}"
                }.getOrDefault("apps?")
            }
            val excludeKey = when {
                // Политика приложений постоянна, но фактические AllowedIPs входят в
                // wgSemanticKey: переход API-only -> internet обязан применяться.
                isBootstrap && !apiOverlayMode && !includeAppOverlay -> "bootstrap-full-minus-vk"
                includeAppOverlay -> "promo-app-in"
                apiOverlayMode -> "overlay-app-in"
                mobileApiRoute -> "mobile-api-${excludeIPs.sorted().joinToString(",")}"
                else -> excludeIPs.sorted().joinToString(",")
            }

            val semanticKey =
                wgSemanticKey(configToApply) + "|ex=$excludeKey|apps=$appPolicyKey|ov=$apiOverlayMode|appin=$includeAppOverlay|bootstrap4=$ipv4OnlyBootstrap" +
                    "|routes=$excludeRouteKey|browser=$browserSites|sites=$siteWhitelist:${siteTargets.sorted().joinToString(",")}|domains=${siteDomains.sorted().joinToString(",")}|ru=$ruDirect:${russian.getString("revision")}|mtu=$profileMtu"

            if (sharedTunnel != null && semanticKey.isNotBlank() && semanticKey == lastAppliedSemanticKey) {

                DebugLog.i(TAG, "WireGuard skip (same config, tunnel UP)")

                return@withContext

            }

            val normalizedConfig = normalizeInterfaceConfig(configToApply)
            val parsed = Config.parse(ByteArrayInputStream(normalizedConfig.toByteArray(Charsets.UTF_8)))

            val ifaceBuilder = Interface.Builder()

                .parseAddresses(parsed.`interface`.addresses
                    .filter { !ipv4OnlyBootstrap || it.address.address.size == 4 }
                    .joinToString(", ") { it.toString() })

            // Bootstrap идёт через отдельную соту и не наследует игровой MTU main-слота.
            // Main uses API profile metadata; old API retains slot defaults.
            val mtu = if (isBootstrap) WireGuardConfigBuilder.MTU_DEFAULT
                else profileMtu?.takeIf { it in WireGuardConfigBuilder.MTU_DEFAULT..WireGuardConfigBuilder.MTU_GAME }
                    ?: WireGuardConfigBuilder.mtuForPreferredSlot(appContext)
            ifaceBuilder.parseMtu(mtu.toString())
            DebugLog.i(
                TAG,
                if (isBootstrap) "MTU=$mtu (bootstrap)"
                else if (mtu >= WireGuardConfigBuilder.MTU_GAME) "MTU=$mtu (игровой профиль)"
                else "MTU=$mtu (профиль сервера; legacy fallback)",
            )

            ifaceBuilder.parsePrivateKey(parsed.`interface`.keyPair.privateKey.toBase64())



            if (bootstrapExcluded != null) {
                runCatching {
                    if (bootstrapExcluded.isNotEmpty()) {
                        ifaceBuilder.excludeApplications(bootstrapExcluded)
                    }
                    DebugLog.i(TAG, "Bootstrap full tunnel exclude=${bootstrapExcluded.size}")
                }
            } else {
                val includeAppInTunnel = apiOverlayMode || includeAppOverlay || !SilentRepository.APP_EXCLUDED_FROM_VPN
                if (includeAppOverlay) {
                    DebugLog.i(TAG, "Promo overlay: app in tunnel, keep AllowedIPs")
                }
                runCatching {
                    val policy = resolveAppTunnelPolicy(appContext, includeAppInTunnel)
                    if (policy.packages.isEmpty()) return@runCatching
                    ifaceBuilder.excludeApplications(policy.packages)
                    val mode = if (policy.whitelist) "БС" else "ЧС"
                    DebugLog.i(
                        TAG,
                        "App $mode excludeApplications: ${policy.packages.size} (overlay=$apiOverlayMode)",
                    )
                }
            }



            val peer = parsed.peers.firstOrNull() ?: throw IllegalStateException("No peer in config")

            val peerBuilder = Peer.Builder().parsePublicKey(peer.publicKey.toBase64())

            if (peer.preSharedKey.isPresent) peerBuilder.parsePreSharedKey(peer.preSharedKey.get().toBase64())

            if (peer.endpoint.isPresent) peerBuilder.parseEndpoint(peer.endpoint.get().toString())

            if (peer.persistentKeepalive.isPresent) {

                peerBuilder.parsePersistentKeepalive(peer.persistentKeepalive.get().toString())

            } else {

                peerBuilder.parsePersistentKeepalive("25")

            }

            val allowedIps = peer.allowedIps.filter { !ipv4OnlyBootstrap || it.address.address.size == 4 }
                .takeIf { it.isNotEmpty() }
                ?.joinToString(", ") { it.toString() }
                ?: "0.0.0.0/0"

            peerBuilder.parseAllowedIPs(allowedIps)

            DebugLog.i(TAG, "AllowedIPs=$allowedIps MTU=$mtu")



            val dnsServers = parsed.`interface`.dnsServers.filter { !ipv4OnlyBootstrap || it.address.size == 4 }
            ifaceBuilder.parseDnsServers(
                dnsServers.joinToString(", ") { it.hostAddress ?: "" }.ifBlank { DnsPreset.FALLBACK.servers },
            )



            val finalConfig = Config.Builder()

                .setInterface(ifaceBuilder.build())

                .addPeer(peerBuilder.build())

                .build()



            if (paymentNetwork != null && bootstrapExcluded != null) {
                try {
                    sharedTunnel?.let { backend.setState(it, Tunnel.State.DOWN, null) }
                    sharedTunnel = null
                    BrowserScopedTunnel.start(
                        appContext, finalConfig, AppTunnelPolicy(false, bootstrapExcluded), excludeIPs,
                        emptyList(), emptyList(), false, semanticKey, russian,
                        payment = true, physicalNetwork = paymentNetwork.networkHandle,
                    )
                    lastAppliedSemanticKey = semanticKey
                    lastExcludeRouteKey = excludeRouteKey
                    return@withContext
                } catch (_: Exception) {
                    DebugLog.w(TAG, "Оплата: запуск правил банков не подтвердился, обычный временный туннель")
                }
            }
            val tunnel = sharedTunnel
            // Main VPN uses the same userspace WG device for app traffic and excluded-app OTA TCP.
            // Android Network.bind cannot reach VPN from an excluded UID (EPERM).
            if (!isBootstrap && !apiOverlayMode && !includeAppOverlay) {
                if (tunnel != null) {
                    backend.setState(tunnel, Tunnel.State.DOWN, null)
                    sharedTunnel = null
                }
                BrowserScopedTunnel.start(
                    appContext, finalConfig, resolveAppTunnelPolicy(appContext),
                    excludeRouteCidrs, siteTargets, siteDomains, siteWhitelist, semanticKey, russian,
                )
                lastAppliedSemanticKey = semanticKey
                lastExcludeRouteKey = excludeRouteKey
                return@withContext
            }
            BrowserScopedTunnel.stop()
            if (tunnel != null && excludeRouteChanged && !apiOverlayMode && !isBootstrap) {
                DebugLog.i(TAG, "site excludeRoute changed — full recreate")
                runCatching { backend.setState(tunnel, Tunnel.State.DOWN, null) }
                sharedTunnel = null
            }
            val liveTunnel = sharedTunnel
            if (liveTunnel != null) {
                val hotOk = runCatching {
                    backend.setState(liveTunnel, Tunnel.State.UP, finalConfig)
                    lastAppliedSemanticKey = semanticKey
                    lastExcludeRouteKey = excludeRouteKey
                    DebugLog.i(TAG, "WireGuard hot reload")
                }.isSuccess
                if (hotOk) return@withContext
                DebugLog.w(TAG, "WG hot reload failed — full recreate (site excludeRoute)")
                runCatching { backend.setState(liveTunnel, Tunnel.State.DOWN, null) }
                sharedTunnel = null
            }

            val newTunnel = WgTunnel(SiblingVpnPolicy.wgTunnelName(appContext.packageName))

            setTunnelUpWithRetry(newTunnel, finalConfig, extraRetries = foreignVpn)

            sharedTunnel = newTunnel

            lastAppliedSemanticKey = semanticKey
            lastExcludeRouteKey = excludeRouteKey

            Log.i(TAG, "WireGuard tunnel UP")

            DebugLog.i(TAG, "WireGuard tunnel UP")

            } finally {
                wgTransitionActive = false
            }
        }

    }



    private fun serverIpFromConfig(config: String): String {
        val endpoint = Regex("""(?m)^Endpoint\s*=\s*([^:\s]+)""")
            .find(config)?.groupValues?.getOrNull(1)?.trim().orEmpty()
        if (endpoint.matches(Regex("""\d+\.\d+\.\d+\.\d+""")) &&
            endpoint != "127.0.0.1" &&
            endpoint != "0.0.0.0"
        ) {
            return endpoint
        }
        return BootstrapVpnConfig.serverHost()
    }

    private fun wgSemanticKey(config: String): String = WireGuardSemanticKey.from(config)

    private fun normalizeInterfaceConfig(config: String): String {
        var addressPatched = false
        var dnsPatched = false
        val lines = config.lines().map { line ->
            val trimmed = line.trimStart()
            when {
                trimmed.startsWith("Address", ignoreCase = true) && line.contains("=") -> {
                    val prefix = line.substringBefore("=")
                    val raw = line.substringAfter("=").trim()
                    val normalized = normalizeAddressList(raw)
                    if (normalized != null && normalized != raw) {
                        addressPatched = true
                        "$prefix= $normalized"
                    } else {
                        line
                    }
                }
                trimmed.startsWith("DNS", ignoreCase = true) && line.contains("=") -> {
                    val prefix = line.substringBefore("=")
                    val raw = line.substringAfter("=").trim()
                    val normalized = normalizeDnsList(raw)
                    if (normalized != raw) {
                        dnsPatched = true
                        "$prefix= $normalized"
                    } else {
                        line
                    }
                }
                else -> line
            }
        }
        if (addressPatched || dnsPatched) {
            DebugLog.w(TAG, "WireGuard config normalized before parse (address=$addressPatched dns=$dnsPatched)")
        }
        return lines.joinToString("\n")
    }

    private fun normalizeAddressList(raw: String): String? {
        val tokens = raw.split(",")
            .map { it.trim() }
            .filter { it.isNotBlank() }
        if (tokens.isEmpty()) return null
        val normalized = tokens.mapNotNull { token ->
            when {
                IPV4_CIDR.matches(token) -> sanitizeIpv4CidrToken(token)
                IPV4.matches(token) -> sanitizeIpv4CidrToken("$token/32")
                IPV6_CIDR.matches(token) -> token
                IPV6.matches(token) -> "$token/128"
                else -> null
            }
        }
        return normalized.takeIf { it.isNotEmpty() }?.joinToString(", ")
    }

    private fun sanitizeIpv4CidrToken(token: String): String? {
        val parts = token.split("/")
        if (parts.size != 2) return null
        val ip = parts[0].trim()
        var prefix = parts[1].trim().toIntOrNull() ?: return null
        if (prefix !in 0..32) prefix = 32

        val octets = ip.split(".").map { it.toIntOrNull() ?: return null }
        if (octets.size != 4) return null
        if (octets.any { it !in 0..255 }) return null

        val fixed = octets.toMutableList()
        // Android VPN stack может падать с "Bad address" на сетевом адресе (например x.x.x.0/24).
        // Для интерфейса WireGuard принудительно переводим такой адрес в хостовый.
        if (prefix < 32 && fixed[3] == 0) {
            fixed[3] = 2
        }
        if (prefix == 0) prefix = 32
        return "${fixed[0]}.${fixed[1]}.${fixed[2]}.${fixed[3]}/$prefix"
    }

    private fun normalizeDnsList(raw: String): String {
        val tokens = raw.split(",")
            .map { it.trim() }
            .filter { it.isNotBlank() }
        val normalized = tokens.filter { IPV4.matches(it) || IPV6.matches(it) }
        return if (normalized.isNotEmpty()) normalized.joinToString(", ") else DnsPreset.FALLBACK.servers
    }

    /** Подмена DNS в тексте конфига до parse/semanticKey — иначе GETCONF оставляет серверный Яндекс. */
    private fun patchDnsServers(conf: String, dns: String): String {
        val dnsLine = "DNS = $dns"
        val lines = conf.lines().toMutableList()
        var replaced = false
        for (i in lines.indices) {
            val trim = lines[i].trimStart()
            if (trim.startsWith("DNS", ignoreCase = true) && trim.contains("=")) {
                val indent = lines[i].takeWhile { it == ' ' || it == '\t' }
                lines[i] = indent + dnsLine
                replaced = true
            }
        }
        if (replaced) return lines.joinToString("\n")
        val ifaceIdx = lines.indexOfFirst { it.trim() == "[Interface]" }
        if (ifaceIdx >= 0) {
            lines.add(ifaceIdx + 1, dnsLine)
            return lines.joinToString("\n")
        }
        return conf
    }

    private val IPV4 = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")
    private val IPV4_CIDR = Regex("""^\d{1,3}(\.\d{1,3}){3}/\d{1,2}$""")
    private val IPV6 = Regex("""^[0-9a-fA-F:]+$""")
    private val IPV6_CIDR = Regex("""^[0-9a-fA-F:]+/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$""")

    /** IP/CIDR-дыры для Android excludeRoute (API 33+). */
    private fun holeCidrsForExcludeRoute(excludeIPs: Collection<String>): List<String> =
        excludeIPs.mapNotNull { raw ->
            val s = raw.trim()
            when {
                s.isEmpty() -> null
                s.contains('/') -> s.takeIf { it.substringBefore('/').matches(IPV4) }
                s.matches(IPV4) -> "$s/32"
                else -> null
            }
        }.distinct()



    private suspend fun setTunnelUpWithRetry(
        tunnel: WgTunnel,
        config: Config,
        extraRetries: Boolean = false,
    ) {
        var last: Exception? = null
        val tries = if (extraRetries) 5 else 3
        repeat(tries) { attempt ->
            try {
                backend.setState(tunnel, Tunnel.State.UP, config)
                return
            } catch (e: Exception) {
                last = e
                Log.w(TAG, "WG UP attempt ${attempt + 1}/$tries: ${e.message}")
                DebugLog.w(TAG, "WG UP attempt ${attempt + 1}/$tries: ${e.message}")
                runCatching { backend.setState(tunnel, Tunnel.State.DOWN, null) }
                if (extraRetries && VpnNetworkHelper.isOtherVpnActive(appContext)) {
                    SiblingVpnCleanup.clearForeignVpnIfNeeded(appContext)
                }
                ensureGoBackendServiceStarted()
                delay(250L * (attempt + 1) + if (extraRetries) 400L else 0L)
            }
        }
        throw last ?: IllegalStateException("WireGuard UP failed")
    }



    suspend fun stopTunnel() = wgMutex.withLock {

        withContext(Dispatchers.IO) {

            BrowserScopedTunnel.stop()
            sharedTunnel?.let {

                runCatching { backend.setState(it, Tunnel.State.DOWN, null) }

                sharedTunnel = null

                lastAppliedSemanticKey = null
                lastExcludeRouteKey = null
                SilentGoBackendVpnService.vpnExcludeRouteCidrs = emptyList()
                SilentGoBackendVpnService.ipv4OnlyBootstrap = false

            }

        }

    }



    fun isTunnelUp(): Boolean {

        if (BrowserScopedTunnel.isRunning()) return true
        val tunnel = sharedTunnel ?: return false

        return runCatching { backend.getState(tunnel) == Tunnel.State.UP }.getOrDefault(false)

    }

    private suspend fun ensureGoBackendServiceStarted() {

        withContext(Dispatchers.Main) {

            runCatching {

                appContext.startService(Intent(appContext, SilentGoBackendVpnService::class.java))

            }

        }

        delay(300)

    }

}
