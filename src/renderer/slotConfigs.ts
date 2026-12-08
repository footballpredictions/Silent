import { getPreferredServer } from './bypassStore'
import { cacheVpnConfig, type VpnConfigPayload } from './vkConfig'

/** Серверы 1–5. Конфиг каждого хранится отдельно, чтобы смена сервера не поднимала временный VPN. */
export const VPN_SERVER_SLOTS = ['server1', 'server2', 'server3', 'server4', 'server5'] as const

const SLOT_CACHE_KEY = 'silent_vpn_slot_configs'

export function hasWgKeys(config: VpnConfigPayload | null | undefined): boolean {
  return !!config?.wg_private_key?.trim() && !!config?.server_public_key?.trim()
}

function readAll(): Record<string, VpnConfigPayload> {
  try {
    const raw = localStorage.getItem(SLOT_CACHE_KEY)
    return raw ? (JSON.parse(raw) as Record<string, VpnConfigPayload>) : {}
  } catch {
    return {}
  }
}

export function getCachedSlotConfig(slot: string): VpnConfigPayload | null {
  const cfg = readAll()[slot]
  return hasWgKeys(cfg) ? cfg : null
}

export function cacheSlotConfig(slot: string, cfg: VpnConfigPayload): void {
  if (!hasWgKeys(cfg)) return
  const all = readAll()
  all[slot] = { ...cfg, selected_server: slot }
  localStorage.setItem(SLOT_CACHE_KEY, JSON.stringify(all))
  if (slot === getPreferredServer()) {
    cacheVpnConfig({ ...cfg, selected_server: slot })
  }
}

/** Конфиг выбранного сервера. Чужой слот из общего кэша сюда не попадает. */
export function preferredSlotConfig(): VpnConfigPayload | null {
  return getCachedSlotConfig(getPreferredServer())
}

export function clearSlotConfigs(): void {
  localStorage.removeItem(SLOT_CACHE_KEY)
}
