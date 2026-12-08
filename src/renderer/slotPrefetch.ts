import api from './api'
import { getPreferredServer } from './bypassStore'
import { pushLog } from './debugLog'
import {
  VPN_SERVER_SLOTS,
  cacheSlotConfig,
  getCachedSlotConfig,
  hasWgKeys,
} from './slotConfigs'
import type { VpnConfigPayload } from './vkConfig'

function isAccessError(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status
  return status === 402 || status === 403
}

/**
 * Конфиги всех серверов через уже поднятый временный VPN.
 * Пока туннель жив, запрос идёт в 10.66.66.1. Напрямую адреса не спрашиваем.
 */
export async function prefetchServerSlotsViaTunnel(
  fingerprint: string,
  onProgress?: (done: number, total: number) => void,
): Promise<VpnConfigPayload | null> {
  const slots = [...VPN_SERVER_SLOTS]
  const preferred = getPreferredServer()
  let preferredCfg = getCachedSlotConfig(preferred)
  const got: string[] = []
  const missed: string[] = []
  let done = 0
  for (const slot of slots) {
    const cached = getCachedSlotConfig(slot)
    if (cached) {
      if (slot === preferred) preferredCfg = cached
      got.push(slot)
      done += 1
      onProgress?.(done, slots.length)
      continue
    }
    try {
      const res = await api.get('/api/vpn/config', {
        params: { fingerprint, preferred_server: slot },
        timeout: 12_000,
      })
      const cfg = res.data as VpnConfigPayload
      if (hasWgKeys(cfg)) {
        cacheSlotConfig(slot, cfg)
        if (slot === preferred) preferredCfg = { ...cfg, selected_server: slot }
        got.push(slot)
      } else {
        missed.push(slot)
      }
    } catch (e) {
      if (isAccessError(e)) throw e
      missed.push(slot)
    }
    done += 1
    onProgress?.(done, slots.length)
  }
  if (missed.length === 0) {
    pushLog('Config', `конфиги получены: ${got.join(', ')}`)
  } else {
    pushLog('Config', `конфиги получены: ${got.join(', ') || 'нет'}; не получены: ${missed.join(', ')}`, 'W')
  }
  return preferredCfg || getCachedSlotConfig(preferred)
}
