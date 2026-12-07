package com.silent.vpn.data

import com.silent.vpn.util.DebugLog

/** Перед VPN: слоты на сервере, свежие хеши, максимум потоков для libclient (как PC). */
suspend fun SilentRepository.prepareVpnConnectConfig(
    config: VpnConfig,
    fingerprint: String,
): VpnConfig {
    var merged = config

    // VK Teams: слоты звонков задаёт приложение (6 звонков — 6 гостей). Синхронизация
    // серверных хешей не нужна и не должна перезаписывать слоты.
    val appManaged = usesAppManagedHashes()
    var savedActiveHashes = 0
    if (appManaged) {
        merged = merged.copy(vk_hashes = mainVpnServerHashes())
    } else {
        var hashItems = getSavedHashItems()
        runCatching {
            val hres = getApi().getVpnHashes()
            if (hres.isSuccessful) {
                val items = hres.body()?.toHashItems().orEmpty()
                if (items.isNotEmpty()) {
                    saveHashItems(items)
                    hashItems = items
                }
            }
            val active = hashItems.activeServerHashes().size
            if (active < HashChannelHelper.MAX_HASHES) {
                runCatching { getApi().requestHashRefresh(ConnectRequest(fingerprint, getApiDeviceType())) }
                val again = getApi().getVpnHashes()
                if (again.isSuccessful) {
                    val refreshed = again.body()?.toHashItems().orEmpty()
                    if (refreshed.size > hashItems.size) {
                        saveHashItems(refreshed)
                        hashItems = refreshed
                    }
                }
            }
        }.onFailure {
            DebugLog.w("PrepareVpnConnect", "hash sync: ${it.message}")
        }

        val boot = getBootstrapHash()?.trim().orEmpty()
        val serverFromItems = hashItems.activeServerHashes().map { it.hash.trim() }.filter { it.isNotBlank() }
        merged = if (serverFromItems.isNotEmpty()) {
            merged.copy(vk_hashes = serverFromItems.take(HashChannelHelper.MAX_HASHES))
        } else {
            merged.copy(
                vk_hashes = merged.vk_hashes
                    .filter { it.isNotBlank() && it.trim() != boot }
                    .distinct()
                    .take(HashChannelHelper.MAX_HASHES),
            )
        }
        savedActiveHashes = hashItems.activeServerHashes().size
    }

    runCatching {
        val cfg = getApi().getConfig(fingerprint, getPreferredServer())
        if (cfg.isSuccessful) {
            val fresh = cfg.body()!!
            // В teams слоты звонков не зависят от сервера: fresh.vk_hashes игнорируем.
            val freshServer = if (appManaged) {
                mainVpnServerHashes()
            } else {
                fresh.vk_hashes
                    .filter { it.isNotBlank() && it.trim() != getBootstrapHash()?.trim().orEmpty() }
                    .distinct()
                    .take(HashChannelHelper.MAX_HASHES)
            }
            merged = merged.copy(
                device_id = fresh.device_id,
                wg_private_key = fresh.wg_private_key,
                wg_address = fresh.wg_address,
                wg_dns = fresh.wg_dns,
                server_ip = fresh.server_ip,
                server_port = fresh.server_port,
                server_public_key = fresh.server_public_key,
                wdtt_password = fresh.wdtt_password,
                vk_hashes = freshServer.ifEmpty { merged.vk_hashes },
                stream_count = fresh.stream_count,
            )
        }
    }.onFailure {
        DebugLog.w("PrepareVpnConnect", "config refresh: ${it.message}")
    }

    val activeCount = maxOf(
        merged.vk_hashes.size,
        savedActiveHashes,
        1,
    ).coerceAtMost(HashChannelHelper.MAX_HASHES)
    val userWorkers = resolveWorkersForLibclient(activeCount)
    val workers = if (isLegacyCaptchaStrategy()) {
        HashChannelHelper.LEGACY_CAPTCHA_WORKERS
    } else {
        val serverWorkers = merged.stream_count.takeIf { it >= HashChannelHelper.WORKERS_PER_GROUP }
        if (serverWorkers != null && serverWorkers > userWorkers) {
            HashChannelHelper.workersForLibclient(serverWorkers, activeCount)
        } else {
            userWorkers
        }
    }
    merged = merged.copy(stream_count = workers)
    DebugLog.i(
        "PrepareVpnConnect",
        "n=$workers hashes=${merged.vk_hashes.size} activeHashes=$activeCount" +
            if (isLegacyCaptchaStrategy()) " (legacy captcha)" else "",
    )
    return merged
}
