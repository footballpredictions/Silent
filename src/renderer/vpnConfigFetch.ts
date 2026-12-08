import api, { formatApiError } from './api'
import { pushLog } from './debugLog'
import type { VpnConfigPayload } from './vkConfig'
import { getPreferredServer } from './bypassStore'

function hasWgKeys(config: VpnConfigPayload | null | undefined): boolean {
  return !!config?.wg_private_key?.trim() && !!config?.server_public_key?.trim()
}

function isAccessError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status
  return status === 402 || status === 403
}

/** Один запрос к Улью. Молчит дольше секунды — сразу временный VPN, без второго круга. */
export async function fetchVpnConfigWithKeys(fingerprint: string): Promise<VpnConfigPayload | null> {
  const preferred = getPreferredServer()
  try {
    const reg = await api.post('/api/vpn/device/register', {
      device_name: 'PC',
      device_type: 'pc',
      device_fingerprint: fingerprint,
      preferred_server: preferred,
    }, { timeout: 1000 })
    const config = reg.data as VpnConfigPayload
    if (hasWgKeys(config)) {
      pushLog('Main', `device/register OK device=${String(config.device_id || '').slice(0, 8)} slot=${config.selected_server || ''} ip=${config.server_ip || ''} want=${preferred}`)
      return config
    }
    pushLog('Main', 'device/register без ключей, временный VPN', 'W')
  } catch (e) {
    if (isAccessError(e)) throw e
    pushLog('Main', `device/register fail: ${formatApiError(e, 'Network Error')}`, 'W')
  }
  return null
}
