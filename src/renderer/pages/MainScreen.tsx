import { useState, useEffect, useCallback, useRef } from 'react'
import rollypayLogo from '../assets/rollypay-logo.jpg'
import { promotionalPriceLabel } from '../promoPricing'
import { Menu, X, ChevronRight, Pencil } from 'lucide-react'
import api, {
  clearTokens,
  getDeviceFingerprint,
  getSessionDeviceId,
  saveSessionDeviceId,
  clearSessionFingerprint,
  clearSessionDeviceId,
  getServerUrl,
  getPublicApiBaseUrl,
} from '../api'
import {
  cacheVpnConfig, getCachedVpnConfig, clearCachedVpnConfig,
  getVkUserId, saveVkUserId, getCachedReferral,
  type VpnConfigPayload,
} from '../vkConfig'
import {
  disconnectBootstrapVpn,
  waitUntilTunnelDown,
  ensureConnectBootstrapVpn,
  isConnectBootstrapActive,
  isBootstrapVpnActive,
  isPaymentBootstrapActive,
  resetBootstrapRendererState,
  ensurePaymentBootstrapVpn,
  stopPaymentBootstrapVpn,
} from '../bootstrapVpn'
import { fetchVpnConfigWithKeys } from '../vpnConfigFetch'
import { prefetchServerSlotsViaTunnel } from '../slotPrefetch'
import { clearSlotConfigs, preferredSlotConfig } from '../slotConfigs'
import { waitVpnReady } from '../vpnReady'
import { afterCancelledConnect } from '../connectRetry'
import { warmupBrowsingPath } from '../warmupBrowsingPath'
import SupportLinks from '../components/SupportLinks'
import VpnToggle, { SNAKE_MIN_VISIBLE_MS } from '../components/VpnToggle'
import DebugLogPanel, { DebugLogButton } from '../components/DebugLogPanel'
import ThemeModeToggle from '../components/ThemeModeToggle'
import WindowControls from '../components/WindowControls'
import { AppErrorBoundary } from '../components/AppErrorBoundary'
import { needsNeonGlow, neonTextShadow, resolveThemePalette, resolveThemeAssetUrl } from '../clientTheme'
import { useAppearanceMode } from '../appearanceStore'
import { menuDrawerStyle } from '../uiTokens'
import AppExclusionsPanel from '../components/AppExclusionsPanel'
import MenuHashesPanel from '../components/MenuHashesPanel'
import MenuDnsPanel from '../components/MenuDnsPanel'
import { dnsMenuLabel } from '../dnsPreset'
import MenuBypassPanel from '../components/MenuBypassPanel'
import { prepareVpnConnectConfig } from '../prepareVpnConnect'
import {
  attachVkCredLaunchParams,
  escalateVkCredSession,
  getEffectiveVkCredStrategy,
  resetVkCredSessionEscalate,
  vkCredStrategyLabel,
} from '../vkCredStore'
import {
  buildOlcrtcConnectPayload,
  bypassFamilyLabel,
  cachedConfigMatchesPreferred,
  getOlcrtcProvider,
  getPreferredServer,
  isOlcrtcBypass,
  olcrtcProviderLabel,
  reportOlcrtcRoomFailure,
  resolveOlcrtcConfig,
  startOlcrtcHeartbeatLoop,
  stopOlcrtcHeartbeatLoop,
  stopOlcrtcLiveSyncLoop,
} from '../bypassStore'
import { captureBuiltinLog, isDebugBuild } from '../debugBuild'
import { telegramProxyDeepLink } from '../telegramProxyLink'
import { notifyDisconnect } from '../vpnBackendSync'
import { pushLog, logI, clearLogs } from '../debugLog'
import { clearVpnLogs } from '../vpnLogStore'
import { SessionTrace } from '../sessionTrace'
import { setMainVpnSessionActive } from '../tunnelApi'
import {
  getCachedProfile,
  saveCachedProfile,
  clearCachedProfile,
} from '../profileStore'
import { checkForUpdate, getAppVersion, type UpdateInfo } from '../updateCheck'
import { getApiBaseUrl } from '../tunnelApi'
import { notifyConnect } from '../vpnBackendSync'
import { flushPendingHashFailures, resetHashFailureReporter } from '../hashFailureReporter'
import {
  flushPendingReachabilityReports,
  reportReachabilityFailure,
  resetReachabilityReporter,
} from '../reachabilityReporter'
import {
  startConfigSync,
  stopConfigSync,
  resetConfigSyncOnLogout,
  seedConfigSyncRevision,
} from '../configSync'

const isDevBuild = isDebugBuild
const isBypassEnabled = true

interface DeviceInfo {
  id: string
  device_name: string
  device_type: string
  device_fingerprint?: string | null
  is_connected: boolean
  last_connected?: string | null
}

/** id в профиле и device_id из register могут отличаться форматом — сверяем также по fingerprint. */
function isCurrentSessionDevice(d: DeviceInfo, sessionId: string | null): boolean {
  if (!sessionId) return false
  const sid = String(sessionId)
  const did = String(d.id)
  if (did === sid) return true
  if (sid.length >= 8 && did.length >= 8 && (did.startsWith(sid) || sid.startsWith(did))) return true
  try {
    const fp = getDeviceFingerprint()
    if (fp && d.device_fingerprint && fp === d.device_fingerprint) return true
  } catch { /* ignore */ }
  return false
}

function deviceOnlineLabel(
  d: DeviceInfo,
  sessionId: string | null,
  localOnline: boolean,
  connecting: boolean,
): string {
  const isSelf = isCurrentSessionDevice(d, sessionId)
  if (d.is_connected) return 'В сети'
  if (isSelf && connecting) return 'Подключение…'
  if (isSelf && localOnline) return 'В сети'
  if (d.last_connected) {
    try {
      const dt = new Date(d.last_connected)
      if (!Number.isNaN(dt.getTime())) {
        return `Был в сети ${dt.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
      }
    } catch { /* ignore */ }
  }
  return 'Не в сети'
}

interface Profile {
  email: string; display_id: string
  is_admin?: boolean
  vk_linked?: boolean; vk_user_id?: number | null
  subscription: { is_active: boolean; plan_type: string | null; expires_at: string | null; days_left: number }
  devices: DeviceInfo[]
  devices_count: number
  max_devices: number
  payment_previews?: Record<string, { message: string; calculated_at?: string; amount?: number; promo_code?: string | null }>
}

type MenuPage = null | 'devices' | 'subscription' | 'exceptions' | 'bypass' | 'hashes' | 'dns' | 'bonuses' | 'support' | 'about'

const PLAN_LABELS: Record<string, string> = {
  trial: 'Пробный период',
  test: 'Тестовый режим',
  three_days: '3 дня',
  monthly: 'Месяц · 3 устройства',
  two_months: '2 месяца · 3 устройства',
  quarterly: '3 месяца · 3 устройства',
  monthly_5: 'Месяц · 5 устройств',
  two_months_5: '2 месяца · 5 устройств',
  quarterly_5: '3 месяца · 5 устройств',
  half_year: 'Полгода',
  yearly: 'Год',
  unlimited: 'Бессрочно',
}

type ShopPlan = { id: string; label: string; price: string; devices: number }

const SHOP_PLANS: ShopPlan[] = [
  { id: 'monthly', label: 'Месяц', price: '199 ₽', devices: 3 },
  { id: 'two_months', label: '2 месяца', price: '359 ₽', devices: 3 },
  { id: 'quarterly', label: '3 месяца', price: '478 ₽', devices: 3 },
  { id: 'monthly_5', label: 'Месяц', price: '330 ₽', devices: 5 },
  { id: 'two_months_5', label: '2 месяца', price: '594 ₽', devices: 5 },
  { id: 'quarterly_5', label: '3 месяца', price: '792 ₽', devices: 5 },
]

function planLabel(planType: string | null | undefined): string {
  if (!planType) return '—'
  return PLAN_LABELS[planType] || planType
}

function deviceLimitLabel(profile: Profile | null | undefined): string {
  if (!profile) return '3'
  if (profile.is_admin || profile.max_devices <= 0) return '∞'
  return String(profile.max_devices)
}

function sessionsBadge(profile: Profile | null | undefined): string {
  const count = profile?.devices_count || 0
  return `${count}/${deviceLimitLabel(profile)}`
}

function isUnlimitedLikePlan(profile: Profile | null | undefined): boolean {
  const plan = profile?.subscription?.plan_type
  return !!profile?.is_admin || plan === 'unlimited' || plan === 'test'
}

function deviceTypeLabel(type: string): string {
  const t = (type || '').toLowerCase()
  if (t === 'android') return 'Android'
  if (t === 'pc' || t === 'windows') return 'ПК'
  if (t === 'ios') return 'iOS'
  return type ? type.charAt(0).toUpperCase() + type.slice(1) : '—'
}

function defaultDeviceName(type: string): string {
  const t = (type || '').toLowerCase()
  if (t === 'android') return 'Android'
  if (t === 'pc' || t === 'windows') return 'PC'
  if (t === 'ios') return 'iOS'
  return deviceTypeLabel(type)
}

function sessionCustomLabel(d: DeviceInfo): string | null {
  const defaults = new Set(['Android', 'ПК', 'PC', 'iOS', 'Windows'])
  if (defaults.has(d.device_name) || d.device_name.startsWith('Bootstrap-')) return null
  return d.device_name
}

export default function MainScreen({
  theme: initialTheme,
  initialUpdateInfo = null,
  onLogout,
}: {
  theme: any
  initialUpdateInfo?: UpdateInfo | null
  onLogout: () => void
}) {
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [appearanceMode, toggleAppearance] = useAppearanceMode()
  const [profile, setProfile] = useState<Profile | null>(() => getCachedProfile<Profile>())
  const [clientTheme, setClientTheme] = useState<any>(initialTheme)
  const sessionDeviceId = getSessionDeviceId()
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPage, setMenuPage] = useState<MenuPage>(null)
  const [bypassNavLabel, setBypassNavLabel] = useState(() => bypassFamilyLabel())
  const [promoCode, setPromoCode] = useState('')
  const [promoMsg, setPromoMsg] = useState('')
  const [referralInfo, setReferralInfo] = useState<{
    referral_code: string
    referral_link: string
    invited_count: number
    rewarded_count: number
    pending_count: number
    bonus_days: number
  } | null>(null)
  const [referralCopyMsg, setReferralCopyMsg] = useState('')
  const [showDebugLog, setShowDebugLog] = useState(false)
  const [renameTarget, setRenameTarget] = useState<DeviceInfo | null>(null)
  const [renameText, setRenameText] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [deleteSavingId, setDeleteSavingId] = useState<string | null>(null)
  const [activeWorkers, setActiveWorkers] = useState(0)
  /** 0..1, пока временный VPN забирает конфиги всех серверов. null — полоски нет. */
  const [slotPullProgress, setSlotPullProgress] = useState<number | null>(null)
  const [paymentStatus, setPaymentStatus] = useState<'idle' | 'waiting' | 'completed' | 'failed' | 'timeout'>('idle')
  const [paymentProvider, setPaymentProvider] = useState<'yumoney' | 'rollypay'>('yumoney')
  const [shopDeviceTier, setShopDeviceTier] = useState<3 | 5>(3)
  const [showSubscriptionShop, setShowSubscriptionShop] = useState(false)
  const [paymentBusyPlan, setPaymentBusyPlan] = useState<string | null>(null)
  const paymentPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const paymentPollDeadlineRef = useRef(0)
  const paymentPollVersionRef = useRef(0)
  const connectLockRef = useRef(false)
  const connectGenRef = useRef(0)
  /** Инвалидирует отложенный vpnDisconnect после нового включения. */
  const disconnectTokenRef = useRef(0)
  /** Пользователь хочет VPN. После выкл игнорим stale vpn-ready / vpnIsReady. */
  const userWantsVpnRef = useRef(false)
  /** Пока идёт vpnConnect/waitVpnReady — не сбрасывать UI на краткий restart wdtt. */
  const connectInFlightRef = useRef(false)
  const [vpnReady, setVpnReady] = useState(false)
  const snakeHoldRef = useRef<number | null>(null)
  /** Когда туннель поднялся — нужен агенту доступности, чтобы отличить срыв на старте от смерти живого туннеля. */
  const tunnelUpAtRef = useRef(0)
  const onlineMarkedRef = useRef(false)
  const subscriptionExpiredHandledRef = useRef(false)
  const pendingConnectAfterSubscriptionRefreshRef = useRef(false)
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(initialUpdateInfo)
  const [updateDownloading, setUpdateDownloading] = useState(false)
  const [updateProgress, setUpdateProgress] = useState(0)
  const [hashSyncKey, setHashSyncKey] = useState(0)
  const profileFetchVersionRef = useRef(0)
  const promoCheckVersionRef = useRef(0)
  const [pricingNow, setPricingNow] = useState(Date.now)
  useEffect(() => () => { promoCheckVersionRef.current++ }, [])
  const [sessionsError, setSessionsError] = useState('')

  const applyServerProfile = useCallback((p: Profile) => {
    // Сессия пропала на сервере — не разлогиниваем: перерегистрируем устройство.
    const sid = getSessionDeviceId()
    if (sid && Array.isArray(p.devices)) {
      const stillHere = p.devices.some(d => isCurrentSessionDevice(d, sid))
      if (!stillHere) {
        pushLog('Main', 'current session missing — re-register, keep login', 'W')
        void (async () => {
          try {
            const fp = getDeviceFingerprint()
            const config = await fetchVpnConfigWithKeys(fp)
            if (config?.device_id) {
              saveSessionDeviceId(String(config.device_id))
              cacheVpnConfig(config)
              pushLog('Main', `session recovered device=${String(config.device_id).slice(0, 8)}…`)
            }
          } catch (e) {
            pushLog('Main', `session recover fail: ${(e as Error)?.message || e}`, 'W')
          }
        })()
      }
    }

    setProfile(p)
    setPricingNow(Date.now())
    saveCachedProfile(p)
    if (isBootstrapVpnActive()) return
    const vpnActive = connected || connecting || disconnecting
    const hasAccess = p.is_admin || p.subscription?.is_active
    if (hasAccess) {
      subscriptionExpiredHandledRef.current = false
      return
    }
    if (vpnActive && !hasAccess) {
      if (subscriptionExpiredHandledRef.current) return
      subscriptionExpiredHandledRef.current = true
      pushLog('Main', 'subscription expired on server — disconnect VPN', 'W')
      void (async () => {
        setDisconnecting(true)
        let fp: string | null = null
        try {
          try { fp = getDeviceFingerprint() } catch { /* ignore */ }
          setMainVpnSessionActive(false)
          if (fp) await notifyDisconnect(fp)
          if ((window as any).electronAPI?.vpnDisconnect) {
            await (window as any).electronAPI.vpnDisconnect()
          }
        } catch (e) {
          pushLog('Main', `forced disconnect: ${(e as Error)?.message || e}`, 'W')
        } finally {
          onlineMarkedRef.current = false
          setConnected(false)
          setConnecting(false)
          setDisconnecting(false)
          connectLockRef.current = false
        }
        // Не используем alert: он блокирует UI и может зациклиться при частом profile sync.
        pushLog('Main', 'Пробный период закончился. Откройте меню → Подписка', 'W')
        setMenuOpen(true)
        setMenuPage('subscription')
      })()
    }
  }, [connected, connecting, disconnecting])

  const hydrateFromVpnConfig = useCallback((cfg: VpnConfigPayload | null | undefined) => {
    const b = cfg?.client_sync
    if (!b) return
    if (b.theme) setClientTheme(b.theme)
    if (b.profile) applyServerProfile(b.profile as Profile)
    if (b.referral?.referral_link) {
      setReferralInfo({
        referral_code: b.referral.referral_code || '',
        referral_link: b.referral.referral_link,
        invited_count: b.referral.invited_count || 0,
        rewarded_count: b.referral.rewarded_count || 0,
        pending_count: b.referral.pending_count || 0,
        bonus_days: b.referral.bonus_days || 30,
      })
    }
  }, [applyServerProfile])

  const fetchProfile = useCallback(async () => {
    const version = ++profileFetchVersionRef.current
    try {
      const res = await api.get('/api/users/me')
      if (version !== profileFetchVersionRef.current) return undefined
      applyServerProfile(res.data as Profile)
      setSessionsError('')
      if (res.data.vk_user_id) saveVkUserId(res.data.vk_user_id)
      return res.data as Profile
    } catch {
      if (version === profileFetchVersionRef.current) setSessionsError('Не удалось обновить сессии. Показаны последние данные.')
      return undefined
    }
  }, [applyServerProfile])

  const stopPaymentPoll = useCallback(() => {
    paymentPollVersionRef.current++
    if (paymentPollRef.current) {
      clearInterval(paymentPollRef.current)
      paymentPollRef.current = null
    }
  }, [])

  const startPaymentPoll = useCallback((label: string) => {
    stopPaymentPoll()
    const version = paymentPollVersionRef.current
    let polling = false
    setPaymentStatus('waiting')
    paymentPollDeadlineRef.current = Date.now() + 10 * 60 * 1000 // 10 минут ожидания
    paymentPollRef.current = setInterval(async () => {
      if (polling || version !== paymentPollVersionRef.current) return
      if (Date.now() > paymentPollDeadlineRef.current) {
        stopPaymentPoll()
        setPaymentStatus('timeout')
        void stopPaymentBootstrapVpn().catch(() => null)
        return
      }
      polling = true
      try {
        const res = await api.get(`/api/payments/status/${label}`)
        if (version !== paymentPollVersionRef.current) return
        const status = res.data?.status
        if (status === 'completed' && res.data?.subscription_applied !== false) {
          // Use the same live payment route; fetchProfile can silently return cache.
          const fresh = (await api.get('/api/users/me')).data as Profile
          if (version !== paymentPollVersionRef.current) return
          if (!fresh?.is_admin && (!fresh?.subscription?.is_active ||
            ['trial', 'test'].includes(fresh.subscription.plan_type || '') ||
            (res.data?.plan_type && fresh.subscription.plan_type !== res.data.plan_type))) return
          applyServerProfile(fresh)
          if (fresh.vk_user_id) saveVkUserId(fresh.vk_user_id)
          stopPaymentPoll()
          setPaymentStatus('completed')
          if (!document.hidden) {
            if (isPaymentBootstrapActive()) {
              await stopPaymentBootstrapVpn().catch(() => null)
            }
          }
        } else if (status === 'failed' || status === 'expired') {
          stopPaymentPoll()
          setPaymentStatus('failed')
          await stopPaymentBootstrapVpn().catch(() => null)
        }
      } catch {
        // Сеть моргнула — не обрываем ожидание, попробуем на следующем тике.
      } finally {
        polling = false
      }
    }, 4000)
  }, [applyServerProfile, stopPaymentPoll])

  useEffect(() => () => stopPaymentPoll(), [stopPaymentPoll])

  useEffect(() => {
    if (paymentStatus !== 'completed') return
    setShowSubscriptionShop(false)
  }, [paymentStatus])

  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return
      if (paymentStatus === 'completed') {
        stopPaymentPoll()
        setPaymentStatus('completed')
        void stopPaymentBootstrapVpn().catch(() => null)
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [paymentStatus, profile, stopPaymentPoll])

  useEffect(() => {
    if (menuOpen) setBypassNavLabel(bypassFamilyLabel())
  }, [menuOpen, menuPage])

  useEffect(() => {
    if (isPaymentBootstrapActive() || isConnectBootstrapActive()) return
    // На главном экране login-bootstrap не должен жить.
    resetBootstrapRendererState()
    const api_ = (window as any).electronAPI
    let cancelled = false
    void (async () => {
      try {
        await new Promise(resolve => setTimeout(resolve, 400))
        if (cancelled || userWantsVpnRef.current) return
        if (isPaymentBootstrapActive() || isConnectBootstrapActive()) return
        const st = await api_?.vpnIsReady?.()
        if (cancelled || userWantsVpnRef.current) return
        if (st?.ready && !st?.bootstrap) return
        if (st?.bootstrap && !st?.ready) {
          await disconnectBootstrapVpn()
          pushLog('Main', 'stale bootstrap VPN stopped on main screen')
        }
      } catch {
        /* ignore */
      }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    // Профиль и конфиги уже сняты на входе через временный VPN.
    // Повторный запрос здесь бьёт в снятый 10.66.66.1 или в закрытый публичный API.
    const subMsg = localStorage.getItem('silent_subscription_msg')
    if (subMsg) {
      localStorage.removeItem('silent_subscription_msg')
      setMenuOpen(true)
      setMenuPage('subscription')
    }
  }, [])

  useEffect(() => {
    const api_ = (window as any).electronAPI
    if (!api_?.onPaymentDeepLink) return
    const onPay = () => {
      setMenuOpen(true)
      setMenuPage('subscription')
      void fetchProfile()
    }
    api_.onPaymentDeepLink(onPay)
    return () => {
      api_.removePaymentDeepLinkListeners?.()
    }
  }, [fetchProfile])

  useEffect(() => {
    if (!['devices', 'subscription', 'bonuses'].includes(menuPage || '')) return
    if (!connected && !isBootstrapVpnActive()) return
    fetchProfile()
    const id = window.setInterval(() => {
      setPricingNow(Date.now())
      void fetchProfile()
    }, menuPage === 'devices' ? 10_000 : 30_000)
    return () => clearInterval(id)
  }, [menuPage, fetchProfile, connected])

  const loadReferral = useCallback(async () => {
    const cached = getCachedReferral()
    if (cached?.referral_link) {
      setReferralInfo({
        referral_code: cached.referral_code || '',
        referral_link: cached.referral_link,
        invited_count: cached.invited_count || 0,
        rewarded_count: cached.rewarded_count || 0,
        pending_count: cached.pending_count || 0,
        bonus_days: cached.bonus_days || 30,
      })
      setReferralCopyMsg('')
    }
    try {
      const r = await api.get('/api/users/me/referral')
      if (r.data?.referral_link) {
        setReferralInfo(r.data)
        setReferralCopyMsg('')
        try { localStorage.setItem('silent_referral_cache', JSON.stringify(r.data)) } catch { /* ignore */ }
        return
      }
      if (!cached?.referral_link) {
        setReferralInfo(null)
        setReferralCopyMsg('Не удалось загрузить ссылку')
      }
    } catch (e: any) {
      if (cached?.referral_link) return
      setReferralInfo(null)
      const detail = e?.response?.data?.detail
      setReferralCopyMsg(typeof detail === 'string' ? detail : 'Не удалось загрузить ссылку')
    }
  }, [])

  useEffect(() => {
    if (menuPage !== 'bonuses') return
    void loadReferral()
  }, [menuPage, loadReferral])

  useEffect(() => {
    setMainVpnSessionActive(vpnReady)
    startConfigSync({
      onTheme: t => setClientTheme(t),
      onProfile: p => applyServerProfile(p as Profile),
      onHashesUpdated: () => setHashSyncKey(k => k + 1),
      isVpnConnected: () => vpnReady,
      isPollAllowed: () => vpnReady && !disconnecting,
    })
    return () => stopConfigSync()
  }, [vpnReady, disconnecting, applyServerProfile])

  useEffect(() => {
    if (!vpnReady) return
    api.get('/api/vpn/theme').then(r => setClientTheme(r.data)).catch(() => {})
  }, [vpnReady])

  useEffect(() => {
    if (menuPage !== 'subscription') return
    let stop = false
    api.get('/api/payments/provider', { timeout: 8000 }).then(r => {
      if (!stop) setPaymentProvider(r.data?.provider === 'rollypay' ? 'rollypay' : 'yumoney')
    }).catch(() => {
      if (!stop) setPaymentProvider('yumoney')
    })
    return () => { stop = true }
  }, [menuPage])

  const applyTunnelApiFromCache = useCallback(() => {
    setMainVpnSessionActive(true)
  }, [])

  const markOnlineOnServer = useCallback(async () => {
    if (onlineMarkedRef.current) return
    onlineMarkedRef.current = true
    applyTunnelApiFromCache()
    try {
      const ok = await notifyConnect(true)
      if (!ok) {
        onlineMarkedRef.current = false
        return
      }
      await seedConfigSyncRevision()
      void flushPendingHashFailures()
      // Канал до API только что подтвердился — самое время выгрузить накопленные отказы.
      void flushPendingReachabilityReports()
    } catch {
      onlineMarkedRef.current = false
    }
  }, [applyTunnelApiFromCache])

  useEffect(() => {
    const api_ = (window as any).electronAPI
    api_?.vpnIsReady?.().then((r: { ready?: boolean; workers?: number }) => {
      if (r?.ready && userWantsVpnRef.current) {
        if (!tunnelUpAtRef.current) tunnelUpAtRef.current = Date.now()
        setConnected(true)
        setConnecting(false)
        setVpnReady(true)
        if (r.workers) setActiveWorkers(r.workers)
        void markOnlineOnServer()
        pushLog('Main', `VPN уже активен (${r.workers ?? '?'} воркеров)`)
      }
    }).catch(() => {})
  }, [markOnlineOnServer, applyTunnelApiFromCache])

  useEffect(() => {
    const api_ = (window as any).electronAPI
    if (!api_?.onVpnStopped) return
    let mounted = true
    const onStopped = (code?: number) => {
      if (connectInFlightRef.current && userWantsVpnRef.current) {
        // Во время старта возможен краткий restart транспорта; не сбрасываем UI раньше времени.
        return
      }
      void (async () => {
        try {
          const ready = await api_?.vpnIsReady?.()
          if (!mounted) return
          if (ready?.ready && userWantsVpnRef.current) {
            pushLog('Main', 'vpn-stopped ignored — туннель ещё поднят')
            return
          }
        } catch { /* fall through */ }
        if (!mounted) return
        if (userWantsVpnRef.current && connectInFlightRef.current) return
        // Туннель упал сам: выключение с тумблера сбрасывает флаг раньше, до vpnDisconnect.
        if (userWantsVpnRef.current) {
          void api_.vpnConnectionDiagnostics?.().catch(() => null)
          const upAt = tunnelUpAtRef.current
          void reportReachabilityFailure(
            upAt
              ? {
                  stage: 'tunnel_dead',
                  tunnelUptimeSec: Math.max(0, Math.round((Date.now() - upAt) / 1000)),
                  detail: `vpn-stopped code=${code ?? '?'}`,
                }
              : { stage: 'handshake', detail: `vpn-stopped без готового туннеля code=${code ?? '?'}` },
          )
        }
        tunnelUpAtRef.current = 0
        userWantsVpnRef.current = false
        onlineMarkedRef.current = false
        setMainVpnSessionActive(false)
        resetHashFailureReporter()
        setConnected(false)
        setConnecting(false)
        setVpnReady(false)
        setActiveWorkers(0)
        stopOlcrtcHeartbeatLoop({ leave: true })
        stopOlcrtcLiveSyncLoop()
        pushLog('Main', `VPN stopped${code != null ? ` (code=${code})` : ''} — можно сменить обход`)
        void checkForUpdate().then(info => {
          if (info?.available) setUpdateInfo(info)
        })
      })()
    }
    const onOlcrtcRoomDead = (payload?: { code?: number; reason?: string }) => {
      const detail = `peer dead code=${payload?.code ?? '?'} ${payload?.reason || ''}`.trim()
      pushLog('olcrtc', detail)
      void reportOlcrtcRoomFailure(detail)
    }
    const onError = (msg: string) => {
      pushLog('VPN', msg, 'E')
      if (snakeHoldRef.current != null) {
        window.clearTimeout(snakeHoldRef.current)
        snakeHoldRef.current = null
      }
      if (userWantsVpnRef.current) {
        void api_.vpnConnectionDiagnostics?.().catch(() => null)
        void reportReachabilityFailure({ stage: 'handshake', detail: String(msg || '').slice(0, 400) })
      }
      tunnelUpAtRef.current = 0
      setConnecting(false)
      setConnected(false)
      setVpnReady(false)
      userWantsVpnRef.current = false
    }
    const onReady = (payload: boolean | { ok?: boolean; bootstrap?: boolean }) => {
      const ok = typeof payload === 'object' ? !!payload?.ok : !!payload
      const bootstrap = typeof payload === 'object' ? !!payload?.bootstrap : false
      if (!ok || bootstrap) return
      if (!userWantsVpnRef.current) return
      if (ok) {
        tunnelUpAtRef.current = Date.now()
        setConnected(true)
        setVpnReady(true)
        if (snakeHoldRef.current == null) setConnecting(false)
        void markOnlineOnServer()
        if (isOlcrtcBypass()) {
          startOlcrtcHeartbeatLoop()
        }
      }
    }
    const onLog = (line: string) => {
      if (!mounted || !line?.trim()) return
      const m = line.match(/Активных:\s*(\d+)/)
      if (m) setActiveWorkers(parseInt(m[1], 10))
      const reg = line.match(/зарегистрирован \(всего:\s*(\d+)\)/)
      if (reg) setActiveWorkers(parseInt(reg[1], 10))
    }
    api_.onVpnStopped(onStopped)
    api_.onOlcrtcRoomDead?.(onOlcrtcRoomDead)
    api_.onVpnError?.(onError)
    api_.onVpnReady?.(onReady)
    api_.onVpnLog?.(onLog)
    return () => { mounted = false }
  }, [markOnlineOnServer, applyTunnelApiFromCache, connecting, connected])

  useEffect(() => {
    if (initialUpdateInfo?.available) setUpdateInfo(initialUpdateInfo)
  }, [initialUpdateInfo])

  /** Админ/агент сменил room — лог уже в syncOlcrtcLiveChannel; здесь просим переподключить. */
  useEffect(() => {
    const onChanged = (ev: Event) => {
      const d = (ev as CustomEvent).detail as { nextRoom?: string } | undefined
      pushLog(
        'olcrtc',
        `канал обновлён в настройках${d?.nextRoom ? `: ${String(d.nextRoom).slice(0, 40)}` : ''} — выключите и включите VPN`,
      )
    }
    window.addEventListener('silent-olcrtc-room-changed', onChanged)
    return () => window.removeEventListener('silent-olcrtc-room-changed', onChanged)
  }, [])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      // Раньше пропускали при connected — OTA не приходило, пока VPN включён.
      // При VPN check/download идут через tunnel 10.66.66.1 (main.js).
      if (connecting) return
      const info = await checkForUpdate()
      if (!cancelled && info?.available) setUpdateInfo(info)
    }
    void run()
    const id = window.setInterval(() => void run(), 5 * 60_000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [connected, connecting])

  // Сразу после выхода в full VPN — одна проверка через tunnel (как Android).
  useEffect(() => {
    if (!connected) return
    let cancelled = false
    void checkForUpdate().then(info => {
      if (!cancelled && info?.available) setUpdateInfo(info)
    })
    return () => { cancelled = true }
  }, [connected])

  useEffect(() => {
    const api_ = (window as any).electronAPI
    if (!api_?.onUpdateProgress) return
    api_.onUpdateProgress((pct: number) => setUpdateProgress(pct))
    return () => api_.removeUpdateListeners?.()
  }, [])

  const handleUpdateClick = async () => {
    if (!updateInfo?.download_url || updateDownloading) return
    const api_ = (window as any).electronAPI
    if (!api_?.downloadUpdate) return
    setUpdateDownloading(true)
    setUpdateProgress(0)
    // Relative / GitHub URL → main сам выберет tunnel (/api/updates/download/pc) или прямой GitHub.
    const dlPath = updateInfo.download_url || updateInfo.github_download_url || ''
    try {
      const apiAny = api_ as any
      const res = apiAny.downloadUpdateMeta
        ? await apiAny.downloadUpdateMeta({
            url: dlPath,
            filename: updateInfo.filename || 'update.exe',
            tunnelUrl: updateInfo.tunnel_download_url || '/api/updates/download/pc',
            expectedSize: updateInfo.size || 0,
          })
        : await api_.downloadUpdate(dlPath, updateInfo.filename || 'update.exe')
      if (res?.ok && res.path && api_.installUpdate) {
        setUpdateProgress(100)
        const inst = await api_.installUpdate(res.path)
        if (!inst?.ok) {
          alert(inst?.error || 'Не удалось запустить установщик')
          setUpdateDownloading(false)
        }
        // при успехе приложение закроется — установщик NSIS откроется сам
      } else {
        alert(res?.error || 'Ошибка загрузки обновления')
        setUpdateDownloading(false)
      }
    } catch {
      alert('Ошибка загрузки обновления')
      setUpdateDownloading(false)
    }
  }

  useEffect(() => {
    if (!connecting || connected) return
    const api_ = (window as any).electronAPI
    const tick = async () => {
      try {
        const r = await api_?.vpnIsReady?.()
        if (r?.ready && userWantsVpnRef.current) {
          if (!tunnelUpAtRef.current) tunnelUpAtRef.current = Date.now()
          setConnected(true)
          setConnecting(false)
          setVpnReady(true)
          void markOnlineOnServer()
        }
      } catch { /* ignore */ }
    }
    void tick()
    const id = window.setInterval(() => void tick(), 500)
    return () => clearInterval(id)
  }, [connecting, connected, markOnlineOnServer])

  const DEVICE_FINGERPRINT = () => getDeviceFingerprint()

  const clearSnakeHold = () => {
    if (snakeHoldRef.current != null) {
      window.clearTimeout(snakeHoldRef.current)
      snakeHoldRef.current = null
    }
  }

  const resetVpnUi = () => {
    userWantsVpnRef.current = false
    connectInFlightRef.current = false
    tunnelUpAtRef.current = 0
    clearSnakeHold()
    setConnected(false)
    setConnecting(false)
    setVpnReady(false)
    setSlotPullProgress(null)
    setMainVpnSessionActive(false)
  }

  const startSnakeHold = (connectGen: number) => {
    clearSnakeHold()
    snakeHoldRef.current = window.setTimeout(() => {
      snakeHoldRef.current = null
      if (connectGen === connectGenRef.current) setConnecting(false)
    }, SNAKE_MIN_VISIBLE_MS)
  }

  const handleToggle = async () => {
    if (disconnecting || logoutBusyRef.current) return
    if (connectLockRef.current && !connecting && !connected) return

    if (connected || connecting) {
      connectGenRef.current += 1
      const discToken = ++disconnectTokenRef.current
      connectInFlightRef.current = false
      userWantsVpnRef.current = false
      tunnelUpAtRef.current = 0
      clearSnakeHold()
      pendingConnectAfterSubscriptionRefreshRef.current = false
      setConnected(false)
      setVpnReady(false)
      setDisconnecting(false)
      setConnecting(false)
      pushLog('Main', 'disconnect')
      SessionTrace.enter('Main.connect', 'disconnect')
      const fp = DEVICE_FINGERPRINT()
      setMainVpnSessionActive(false)
      onlineMarkedRef.current = false
      // Сначала сервер через живой туннель. После снятия WG этот POST уходит
      // на публичные адреса, а они с этой сети недоступны.
      connectLockRef.current = false
      void (async () => {
        if (discToken === disconnectTokenRef.current && !isConnectBootstrapActive()) {
          try {
            await notifyDisconnect(fp, 2_000)
          } catch (err: any) {
            if (err.response?.status === 402 || err.response?.status === 403) alert(err.response.data.detail)
          }
        }
        if (discToken !== disconnectTokenRef.current) {
          pushLog('Main', 'disconnect skipped — уже новый connect')
          return
        }
        try {
          if (isConnectBootstrapActive()) {
            await disconnectBootstrapVpn()
          } else if ((window as any).electronAPI?.vpnDisconnect) {
            await (window as any).electronAPI.vpnDisconnect()
          }
        } catch { /* ignore */ }
      })()
      return
    }

    connectLockRef.current = true
    disconnectTokenRef.current += 1
    const connectGen = ++connectGenRef.current
    userWantsVpnRef.current = true
    // olcrtc: только dual-cache (без сети на каждый connect).
    if (isOlcrtcBypass()) {
      const pre = await resolveOlcrtcConfig({ preferCache: true })
      if (connectGen !== connectGenRef.current) return
      if (!pre) {
        connectLockRef.current = false
        alert(
          'Нет кеша olcrtc2-config. Войдите снова или включите VK и дождитесь синхронизации.',
        )
        return
      }
      const room = pre.providers?.[getOlcrtcProvider()]?.room || '?'
      pushLog(
        'Main',
        `olcrtc-config cache slot=${pre.assigned_slot || '?'} provider=${olcrtcProviderLabel()} room=${String(room).slice(0, 48)}`,
      )
    }
    // Как 1.0.160: тумблер сразу ON, не ждать prepare/waitVpnReady (иначе 5–8с «Подключение…»).
    connectInFlightRef.current = true
    setConnecting(true)
    setConnected(true)
    setMainVpnSessionActive(!isOlcrtcBypass())
    setActiveWorkers(0)
    clearVpnLogs()
    clearLogs()
    pushLog('Main', 'connect start')
    SessionTrace.enter('Main.connect', 'start')
    startSnakeHold(connectGen)
    let recoveryBootstrapOwned = false
    let mainConnectStarted = false
    try {
      const fp = DEVICE_FINGERPRINT()
      const api_ = (window as any).electronAPI
      const already = await api_?.vpnIsReady?.().catch(() => null)
      if (connectGen !== connectGenRef.current) return
      const readySameMode =
        already?.ready && Boolean(already?.olcrtc) === isOlcrtcBypass()
      if (readySameMode) {
        setConnected(true)
        setConnecting(false)
        setVpnReady(true)
        connectInFlightRef.current = false
        connectLockRef.current = false
        clearSnakeHold()
        pushLog('Main', 'VPN уже поднят, UI синхронизирован')
        return
      }
      if (already?.ready && Boolean(already?.olcrtc) !== isOlcrtcBypass()) {
        pushLog('Main', 'смена обхода — полный reconnect')
        try {
          await api_?.vpnDisconnect?.({ slow: true })
        } catch { /* ignore */ }
      }
      const cachedProfile = getCachedProfile<Profile>()
      const cachedHasAccess = !cachedProfile || cachedProfile.is_admin || cachedProfile.subscription?.is_active
      if (!cachedHasAccess) {
        resetVpnUi()
        connectLockRef.current = false
        pendingConnectAfterSubscriptionRefreshRef.current = true
        alert('Пробный период закончился. Оформите подписку в меню → Подписка.')
        setMenuOpen(true)
        setMenuPage('subscription')
        return
      }

      let config: VpnConfigPayload | null = preferredSlotConfig()
      if (!config) {
        const single = getCachedVpnConfig()
        if (single && cachedConfigMatchesPreferred(single)) config = single
        else if (single) {
          pushLog('Main', `skip cache: selected=${single.selected_server || ''} want=${getPreferredServer()} ip=${single.server_ip || ''}`)
        }
      }
      if (config?.device_id) saveSessionDeviceId(String(config.device_id))
      if (!config?.wg_private_key?.trim() || !config?.server_public_key?.trim() || !config?.vk_hashes?.length) {
        config = null
      }
      if (!config && !isOlcrtcBypass()) {
        try {
          recoveryBootstrapOwned = true
          setSlotPullProgress(0)
          const recovered = await ensureConnectBootstrapVpn()
          if (connectGen !== connectGenRef.current) return
          if (recovered) {
            config = await prefetchServerSlotsViaTunnel(fp, (done, total) => {
              setSlotPullProgress(total > 0 ? done / total : 1)
            })
          }
        } catch (e: any) {
          if (connectGen !== connectGenRef.current) return
          if (e.response?.status === 402) {
            pendingConnectAfterSubscriptionRefreshRef.current = true
            resetVpnUi()
            alert(e.response?.data?.detail || 'Оформите подписку для доступа к интернету.')
            setMenuOpen(true)
            setMenuPage('subscription')
            return
          }
          throw e
        }
        if (connectGen !== connectGenRef.current) return
        if (config) {
          hydrateFromVpnConfig(config)
          if (config.device_id) saveSessionDeviceId(String(config.device_id))
          pushLog(
            'Main',
            `slots ready device=${String(config.device_id || '').slice(0, 8)} hashes=${config.vk_hashes?.length ?? 0}`,
          )
        }
      } else if (config) {
        hydrateFromVpnConfig(config)
        pushLog(
          'Main',
            `connect from cache slot=${config.selected_server || getPreferredServer()} device=${String(config.device_id || '').slice(0, 8)}`,
        )
      }
      if (!config) {
        pushLog('Main', 'no VPN config', 'E')
        void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
        resetVpnUi()
        alert('Не удалось получить настройки VPN. Временный VK-канал недоступен — повторите подключение.')
        return
      }
      if (!config.wg_private_key?.trim() || !config.server_public_key?.trim()) {
        pushLog('Main', 'missing WG keys', 'E')
        resetVpnUi()
        alert('Нет ключей WireGuard. Перезайдите в аккаунт или проверьте сервер.')
        return
      }

      // Конфиги уже в кэше. Полоска гаснет, временный VPN снимается, затем основной.
      setSlotPullProgress(null)
      connectLockRef.current = false

      mainConnectStarted = true
      if (isBootstrapVpnActive()) {
        await disconnectBootstrapVpn()
        await waitUntilTunnelDown()
        if (connectGen !== connectGenRef.current) return
        pushLog('Main', 'bootstrap VPN stopped before connect')
      }
      await runMainVpnConnect(config, fp, connectGen)
    } catch (err: any) {
      if (connectGen !== connectGenRef.current) return
      if (err.response?.status === 402 || err.response?.status === 403) {
        pendingConnectAfterSubscriptionRefreshRef.current = true
      }
      if (err.response?.status === 402 || err.response?.status === 403) alert(err.response.data.detail)
      resetVpnUi()
    } finally {
      if (connectGen === connectGenRef.current) {
        if (recoveryBootstrapOwned && !mainConnectStarted && isConnectBootstrapActive()) {
          await disconnectBootstrapVpn().catch(() => null)
        }
        connectLockRef.current = false
      }
    }
  }

  const runMainVpnConnect = async (
    config: VpnConfigPayload,
    fp: string,
    connectGen: number,
  ) => {
    resetVkCredSessionEscalate()
    await (window as any).electronAPI?.consumeFloodEscalate?.().catch(() => null)

    try {
      if (!(window as any).electronAPI?.vpnConnect) return
      pushLog('Main', 'vpnConnect start')

      if (isOlcrtcBypass()) {
        // Dual-cache: сеть только если слота нет (после login/sync).
        const olcCfg = await resolveOlcrtcConfig({ preferCache: true })
        if (!olcCfg) {
          resetVpnUi()
          alert('Нет кеша olcrtc2-config. Войдите снова или sync при VK.')
          return
        }
        const payload = buildOlcrtcConnectPayload(olcCfg, getOlcrtcProvider(), {
          is_bootstrap: false,
          device_fingerprint: fp,
        })
        if ('error' in payload) {
          resetVpnUi()
          alert(payload.error)
          return
        }
        pushLog('Main', `vpnConnect olcrtc provider=${olcrtcProviderLabel()}`)
        let res = await (window as any).electronAPI.vpnConnect(payload)
        if (connectGen !== connectGenRef.current) return
        if (res?.cancelled && afterCancelledConnect(0, userWantsVpnRef.current) === 'retry') {
          pushLog('Main', 'vpnConnect cancelled — повтор, клиент ещё не поднялся')
          await new Promise(resolve => setTimeout(resolve, 400))
          if (connectGen !== connectGenRef.current) return
          res = await (window as any).electronAPI.vpnConnect(payload)
          if (connectGen !== connectGenRef.current) return
        }
        if (res?.cancelled) {
          pushLog('Main', 'vpnConnect cancelled')
          if (connectGen === connectGenRef.current) resetVpnUi()
          return
        }
        // Кеш мог указать на сорванную warm-комнату (warm=0 / prune) → SOCKS не слушает.
        if (
          res?.error &&
          /SOCKS не поднялся|peer\/ICE не поднялся|комната\/ключ/i.test(String(res.error))
        ) {
          pushLog('Main', `olcrtc SOCKS fail → новая комната (${String(res.error).slice(0, 80)})`)
          const fresh = await reportOlcrtcRoomFailure(String(res.error))
          if (connectGen !== connectGenRef.current) return
          if (fresh) {
            const payload2 = buildOlcrtcConnectPayload(fresh, getOlcrtcProvider(), {
              is_bootstrap: false,
              device_fingerprint: fp,
            })
            if (!('error' in payload2)) {
              pushLog('Main', `vpnConnect olcrtc retry provider=${olcrtcProviderLabel()}`)
              res = await (window as any).electronAPI.vpnConnect(payload2)
              if (connectGen !== connectGenRef.current) return
            }
          }
        }
        if (res?.error) {
          void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
          resetVpnUi()
          alert(res.error)
          return
        }
        const ready = await waitVpnReady(90_000, 1, false, 'olcrtc')
        if (connectGen !== connectGenRef.current) return
        if (ready === true) {
          setConnected(true)
          setVpnReady(true)
          // connecting снимает змейка (1.5 оборота), не ready
          setMainVpnSessionActive(false)
          startOlcrtcHeartbeatLoop()
          await markOnlineOnServer()
          fetchProfile()
          return
        }
        void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
        resetVpnUi()
        stopOlcrtcHeartbeatLoop({ leave: true })
        alert('olcrtc-туннель не поднялся (проверьте srv в админке и бинарники olcrtc/sing-box)')
        await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
        return
      }

      let cancelRetries = 0
      for (let attempt = 0; attempt < 3; attempt++) {
        if (connectGen !== connectGenRef.current) return
        // prepare не блокирует тумблер (уже ON); хеши из кеша — быстро.
        const connectCfg = attachVkCredLaunchParams(await prepareVpnConnectConfig(config, fp))
        if (connectGen !== connectGenRef.current) return
        const modeLabel = vkCredStrategyLabel(getEffectiveVkCredStrategy())
        pushLog(
          'Main',
          `vpnConnect n=${connectCfg.stream_count} hashes=${connectCfg.vk_hashes?.length ?? 0} vk=${connectCfg.vkAuthMode}`,
        )
        const res = await (window as any).electronAPI.vpnConnect(connectCfg)
        if (connectGen !== connectGenRef.current) return
        if (res?.cancelled) {
          if (afterCancelledConnect(cancelRetries, userWantsVpnRef.current) === 'retry') {
            cancelRetries += 1
            pushLog('Main', 'vpnConnect cancelled — повтор, клиент ещё не поднялся')
            await new Promise(resolve => setTimeout(resolve, 400))
            continue
          }
          pushLog('Main', 'vpnConnect cancelled')
          if (connectGen === connectGenRef.current) resetVpnUi()
          return
        }
        if (res?.error) {
          pushLog('Main', `vpnConnect: ${res.error}`, 'E')
          await (window as any).electronAPI?.consumeFloodEscalate?.().catch(() => null)
          if (escalateVkCredSession()) {
            pushLog('Main', `escalate → ${vkCredStrategyLabel(getEffectiveVkCredStrategy())}`)
            await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
            continue
          }
          void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
          resetVpnUi()
          alert(res.error)
          return
        }
        pendingConnectAfterSubscriptionRefreshRef.current = false
        const ready = await waitVpnReady(
          undefined,
          connectCfg.stream_count ?? 63,
          false,
          connectCfg.vkAuthMode,
        )
        if (connectGen !== connectGenRef.current) return
        const late = await (window as any).electronAPI?.vpnIsReady?.().catch(() => null)
        const tunnelUp = ready === true || !!(late?.ready || (late?.workers > 0 && late?.wg))
        if (tunnelUp) {
          const still = await (window as any).electronAPI?.vpnIsReady?.().catch(() => null)
          if (connectGen !== connectGenRef.current) return
          if (!still?.ready || still?.bootstrap) return
          setConnected(true)
          setVpnReady(true)
          await markOnlineOnServer()
          void warmupBrowsingPath().catch(() => null)
          fetchProfile()
          return
        }

        // Как Android: flood / звонок не встал / 0 воркеров → автокапча, потом ручная.
        if (!(late?.workers > 0) && escalateVkCredSession()) {
          pushLog(
            'Main',
            `${ready === 'flood' ? 'flood' : 'timeout'} escalate → ${vkCredStrategyLabel(getEffectiveVkCredStrategy())}`,
          )
          await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
          continue
        }

        pushLog('Main', 'connect timeout', 'E')
        void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
        resetVpnUi()
        const onMac = /Mac/i.test(navigator.platform) || /Mac OS/i.test(navigator.userAgent)
        alert(onMac
          ? 'Туннель не поднялся.\n\nЗакройте Silent VPN и откройте снова. Если macOS спросит пароль администратора — разрешите: это установка службы VPN, один раз.'
          : 'WireGuard-туннель не поднялся.\n\n' +
            '1) Закройте Silent VPN полностью (трей → Выход)\n' +
            '2) Запустите снова от имени администратора\n' +
            '3) В окне UAC нажмите «Да»\n\n' +
            'Если не помогло: services.msc → WireGuardTunnel$wg-turn')
        return
      }
    } catch (err: any) {
      if (connectGen !== connectGenRef.current) return
      pushLog('Main', `vpnConnect failed: ${err?.message || err}`, 'E')
      void (window as any).electronAPI?.vpnConnectionDiagnostics?.().catch(() => null)
      resetVpnUi()
    } finally {
      if (connectGen === connectGenRef.current) {
        connectInFlightRef.current = false
      }
    }
  }

  useEffect(() => {
    if (!pendingConnectAfterSubscriptionRefreshRef.current) return
    const hasAccess = !!(profile && (profile.is_admin || profile.subscription?.is_active))
    if (!hasAccess) return
    if (connected || connecting || disconnecting || connectLockRef.current) return
    pendingConnectAfterSubscriptionRefreshRef.current = false
    pushLog('Main', 'subscription restored — auto reconnect')
    void handleToggle()
  }, [profile, connected, connecting, disconnecting])

  const logoutBusyRef = useRef(false)
  const [loggingOut, setLoggingOut] = useState(false)

  const handleLogout = async () => {
    if (logoutBusyRef.current) return
    logoutBusyRef.current = true
    promoCheckVersionRef.current++
    profileFetchVersionRef.current++
    connectGenRef.current++
    disconnectTokenRef.current++
    pendingConnectAfterSubscriptionRefreshRef.current = false
    setLoggingOut(true)
    setDisconnecting(true)
    setMenuOpen(false)
    setMenuPage(null)

    const fp = (() => { try { return DEVICE_FINGERPRINT() } catch { return null } })()
    const token = localStorage.getItem('silent_token')
    resetVpnUi()
    resetBootstrapRendererState()
    stopOlcrtcHeartbeatLoop({ leave: true })
    connectLockRef.current = false
    onlineMarkedRef.current = false

    try {
      let ready: { ready?: boolean; bootstrap?: boolean } | null = null
      try {
        ready = await (window as any).electronAPI?.vpnIsReady?.()
      } catch {
        ready = null
      }
      const tunnelUp = !!(ready?.ready || ready?.bootstrap)
      if (tunnelUp && fp && token) {
        try {
          await Promise.race([
            api.post(
              '/api/users/logout',
              { device_fingerprint: fp },
              {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 2_000,
              } as any,
            ),
            new Promise<void>(r => setTimeout(r, 2_000)),
          ])
        } catch { /* туннель уже мог оборваться */ }
      }
      const stopped = await (window as any).electronAPI?.vpnDisconnect?.()
      if (stopped && !stopped.success) throw new Error('VPN ещё работает')
      await waitUntilTunnelDown()
      clearCachedVpnConfig()
      clearSlotConfigs()
      clearCachedProfile()
      clearSessionDeviceId()
      clearSessionFingerprint()
      clearTokens()
      resetConfigSyncOnLogout()
      resetReachabilityReporter()
      onLogout()
    } catch (e) {
      pushLog('Main', `logout VPN stop: ${(e as Error).message}`, 'E')
      alert('Не удалось отключить VPN. Попробуйте выйти из профиля ещё раз.')
    } finally {
      logoutBusyRef.current = false
      setLoggingOut(false)
      setDisconnecting(false)
    }
  }

  const saveRename = async () => {
    if (!renameTarget || renameSaving) return
    setRenameSaving(true)
    profileFetchVersionRef.current++
    try {
      const name = renameText.trim() || defaultDeviceName(renameTarget.device_type)
      await api.patch(`/api/users/devices/${renameTarget.id}`, { device_name: name })
      profileFetchVersionRef.current++
      setProfile(p => {
        if (!p) return p
        const next = { ...p, devices: p.devices.map(d => d.id === renameTarget.id ? { ...d, device_name: name } : d) }
        saveCachedProfile(next)
        return next
      })
      setRenameTarget(null)
      await fetchProfile()
    } catch (e: any) {
      alert(e.response?.data?.detail || 'Ошибка переименования')
    } finally {
      profileFetchVersionRef.current++
      setRenameSaving(false)
    }
  }

  const deleteSession = async (d: DeviceInfo) => {
    if (deleteSavingId) return
    const isSelf = isCurrentSessionDevice(d, sessionDeviceId)
    const msg = isSelf
      ? 'Удалить эту сессию и выйти из аккаунта?'
      : 'Удалить сессию этого устройства?'
    if (!window.confirm(msg)) return
    setDeleteSavingId(d.id)
    profileFetchVersionRef.current++
    try {
      await api.delete(`/api/users/devices/${d.id}`)
      profileFetchVersionRef.current++
      if (isSelf) {
        handleLogout()
      } else {
        setProfile(p => {
          if (!p) return p
          const devices = p.devices.filter(device => device.id !== d.id)
          const next = { ...p, devices, devices_count: devices.length }
          saveCachedProfile(next)
          return next
        })
        await fetchProfile()
      }
    } catch (e: any) {
      alert(e.response?.data?.detail || 'Не удалось удалить сессию')
    } finally {
      setDeleteSavingId(null)
    }
  }

  const palette = resolveThemePalette(clientTheme, appearanceMode)
  const bg = palette.bg
  const fg = palette.fg
  const toggleOn = palette.toggleOn
  const toggleOff = palette.toggleOff
  const fontFamily = palette.fontFamily
  const appTitle = palette.appTitle
  const muted = palette.muted
  const border = palette.border
  const updateBarBg = palette.updateBarBg
  const updateBarFg = palette.updateBarFg
  const updateBarProgress = palette.updateBarProgress
  const updateLabelAvailable = clientTheme?.update_bar_label_available || 'Доступно обновление'
  const updateLabelDownloading = clientTheme?.update_bar_label_downloading || 'Скачивание…'
  const GREEN = palette.green
  const TEST_PURPLE = palette.purple

  const statusLabel = disconnecting
    ? 'Отключение...'
    : connecting
    ? 'Подключение...'
    : connected
      ? 'Подключено'
      : 'Отключено'
  const statusColor = connecting || disconnecting ? muted : connected ? GREEN : muted
  const statusGlow = needsNeonGlow(statusColor, palette.dark) ? neonTextShadow(statusColor) : undefined
  const localOnline = connected || connecting || disconnecting
  const homeBgSrc = isDevBuild
    ? resolveThemeAssetUrl(clientTheme?.home_bg_image_url)
    : ''
  const [homeBgFailed, setHomeBgFailed] = useState(false)
  useEffect(() => {
    setHomeBgFailed(false)
  }, [homeBgSrc])

  return (
    <div className="relative flex flex-col h-full overflow-hidden" style={{ background: bg, color: fg, fontFamily }}>
      <div
        className="h-9 flex-shrink-0 relative flex items-center border-b px-1.5"
        style={{ WebkitAppRegion: 'drag', background: bg, borderColor: border } as React.CSSProperties}
      >
        {/* Равные боковые слоты → заголовок визуально по центру окна */}
        <div
          className="w-[76px] shrink-0 flex items-center justify-start"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => {
              setBypassNavLabel(bypassFamilyLabel())
              setMenuOpen(true)
              setMenuPage(null)
            }}
            style={{ color: fg }}
            className="p-1 hover:opacity-60 transition-opacity"
          >
            <Menu className="w-4 h-4" />
          </button>
        </div>
        <span
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-xs font-bold tracking-widest truncate max-w-[100px] pointer-events-none text-center"
          style={{ color: fg }}
        >
          {appTitle}
        </span>
        <div
          className="ml-auto w-[76px] shrink-0 flex items-center justify-end gap-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <ThemeModeToggle mode={appearanceMode} onToggle={toggleAppearance} color={fg} />
          {captureBuiltinLog && <DebugLogButton onClick={() => setShowDebugLog(true)} />}
          <WindowControls />
        </div>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center pb-16 gap-6 px-4 relative overflow-hidden">
        {homeBgSrc && !homeBgFailed ? (
          <img
            src={homeBgSrc}
            alt=""
            className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
            style={{
              filter: 'grayscale(100%) brightness(0.95) contrast(0.92)',
              opacity: palette.dark ? 0.38 : 0.32,
            }}
            onError={() => setHomeBgFailed(true)}
          />
        ) : null}
        <div className="text-center relative z-[1]">
          <div
            className="text-xs font-medium"
            style={{ color: statusColor, letterSpacing: '0.125em', textShadow: statusGlow }}
          >
            {statusLabel}
          </div>
          {slotPullProgress != null ? (
            <div
              className="mt-3 h-1 w-48 overflow-hidden rounded-full"
              style={{ background: updateBarBg }}
            >
              <div
                className="h-full"
                style={{
                  width: `${Math.max(8, Math.round(slotPullProgress * 100))}%`,
                  background: updateBarProgress,
                  transition: 'width 280ms linear',
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="relative z-[1]">
          <VpnToggle
            connected={connected}
            connecting={connecting}
            disconnecting={disconnecting}
            toggleOn={toggleOn}
            toggleOff={toggleOff}
            fg={fg}
            bg={bg}
            onToggle={() => void handleToggle()}
          />
        </div>
      </div>

      <div className="absolute bottom-0 left-0 right-0 p-4 border-t" style={{ background: bg, borderColor: border }}>
        {updateInfo?.available ? (
          <button
            onClick={() => void handleUpdateClick()}
            disabled={updateDownloading}
            className="w-full rounded-xl py-2 text-xs font-semibold transition-colors disabled:opacity-70 relative overflow-hidden"
            style={{ background: updateBarBg, color: updateBarFg }}>
            {updateDownloading && (
              <span
                className="absolute inset-y-0 left-0"
                style={{
                  width: `${updateProgress}%`,
                  background: updateBarProgress,
                  opacity: 0.35,
                }}
              />
            )}
            <span className="relative">
              {updateDownloading
                ? `${updateLabelDownloading} ${updateProgress}%`
                : `${updateLabelAvailable} v${updateInfo.version}`}
            </span>
          </button>
        ) : profile?.subscription?.plan_type === 'test' ? (
          <div className="text-center">
            <div className="text-xs font-semibold" style={{ color: TEST_PURPLE }}>Тестовый режим</div>
            <div className="text-xs mt-0.5" style={{ color: muted }}>Безлимит</div>
          </div>
        ) : profile?.is_admin || profile?.subscription?.plan_type === 'unlimited' ? (
          <div className="text-center">
            <div className="text-xs font-semibold" style={{ color: GREEN }}>Бессрочно</div>
            <div className="text-xs mt-0.5" style={{ color: muted }}>Полный доступ</div>
          </div>
        ) : profile?.subscription?.is_active && profile?.subscription?.plan_type === 'trial' ? (
          <div className="text-center">
            <div className="text-xs font-semibold" style={{ color: '#2563EB' }}>Пробный период</div>
            <div className="text-xs mt-0.5" style={{ color: muted }}>
              осталось {profile?.subscription?.days_left ?? 0} дн.
            </div>
          </div>
        ) : profile?.subscription?.is_active ? (
          <div className="text-center">
            <div className="text-xs font-semibold" style={{ color: GREEN }}>Оплачено</div>
            <div className="text-xs mt-0.5" style={{ color: muted }}>
              до {profile?.subscription?.expires_at
                ? profile.subscription.expires_at.split('T')[0].split('-').reverse().join('.')
                : '—'}
            </div>
          </div>
        ) : profile ? (
          <button onClick={() => { setMenuOpen(true); setMenuPage('subscription') }}
            className="w-full rounded-xl py-2 text-xs font-semibold transition-colors"
            style={{ background: fg, color: bg }}>
            Оформить подписку
          </button>
        ) : null}
      </div>

      {renameTarget && (
        <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/30 p-4">
          <div className="w-full max-w-xs rounded-xl p-4 shadow-xl" style={{ background: bg }}>
            <div className="text-sm font-semibold mb-3">Приписать имя</div>
            <input
              value={renameText}
              onChange={e => setRenameText(e.target.value.slice(0, 64))}
              placeholder="Например: Рабочий ПК"
              className="theme-field w-full rounded-xl px-3 py-2 text-sm mb-3 focus:outline-none"
              style={{
                userSelect: 'text',
                background: palette.fieldBg,
                color: palette.fieldText,
                border: `1px solid ${palette.borderStrong}`,
                ['--field-ph' as any]: palette.fieldPlaceholder,
              } as any}
              autoFocus
            />
            <div className="flex gap-2">
              <button
                onClick={() => setRenameTarget(null)}
                disabled={renameSaving}
                className="flex-1 py-2 text-xs rounded-xl"
                style={{ border: `1px solid ${palette.borderStrong}`, color: fg, background: 'transparent' }}
              >
                Отмена
              </button>
              <button
                onClick={saveRename}
                disabled={renameSaving}
                className="flex-1 py-2 text-xs rounded-xl disabled:opacity-50"
                style={{ background: fg, color: bg }}
              >
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}

      {menuOpen && menuPage === null && (
        <div className="absolute inset-0 z-50 flex">
          <div
            className="h-full flex flex-col"
            style={{ ...menuDrawerStyle, background: bg, borderRight: `1px solid ${palette.borderStrong}` }}
          >
            <div
              className="p-4 flex items-center justify-between"
              style={{ borderBottom: `1px solid ${palette.border}` }}
            >
              <div>
                <div className="text-xs font-semibold truncate max-w-[140px]">{profile?.email || '—'}</div>
                <div className="text-xs text-gray-400 mt-0.5">Аккаунт: {profile?.display_id || '—'}</div>
                {sessionDeviceId && (
                  <div className="text-xs text-gray-400 mt-0.5">
                    Сессия: {sessionDeviceId.slice(0, 8).toUpperCase()}
                  </div>
                )}
              </div>
              <button
                onClick={() => { setMenuOpen(false); setMenuPage(null) }}
                className="p-1 hover:opacity-60"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-2 overflow-y-auto">
              {[
                { key: 'subscription', label: 'Подписка' },
                { key: 'exceptions', label: 'Исключения' },
                { key: 'dns', label: `DNS · ${dnsMenuLabel()}` },
                ...(isBypassEnabled ? [{ key: 'bypass', label: `Выбор сервера · ${bypassNavLabel}` }] : []),
                ...(isDevBuild ? [{ key: 'hashes', label: 'Хеши' }] : []),
                { key: 'bonuses', label: clientTheme?.menu_bonuses_label || 'Бонусы' },
                { key: 'devices', label: `Сессии (${sessionsBadge(profile)})` },
                { key: 'support', label: 'Поддержка' },
                { key: 'about', label: 'О сервисе' },
              ].map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setMenuPage(key as MenuPage)
                    if (key === 'subscription') setShowSubscriptionShop(false)
                    if (key === 'bonuses') void loadReferral()
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm text-left transition-colors"
                  style={{ color: fg }}
                >
                  <span className="flex-1 text-left leading-snug">{label}</span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: muted }} />
                </button>
              ))}
              {isDevBuild && !!(clientTheme?.telegram_proxy_url || '').trim() && (
                <button
                  type="button"
                  onClick={() => {
                    const url = telegramProxyDeepLink(String(clientTheme.telegram_proxy_url))
                    void (window as any).electronAPI?.openExternal?.(url)
                    setMenuOpen(false)
                    setMenuPage(null)
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm text-left transition-colors"
                  style={{ color: fg }}
                >
                  <span className="flex-1 text-left leading-snug">
                    {clientTheme?.telegram_proxy_menu_label || 'Ускорить Telegram'}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: muted }} />
                </button>
              )}
              {profile?.is_admin && (
                <button
                  type="button"
                  onClick={() => { void (window as typeof window & { electronAPI?: { openAdminPanel?: () => Promise<string> } }).electronAPI?.openAdminPanel?.() }}
                  className="w-full flex flex-col items-start gap-0.5 px-3 py-2.5 rounded-lg text-sm text-left transition-colors"
                  style={{ color: fg }}
                >
                  <span className="flex w-full items-center gap-2">
                    <span className="flex-1 leading-snug">Админ-панель</span>
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: muted }} />
                  </span>
                  <span className="text-[10px] leading-snug pl-0" style={{ color: muted }}>
                    {connected || connecting ? 'при VPN: nip.io через туннель' : 'без VPN: nip.io'}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="w-full text-left px-3 py-2.5 rounded-lg text-sm text-red-500 hover:bg-red-50 transition-colors mt-2 disabled:opacity-50"
              >
                {loggingOut ? 'Выход…' : 'Выйти'}
              </button>
            </nav>
          </div>
          <div className="flex-1 bg-black/20" onClick={() => { setMenuOpen(false); setMenuPage(null) }} />
        </div>
      )}

      {menuOpen && menuPage !== null && (
        <div
          className="absolute inset-0 z-50 flex flex-col h-full w-full overflow-hidden"
          style={{ background: bg }}
        >
          {menuPage === 'subscription' && (
            <div className="flex-1 p-4 overflow-y-auto w-full">
              <button
                type="button"
                onClick={() => { if (showSubscriptionShop && paymentStatus === 'idle') { setShowSubscriptionShop(false); return }; setMenuPage(null); if (paymentStatus !== 'waiting') { stopPaymentPoll(); setPaymentStatus('idle') } }}
                className="text-xs text-gray-400 mb-4 flex items-center gap-1"
              >
                ← Назад
              </button>

              {paymentStatus === 'idle' && paymentProvider === 'rollypay' ? (
                <img src={rollypayLogo} alt="RollyPay" className="mx-auto mt-8 block w-full max-w-sm" />
              ) : paymentStatus !== 'idle' ? (
                (() => {
                  const paymentUiStatus = paymentStatus
                  const cfg = {
                    waiting: {
                      title: clientTheme?.payment_waiting_title || 'Ждём подтверждения оплаты',
                      text: clientTheme?.payment_waiting_text || 'Оплатите в открывшейся вкладке браузера. После оплаты вернитесь в приложение — подписка активируется автоматически.',
                      color: palette.accent,
                      icon: '⏳',
                    },
                    completed: {
                      title: clientTheme?.payment_success_title || 'Оплата прошла успешно',
                      text: clientTheme?.payment_success_text || 'Подписка активирована. Спасибо за покупку!',
                      color: GREEN,
                      icon: '✓',
                    },
                    failed: {
                      title: clientTheme?.payment_failed_title || 'Оплата не прошла',
                      text: clientTheme?.payment_failed_text || 'Платёж не был подтверждён. Попробуйте снова или обратитесь в поддержку.',
                      color: palette.red,
                      icon: '✗',
                    },
                    timeout: {
                      title: clientTheme?.payment_timeout_title || 'Не дождались оплаты',
                      text: clientTheme?.payment_timeout_text || 'Если вы уже оплатили — подождите ещё немного или проверьте позже.',
                      color: muted,
                      icon: '⏱',
                    },
                  }[paymentUiStatus]
                  if (!cfg) return null
                  return (
                    <div className="rounded-2xl text-center px-4 py-6" style={{ border: `1px solid ${cfg.color}2E`, background: `${cfg.color}0D` }}>
                      <div className="w-9 h-9 rounded-full mx-auto mb-3 flex items-center justify-center text-base" style={{ background: `${cfg.color}1A` }}>{cfg.icon}</div>
                      <div className="text-sm font-semibold mb-1.5">{cfg.title}</div>
                      <div className="text-xs leading-relaxed" style={{ color: muted }}>{cfg.text}</div>
                      {paymentUiStatus === 'waiting' && (
                        <>
                          <div className="mt-3 flex justify-center">
                            <span className="w-3.5 h-3.5 rounded-full border-2 border-t-transparent animate-spin" style={{ borderColor: `${cfg.color}55`, borderTopColor: 'transparent' }} />
                          </div>
                          {/* ЮMoney не шлёт уведомление об отказе (неверный CVC, банк отклонил и т.п.) —
                              вебхук приходит только при реальном зачислении денег, поэтому раньше
                              таймаута об отказе узнать нечем — даём отменить вручную. */}
                          <button
                            type="button"
                            onClick={() => {
                              stopPaymentPoll()
                              setPaymentStatus('idle')
                              void stopPaymentBootstrapVpn().catch(() => null)
                            }}
                            className="mt-4 text-xs"
                            style={{ color: muted }}
                          >
                            {clientTheme?.payment_cancel_button_text || 'Отмена'}
                          </button>
                        </>
                      )}
                      {(paymentUiStatus === 'failed' || paymentUiStatus === 'timeout') && (
                        <button
                          type="button"
                          onClick={() => {
                            stopPaymentPoll()
                            setPaymentStatus('idle')
                            void stopPaymentBootstrapVpn().catch(() => null)
                          }}
                          className="w-full mt-4 py-2.5 rounded-xl text-xs font-semibold"
                          style={{ background: fg, color: bg }}
                        >
                          {clientTheme?.payment_retry_button_text || 'Попробовать снова'}
                        </button>
                      )}
                      {paymentUiStatus === 'completed' && (
                        <button type="button" className="mt-4 text-xs" onClick={() => setPaymentStatus('idle')}>
                          Закрыть
                        </button>
                      )}
                    </div>
                  )
                })()
              ) : (profile?.subscription?.is_active || isUnlimitedLikePlan(profile)) && !showSubscriptionShop ? (
                <div className="space-y-2">
                  <div className="text-sm font-semibold">Подписка активна</div>
                  <div className="text-xs text-gray-500">
                    Тариф: {planLabel(profile?.subscription?.plan_type)}<br />
                    {isUnlimitedLikePlan(profile)
                      ? 'Безлимитный доступ'
                      : `Осталось: ${profile?.subscription?.days_left ?? 0} дней`}
                  </div>
                  {!isUnlimitedLikePlan(profile) && (
                    <button type="button" className="w-full mt-4 py-3 rounded-xl text-sm font-semibold"
                      style={{ background: palette.primaryBtnBg, color: palette.primaryBtnFg }}
                      onClick={() => { setShopDeviceTier(profile?.max_devices === 5 ? 5 : 3); setShowSubscriptionShop(true) }}>
                      {clientTheme?.subscription_pay_early_label || 'Оплатить заранее'}
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="text-sm font-semibold" style={{ color: fg }}>
                    {clientTheme?.subscription_choose_tier_title || 'Сколько устройств'}
                  </div>
                  <div className="flex gap-2">
                    {([
                      { devices: 3 as const, label: clientTheme?.subscription_tier_3_label || '3 устройства' },
                      { devices: 5 as const, label: clientTheme?.subscription_tier_5_label || '5 устройств' },
                    ]).map(tier => {
                      const on = shopDeviceTier === tier.devices
                      return (
                        <button
                          key={tier.devices}
                          type="button"
                          onClick={() => setShopDeviceTier(tier.devices)}
                          className="flex-1 py-2.5 rounded-xl text-xs font-semibold transition-colors"
                          style={{
                            background: on ? palette.primaryBtnBg : 'transparent',
                            color: on ? palette.primaryBtnFg : fg,
                            border: `1px solid ${on ? palette.primaryBtnBg : muted}`,
                          }}
                        >
                          {tier.label}
                        </button>
                      )
                    })}
                  </div>
                  <div className="text-sm font-semibold" style={{ color: fg }}>
                    {clientTheme?.subscription_choose_plan_title || 'Выберите тариф'}
                  </div>
                  {SHOP_PLANS.filter(p => p.devices === shopDeviceTier).map(plan => (
                    <button key={plan.id}
                      disabled={paymentBusyPlan !== null}
                      onClick={async () => {
                        if (paymentBusyPlan !== null) return
                        setPaymentBusyPlan(plan.id)
                        try {
                          const electron = (window as any).electronAPI
                          if (profile?.subscription?.is_active) {
                            const cached = profile.payment_previews?.[plan.id]
                            const age = Date.now() - Date.parse(cached?.calculated_at || '')
                            const preview = cached && age >= 0 && age <= 300_000 ? cached
                              : (await api.post('/api/payments/preview', { plan_type: plan.id }, { timeout: 30_000 })).data
                            if (!preview?.message) throw new Error('Не удалось получить расчёт продления')
                            if (!window.confirm(preview.message + '\n\nПерейти к оплате?')) return
                          }
                          {
                            const st = await electron?.vpnIsReady?.().catch(() => null)
                            const mainUp = !!(st?.ready && !st?.bootstrap)
                            if (!mainUp) {
                              let bridged = await ensurePaymentBootstrapVpn()
                              if (!bridged) bridged = await ensurePaymentBootstrapVpn()
                              if (!bridged) {
                                throw new Error('Не удалось включить временный интернет для оплаты. Повторите.')
                              }
                            }
                            const initRes = await api.post(
                              '/api/payments/init',
                              { plan_type: plan.id },
                              { timeout: 30_000 },
                            )
                            const url = initRes?.data?.url
                            const label = initRes?.data?.label
                            if (!url || !label) throw new Error('Сервер не вернул ссылку на оплату')
                            const opened = await electron?.openExternal?.(url)
                            if (opened === false) {
                              try {
                                await electron?.copyToClipboard?.(url)
                              } catch { /* ignore */ }
                              throw new Error('Не удалось открыть браузер. Ссылка скопирована — вставьте в Chrome/Edge вручную.')
                            }
                            startPaymentPoll(label)
                            return
                          }
                        } catch (e: any) {
                          const d = e?.response?.data?.detail
                          const msg = typeof d === 'string'
                            ? d
                            : Array.isArray(d)
                              ? d.map((x: any) => x?.msg || x).filter(Boolean).join('; ')
                              : (e?.message || 'Не удалось начать оплату')
                          alert(msg)
                        } finally {
                          setPaymentBusyPlan(null)
                        }
                      }}
                      className="w-full flex items-center justify-between rounded-xl px-3 py-2.5 text-xs font-semibold transition-opacity hover:opacity-90"
                      style={{ background: palette.primaryBtnBg, color: palette.primaryBtnFg }}>
                      <span>{plan.label}</span>
                      <span>{paymentBusyPlan === plan.id ? 'Открываем…' : promotionalPriceLabel(plan.price, profile?.payment_previews?.[plan.id], pricingNow)}</span>
                    </button>
                  ))}
                  <p className="text-[10px] leading-relaxed" style={{ color: muted }}>
                    Оплата откроется в системном браузере (YuMoney). После оплаты вернитесь сюда — статус обновится сам.
                  </p>
                </div>
              )}
            </div>
          )}

          {menuPage === 'exceptions' && (
            <div className="flex-1 flex flex-col min-h-0 w-full h-full items-stretch text-left">
              <AppExclusionsPanel
                fg={fg}
                muted={muted}
                bg={bg}
                fieldBg={palette.fieldBg}
                fieldText={palette.fieldText}
                fieldPlaceholder={palette.fieldPlaceholder}
                border={border}
                borderStrong={palette.borderStrong}
                dark={palette.dark}
                green={GREEN}
                primaryBtnBg={palette.primaryBtnBg}
                primaryBtnFg={palette.primaryBtnFg}
                onBack={() => setMenuPage(null)}
              />
            </div>
          )}

          {menuPage === 'bypass' && (
            <MenuBypassPanel
              fg={fg}
              muted={muted}
              bg={bg}
              surface={palette.surface}
              primary={palette.primaryBtnBg || palette.primary}
              vpnRunning={vpnReady}
              onBack={() => {
                setBypassNavLabel(bypassFamilyLabel())
                setMenuPage(null)
              }}
            />
          )}
          {menuPage === 'hashes' && isDevBuild && (
            <AppErrorBoundary key={`hashes-${hashSyncKey}`} onReset={() => setMenuPage(null)}>
              <MenuHashesPanel
                key={hashSyncKey}
                fg={fg}
                muted={muted}
                vpnConnected={connected}
                activeWorkers={activeWorkers}
                onBack={() => setMenuPage(null)}
              />
            </AppErrorBoundary>
          )}
          {menuPage === 'dns' && (
            <MenuDnsPanel
              fg={fg}
              muted={muted}
              bg={bg}
              fieldBg={palette.fieldBg}
              borderStrong={palette.borderStrong}
              dark={palette.dark}
              vpnConnected={connected}
              onBack={() => setMenuPage(null)}
            />
          )}

          {menuPage === 'bonuses' && (
            <div className="flex-1 p-4 w-full overflow-y-auto">
              <button onClick={() => setMenuPage(null)} className="text-xs mb-4" style={{ color: muted }}>← Назад</button>
              <div className="text-sm font-semibold mb-2" style={{ color: fg }}>
                {clientTheme?.bonuses_title || clientTheme?.menu_bonuses_label || 'Бонусы'}
              </div>
              <p className="text-[11px] mb-4 leading-relaxed whitespace-pre-line" style={{ color: muted }}>
                {clientTheme?.bonuses_intro_text
                  || clientTheme?.bonuses_rules_text
                  || 'Рефералка: отправьте другу ссылку или код. Он регистрируется по ним и оплачивает любую подписку — оба получаете +30 дней. Один бонус на одного друга, до 10 наград за 30 дней.\n\nПромокод: отдельная скидка или доп. дни к тарифу — вводится при регистрации или проверяется здесь.\n\nУсловия программы могут измениться.'}
              </p>

              <div className="text-sm font-semibold mb-1" style={{ color: fg }}>
                {clientTheme?.bonuses_referral_title || 'Ваша ссылка'}
              </div>
              <p className="text-[11px] mb-2 leading-relaxed" style={{ color: muted }}>
                {clientTheme?.bonuses_referral_hint || 'Скопируйте и отправьте другу'}
              </p>
              <input
                readOnly
                value={referralInfo?.referral_link || ''}
                placeholder={referralInfo ? '' : 'Загрузка…'}
                className="theme-field w-full rounded-xl px-3 py-2 text-xs focus:outline-none mb-2"
                style={{
                  userSelect: 'text',
                  background: palette.fieldBg,
                  color: palette.fieldText,
                  border: `1px solid ${palette.borderStrong}`,
                  ['--field-ph' as any]: palette.fieldPlaceholder,
                } as any}
              />
              <button
                type="button"
                onClick={async () => {
                  const link = referralInfo?.referral_link
                  if (!link) {
                    void loadReferral()
                    return
                  }
                  try {
                    await (window as any).electronAPI?.copyToClipboard?.(link)
                    setReferralCopyMsg('Ссылка скопирована')
                  } catch {
                    setReferralCopyMsg('Не удалось скопировать')
                  }
                }}
                className="w-full rounded-xl py-2 text-xs font-semibold transition-colors mb-2"
                style={{ background: fg, color: bg }}
              >
                {referralInfo?.referral_link
                  ? (clientTheme?.bonuses_copy_link_label || 'Копировать ссылку')
                  : 'Повторить загрузку'}
              </button>
              {referralInfo && (
                <p className="text-[11px] mb-3" style={{ color: muted }}>
                  Приглашено: {referralInfo.invited_count} · Награждено: {referralInfo.rewarded_count}
                  {referralInfo.pending_count ? ` · Ожидают оплату: ${referralInfo.pending_count}` : ''}
                </p>
              )}
              {referralCopyMsg && <p className="text-xs mb-3 text-center" style={{ color: muted }}>{referralCopyMsg}</p>}

              <div className="text-sm font-semibold mb-1 mt-4" style={{ color: fg }}>
                {clientTheme?.bonuses_promo_title || 'Промокод'}
              </div>
              <p className="text-[11px] mb-2" style={{ color: muted }}>
                {clientTheme?.bonuses_promo_hint || 'Проверить скидку к тарифу'}
              </p>
              <input value={promoCode} onChange={e => setPromoCode(e.target.value)}
                placeholder="Введите код"
                className="theme-field w-full rounded-xl px-3 py-2 text-sm focus:outline-none"
                style={{
                  userSelect: 'text',
                  background: palette.fieldBg,
                  color: palette.fieldText,
                  border: `1px solid ${palette.borderStrong}`,
                  ['--field-ph' as any]: palette.fieldPlaceholder,
                } as any} />
              <button onClick={async () => {
                const version = ++promoCheckVersionRef.current
                try {
                  const res = await api.post('/api/payments/promo/check', { code: promoCode, plan_type: 'monthly' })
                  if (version !== promoCheckVersionRef.current) return
                  setProfile(current => current ? { ...current, payment_previews: {} } : current)
                  setPricingNow(Date.now())
                  await fetchProfile()
                  if (version !== promoCheckVersionRef.current) return
                  setPromoMsg(`Скидка ${res.data.discount_percent}%!`)
                } catch (e: any) {
                  if (version === promoCheckVersionRef.current) setPromoMsg(e.response?.data?.detail || 'Не найден')
                }
              }} className="mt-2 w-full rounded-xl py-2 text-xs font-semibold transition-colors"
                style={{ background: fg, color: bg }}>
                Проверить
              </button>
              {promoMsg && <p className="text-xs mt-2 text-center" style={{ color: muted }}>{promoMsg}</p>}

              {!!(clientTheme?.bonuses_rules_text || '').trim() && (
                <p className="text-[11px] mt-4 leading-relaxed whitespace-pre-line" style={{ color: muted }}>
                  {clientTheme?.bonuses_rules_text}
                </p>
              )}
            </div>
          )}

          {menuPage === 'devices' && (
            <div className="flex-1 p-4 overflow-y-auto text-left w-full">
              <button type="button" onClick={() => setMenuPage(null)} className="text-xs text-gray-400 mb-4 block text-left">
                ← Назад
              </button>
              <div className="text-sm font-semibold mb-1 text-left">Сессии</div>
              {sessionsError && <p role="status" className="text-xs mb-3" style={{ color: muted }}>{sessionsError}</p>}
              <div className="text-[11px] mb-3 text-left" style={{ color: muted }}>
                VPN онлайн: {profile?.devices?.filter(d => d.is_connected || (localOnline && isCurrentSessionDevice(d, sessionDeviceId))).length || 0} из {profile?.devices_count || 0}
              </div>
              {!profile?.devices?.length && (
                <p className="text-xs text-left" style={{ color: muted }}>Нет зарегистрированных устройств</p>
              )}
              {profile?.devices?.map(d => {
                const isSelf = isCurrentSessionDevice(d, sessionDeviceId)
                const online = d.is_connected || (localOnline && isSelf)
                const statusText = deviceOnlineLabel(d, sessionDeviceId, localOnline, connecting)
                return (
                  <div key={d.id} className="flex items-center gap-2 py-2.5 border-b border-gray-100 text-left">
                    <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${online ? 'bg-green-500' : connecting && isSelf ? 'bg-amber-400' : 'bg-gray-300'}`} />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate" style={{ color: fg }}>
                        {deviceTypeLabel(d.device_type)}
                        {isSelf && (
                          <span className="font-normal text-[11px]" style={{ color: muted }}> · это вы</span>
                        )}
                      </div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: online ? GREEN : muted }}>
                        {statusText}
                      </div>
                      {sessionCustomLabel(d) && (
                        <div className="text-[11px] truncate mt-0.5" style={{ color: muted }}>
                          {sessionCustomLabel(d)}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => {
                        setRenameTarget(d)
                        setRenameText(sessionCustomLabel(d) || '')
                      }}
                      className="p-1.5 rounded-lg hover:bg-gray-100 shrink-0"
                      title="Подписать"
                    >
                      <Pencil className="w-3.5 h-3.5" style={{ color: muted }} />
                    </button>
                    <button
                      onClick={() => void deleteSession(d)}
                      disabled={deleteSavingId === d.id}
                      className="p-1.5 rounded-lg hover:bg-gray-100 shrink-0 disabled:opacity-40"
                      title="Удалить сессию"
                    >
                      <X className="w-3.5 h-3.5" style={{ color: muted }} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}

          {menuPage === 'support' && (
            <div className="flex-1 p-4 w-full overflow-y-auto">
              <button onClick={() => setMenuPage(null)} className="text-xs text-gray-400 mb-4">← Назад</button>
              <div className="text-sm font-semibold mb-3" style={{ color: fg }}>Поддержка</div>
              <p className="text-xs" style={{ color: muted }}>По вопросам обратитесь через Telegram.</p>
              <SupportLinks
                channelUrl={clientTheme?.telegram_channel_url}
                supportUrl={clientTheme?.support_url}
                fg={fg}
                muted={muted}
                surface={palette.surface}
              />
            </div>
          )}

          {menuPage === 'about' && (
            <div className="flex-1 p-4 w-full overflow-y-auto">
              <button onClick={() => setMenuPage(null)} className="text-xs text-gray-400 mb-4">← Назад</button>
              <div className="text-sm font-semibold mb-1">Silent VPN</div>
              <div className="text-xs text-gray-500 space-y-1">
                <p>Версия {getAppVersion()}</p>
              </div>
            </div>
          )}
        </div>
      )}
      {captureBuiltinLog && <DebugLogPanel open={showDebugLog} onClose={() => setShowDebugLog(false)} />}
    </div>
  )
}
