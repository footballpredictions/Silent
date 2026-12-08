const KEY = 'vk_cred_strategy'

export const VK_CRED_VKCALLS = 'vkcalls'
export const VK_CRED_AUTO = 'auto'
export const VK_CRED_MANUAL = 'manual'

export interface VkCredLaunchParams {
  captchaMode: string
  vkAuthMode: string
}

/**
 * Эфемерный каскад на сессию подключения (не пишется в меню):
 * 0 = базовый режим, 1 = авто-капча, 2 = ручная.
 * Нужен когда VK Calls ловит Flood control — Go намеренно не падает в legacy
 * внутри процесса (шторм капчи), хост перезапускает libclient с n=9.
 */
let sessionEscalateLevel = 0

export function getVkCredStrategy(): string {
  try {
    const stored = localStorage.getItem(KEY)
    if (stored === VK_CRED_AUTO || stored === VK_CRED_MANUAL) return stored
  } catch { /* ignore */ }
  return VK_CRED_VKCALLS
}

export function setVkCredStrategy(strategy: string) {
  const normalized =
    strategy === VK_CRED_AUTO || strategy === VK_CRED_MANUAL ? strategy : VK_CRED_VKCALLS
  localStorage.setItem(KEY, normalized)
}

/** Базовый + session escalate (для connect/bootstrap). */
export function getEffectiveVkCredStrategy(): string {
  const base = getVkCredStrategy()
  if (sessionEscalateLevel >= 2) return VK_CRED_MANUAL
  if (sessionEscalateLevel >= 1) {
    return base === VK_CRED_MANUAL ? VK_CRED_MANUAL : VK_CRED_AUTO
  }
  return base
}

export function resetVkCredSessionEscalate() {
  sessionEscalateLevel = 0
}

export function getVkCredSessionEscalateLevel(): number {
  return sessionEscalateLevel
}

/** Капча поднимается только если её уже выбрали. Teams в капчу сам не падает. */
export function escalateVkCredSession(): boolean {
  const current = getEffectiveVkCredStrategy()
  if (current === VK_CRED_MANUAL || current === VK_CRED_VKCALLS) return false
  if (current === VK_CRED_AUTO) {
    sessionEscalateLevel = Math.max(sessionEscalateLevel, 2)
    return true
  }
  return false
}

export function vkCredStrategyLabel(strategy: string = getEffectiveVkCredStrategy()): string {
  switch (strategy) {
    case VK_CRED_AUTO: return 'Авто капча'
    case VK_CRED_MANUAL: return 'Ручная'
    default: return 'VK Teams'
  }
}

export function isVkAccountReady(): boolean {
  try {
    if (!localStorage.getItem('silent_vk_access_token')) return false
    const raw = localStorage.getItem('silent_saved_hash_items')
    const items = raw ? JSON.parse(raw) as Array<{ hash?: string; source?: string }> : []
    const owned = items.filter(item => item?.source === 'device' && String(item.hash || '').trim().length >= 6)
    return owned.length >= 6
  } catch {
    return false
  }
}

export function resolveVkCredLaunchParams(): VkCredLaunchParams {
  if (isVkAccountReady()) return { vkAuthMode: 'vk-account', captchaMode: 'auto' }
  switch (getEffectiveVkCredStrategy()) {
    case VK_CRED_AUTO:
      return { vkAuthMode: 'legacy', captchaMode: 'auto' }
    case VK_CRED_MANUAL:
      return { vkAuthMode: 'legacy', captchaMode: 'manual' }
    default:
      return { vkAuthMode: 'teams', captchaMode: 'auto' }
  }
}

/** Авто/ручная — запасной путь с капчей (не основной VK Calls). */
export function isLegacyCaptchaStrategy(strategy: string = getEffectiveVkCredStrategy()): boolean {
  return strategy === VK_CRED_AUTO || strategy === VK_CRED_MANUAL
}

export function attachVkCredLaunchParams<T extends Record<string, unknown>>(config: T): T & VkCredLaunchParams & { vk_access_token?: string } {
  const p = resolveVkCredLaunchParams()
  const token = (() => {
    try { return localStorage.getItem('silent_vk_access_token') || '' } catch { return '' }
  })()
  return {
    ...config,
    captchaMode: p.captchaMode,
    vkAuthMode: p.vkAuthMode,
    ...(token ? { vk_access_token: token } : {}),
  }
}
