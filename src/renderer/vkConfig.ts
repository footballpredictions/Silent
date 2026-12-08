import { extractCallHash } from './hashConfig'
import { ACCOUNT_CALL_TARGET, TEAMS_BOOTSTRAP_SLOT } from './vkPlan'
import { getPreferredServer, slotFromSelectedServer } from './bypassStore'

const BOOT_HASH_KEY = 'silent_vk_bootstrap_hash'
const VK_ACCESS_KEY = 'silent_vk_access_token'
const VK_USER_ID_KEY = 'silent_vk_user_id'
const VPN_CACHE_KEY = 'silent_vpn_config_cache'

export interface VpnConfigPayload {
  wg_private_key?: string
  wg_address?: string
  server_public_key?: string
  server_ip: string
  server_port: number
  assigned_ip?: string
  wg_dns?: string
  dns?: string
  /** Принудительный DNS для WG (меню DNS: пресет или свой ввод). */
  dns_override?: string
  mtu?: number
  keepalive?: number
  endpoint?: string
  wdtt_password?: string
  device_id?: string
  selected_server?: string
  stream_count?: number
  vk_hashes: string[]
  client_sync?: ClientSyncBundle
}

export interface ClientSyncBundle {
  profile?: unknown
  theme?: unknown
  referral?: {
    referral_code?: string
    referral_link?: string
    invited_count?: number
    rewarded_count?: number
    pending_count?: number
    bonus_days?: number
  }
  hashes?: string[]
  sync?: { hashes?: number; theme?: number; profile?: number }
}

const REFERRAL_CACHE_KEY = 'silent_referral_cache'

export function saveBootstrapHash(hash: string) {
  const parsed = extractCallHash(hash) || hash.trim()
  if (parsed) localStorage.setItem(BOOT_HASH_KEY, parsed)
}

export function getBootstrapHash(): string | null {
  if (getVkAccessToken()) {
    const saved = localStorage.getItem(BOOT_HASH_KEY)
    const parsed = saved ? (extractCallHash(saved) || saved.trim()) : ''
    if (parsed) return parsed
  }
  return TEAMS_BOOTSTRAP_SLOT
}

export function saveDeviceCallSet(hashes: string[]) {
  const unique = hashes.map(hash => extractCallHash(hash) || hash.trim()).filter(Boolean)
  const distinct = [...new Set(unique)]
  if (distinct.length < ACCOUNT_CALL_TARGET) throw new Error('Не удалось заменить старые хеши VK')
  localStorage.removeItem('silent_saved_hash_items')
  localStorage.removeItem('silent_saved_hash_items_ts')
  saveBootstrapHash(distinct[0])
  const items = distinct.slice(0, ACCOUNT_CALL_TARGET).map((hash, index) => ({
    hash,
    label: `Сервер #${index + 1}`,
    source: 'device',
    slot_index: index,
    is_active: true,
    status: 'active',
  }))
  localStorage.setItem('silent_saved_hash_items', JSON.stringify(items))
  localStorage.setItem('silent_saved_hash_items_ts', String(Date.now()))
}

export function deviceOwnedMainHashes(): string[] {
  if (!getVkAccessToken()) return []
  try {
    const raw = localStorage.getItem('silent_saved_hash_items')
    const items = raw ? JSON.parse(raw) as Array<{ hash?: string; source?: string; is_active?: boolean; status?: string }> : []
    return items
      .filter(item => item.source === 'device' && item.is_active && item.status === 'active' && item.hash?.trim())
      .map(item => String(item.hash).trim())
      .slice(0, ACCOUNT_CALL_TARGET)
  } catch {
    return []
  }
}

export function clearBootstrapHash() {
  localStorage.removeItem(BOOT_HASH_KEY)
}

/** Выключение CALL IN: токен и звонки аккаунта убираются, временный VPN снова на Teams. */
export function clearVkAccount() {
  localStorage.removeItem(VK_ACCESS_KEY)
  localStorage.removeItem(VK_USER_ID_KEY)
  localStorage.removeItem(BOOT_HASH_KEY)
  try {
    const raw = localStorage.getItem('silent_saved_hash_items')
    const items = raw ? JSON.parse(raw) as Array<{ source?: string }> : []
    const rest = items.filter(item => item?.source !== 'device')
    if (rest.length) localStorage.setItem('silent_saved_hash_items', JSON.stringify(rest))
    else {
      localStorage.removeItem('silent_saved_hash_items')
      localStorage.removeItem('silent_saved_hash_items_ts')
    }
  } catch { /* ignore */ }
}

export function getVkAccessToken(): string | null {
  return localStorage.getItem(VK_ACCESS_KEY)
}

export function saveVkAccessToken(token: string) {
  localStorage.setItem(VK_ACCESS_KEY, token)
}

export function getVkUserId(): number | null {
  const raw = localStorage.getItem(VK_USER_ID_KEY)
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

export function saveVkUserId(id: number) {
  localStorage.setItem(VK_USER_ID_KEY, String(id))
}

export function cacheVpnConfig(cfg: VpnConfigPayload) {
  if (!cfg.wg_private_key?.trim() || !cfg.server_public_key?.trim()) return
  const preferred = getPreferredServer()
  const slot = slotFromSelectedServer(cfg.selected_server)
  // Не переклеивать ключи другого слота на текущий preferred — иначе 3→2
  // поднимает peer соты 2 при выбранном сервере 2.
  if (slot && slot !== preferred) return
  localStorage.setItem(VPN_CACHE_KEY, JSON.stringify({
    ...cfg,
    selected_server: slot || preferred,
  }))
  applyClientSyncBundle(cfg.client_sync)
}

export function applyClientSyncBundle(bundle?: ClientSyncBundle | null): void {
  if (!bundle) return
  try {
    if (bundle.profile) localStorage.setItem('silent_cached_profile_json', JSON.stringify(bundle.profile))
    if (bundle.theme) localStorage.setItem('silent_cached_theme_json', JSON.stringify(bundle.theme))
    if (bundle.referral) localStorage.setItem(REFERRAL_CACHE_KEY, JSON.stringify(bundle.referral))
    // Хеши создаёт клиент (Teams или CALL IN). Серверный набор в туннель не пишем.
    const sync = bundle.sync
    if (sync) {
      if (sync.hashes) localStorage.setItem('silent_sync_hashes_rev', String(sync.hashes))
      if (sync.theme) localStorage.setItem('silent_sync_theme_rev', String(sync.theme))
      if (sync.profile) localStorage.setItem('silent_sync_profile_rev', String(sync.profile))
    }
  } catch {
    /* quota / private mode */
  }
}

export function getCachedReferral(): ClientSyncBundle['referral'] | null {
  try {
    const raw = localStorage.getItem(REFERRAL_CACHE_KEY)
    return raw ? (JSON.parse(raw) as ClientSyncBundle['referral']) : null
  } catch {
    return null
  }
}

export function getCachedVpnConfig(): VpnConfigPayload | null {
  try {
    const raw = localStorage.getItem(VPN_CACHE_KEY)
    return raw ? (JSON.parse(raw) as VpnConfigPayload) : null
  } catch {
    return null
  }
}

export function clearCachedVpnConfig() {
  localStorage.removeItem(VPN_CACHE_KEY)
}

export async function fetchConfigFromVk(_vkUserId: number, _vkToken: string | null): Promise<VpnConfigPayload | null> {
  // Fallback disabled in this build: config is obtained from backend APIs.
  return null
}
