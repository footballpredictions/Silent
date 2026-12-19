const PREFERRED_SERVER_KEY = 'preferred_server'

export function normalizePreferredServer(raw?: string | null): string {
  const v = String(raw || '').trim().toLowerCase()
  if (!v || v === 'queen' || v === 'main') return 'server1'
  if (/^server\d+$/.test(v)) return v
  return 'server1'
}

export function getPreferredServer(): string {
  try {
    return normalizePreferredServer(localStorage.getItem(PREFERRED_SERVER_KEY))
  } catch { /* ignore */ }
  return 'server1'
}

export function slotFromSelectedServer(selected?: string | null): string | null {
  const raw = String(selected || '').trim().toLowerCase()
  if (!raw || raw === 'queen' || raw === 'main') return 'server1'
  if (/^server\d+$/.test(raw)) return raw
  return null
}

const SERVER_IPS_KEY = 'silent_vpn_server_ips'
const BAKED_SERVER_IPS: Record<string, string> = {
  server1: '89.125.188.100',
  server2: '87.58.213.193',
  server3: '78.17.74.27',
  // Сота 3 / «Сервер 4 для ИИ»: без запечённого IP кеш конфига слота считается чужим.
  server4: '192.177.26.38',
  server5: '89.37.192.241',
}

export function rememberVpnServerIps(servers: { key?: string; public_ip?: string }[]) {
  try {
    const cur = JSON.parse(localStorage.getItem(SERVER_IPS_KEY) || '{}') as Record<string, string>
    for (const s of servers || []) {
      const key = normalizePreferredServer(String(s.key || ''))
      const ip = String(s.public_ip || '').trim()
      if (key && ip) cur[key] = ip
    }
    localStorage.setItem(SERVER_IPS_KEY, JSON.stringify(cur))
  } catch { /* ignore */ }
}

export function expectedIpForPreferred(slot = getPreferredServer()): string | null {
  try {
    const cur = JSON.parse(localStorage.getItem(SERVER_IPS_KEY) || '{}') as Record<string, string>
    return cur[slot] || BAKED_SERVER_IPS[slot] || null
  } catch {
    return BAKED_SERVER_IPS[slot] || null
  }
}

function ipv4OrRaw(raw: string): string {
  const dashed = String(raw || '').trim().replace(/-/g, '.')
  const m = dashed.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/)
  return m?.[1] || dashed
}

export function cachedConfigMatchesPreferred(cfg: { selected_server?: string; server_ip?: string } | null | undefined): boolean {
  if (!cfg) return false
  const slot = slotFromSelectedServer(cfg.selected_server)
  if (!slot) return false
  if (slot !== getPreferredServer()) return false
  const got = ipv4OrRaw(String(cfg.server_ip || ''))
  if (!got) return false
  const baked = ipv4OrRaw(BAKED_SERVER_IPS[slot] || '')
  const stored = ipv4OrRaw(expectedIpForPreferred(slot) || '')
  if (baked && got === baked) return true
  if (stored && got === stored) return true
  return false
}

export function setPreferredServer(server: string) {
  const normalized = normalizePreferredServer(server)
  try {
    localStorage.setItem(PREFERRED_SERVER_KEY, normalized)
    localStorage.removeItem('silent_vpn_config_cache')
  } catch { /* ignore */ }
}
