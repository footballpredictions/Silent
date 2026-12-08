import api from './api'
import { applyWorkerCountForConnect } from './hashChannelHelper'
import { getDnsOverrideServers } from './dnsPreset'
import { mapHashesResponse, saveHashItems } from './hashItemsStore'
import { deviceOwnedMainHashes, getVkAccessToken, type VpnConfigPayload } from './vkConfig'
import { ACCOUNT_CALL_TARGET, TEAMS_MAIN_SLOTS } from './vkPlan'
import { pushLog } from './debugLog'

/** Пресет «Как на сервере» не подменяет wg_dns — конфиг остаётся серверным. */
function withDnsPreset(config: VpnConfigPayload): VpnConfigPayload {
  const servers = getDnsOverrideServers()
  if (!servers) return config
  return { ...config, dns_override: servers, wg_dns: servers }
}

/** Перед vpnConnect: шесть слотов клиента и полный набор воркеров. Серверные хеши не ждём. */
export async function prepareVpnConnectConfig(
  config: VpnConfigPayload,
  _fingerprint: string,
): Promise<VpnConfigPayload> {
  const owned = getVkAccessToken() ? deviceOwnedMainHashes() : []
  const hashes = owned.length >= ACCOUNT_CALL_TARGET ? owned.slice(0, ACCOUNT_CALL_TARGET) : [...TEAMS_MAIN_SLOTS]
  return withDnsPreset(applyWorkerCountForConnect({ ...config, vk_hashes: hashes }))
}

let hashesTunnelSyncInFlight: Promise<boolean> | null = null

/** После поднятия WG: хеши через 10.66.66.1 (tunnel API), обновляет timestamp в меню. */
export async function syncHashesWhenTunnelUp(): Promise<boolean> {
  if (getVkAccessToken()) return false
  if (hashesTunnelSyncInFlight) return hashesTunnelSyncInFlight
  hashesTunnelSyncInFlight = (async () => {
    try {
      const hashesRes = await api.get('/api/vpn/hashes')
      const downloaded = mapHashesResponse(hashesRes.data)
      if (downloaded.length > 0) {
        saveHashItems(downloaded)
        pushLog('Main', `hashes sync via tunnel: ${downloaded.length} items`)
        return true
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      pushLog('Main', `hashes tunnel sync: ${msg}`, 'W')
    }
    return false
  })().finally(() => {
    hashesTunnelSyncInFlight = null
  })
  return hashesTunnelSyncInFlight
}
