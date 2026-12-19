import { getBootstrapHash, type VpnConfigPayload } from './vkConfig'
import { pushLog } from './debugLog'
import {
  attachVkCredLaunchParams,
  escalateVkCredSession,
  getEffectiveVkCredStrategy,
  resetVkCredSessionEscalate,
  vkCredStrategyLabel,
} from './vkCredStore'
import { SessionTrace } from './sessionTrace'
import { buildLocalBootstrapConfig, listBootstrapPeers } from './bootstrapVpnConfig'
import { applyBootstrapWorkerCount } from './hashChannelHelper'
import { getDnsOverrideServers } from './dnsPreset'
import { authStrings as s } from './authStrings'
import { waitVpnReady } from './vpnReady'
import { enableTunnelApi, clearTunnelApiBase, setBootstrapApiRouting } from './tunnelApi'
import { syncLoginDataViaTunnel } from './syncBootstrapData'
import api, { getDeviceFingerprint } from './api'
import axios from 'axios'

const PRE_LOGIN_FP_KEY = 'silent_pre_login_fp'
const BOOTSTRAP_SESSION_MS = 2 * 60 * 1000

export function getPreLoginFingerprint(): string {
  let fp = localStorage.getItem(PRE_LOGIN_FP_KEY)
  if (!fp) {
    fp = crypto.randomUUID()
    localStorage.setItem(PRE_LOGIN_FP_KEY, fp)
  }
  return fp
}

function applyBootstrapHash(config: VpnConfigPayload, bootHash: string): VpnConfigPayload {
  const hashes = (config.vk_hashes || []).filter(Boolean)
  if (hashes.length > 0) return config
  if (bootHash) return { ...config, vk_hashes: [bootHash] }
  return config
}

export async function fetchBootstrapConfig(): Promise<VpnConfigPayload | null> {
  const boot = getBootstrapHash()
  if (!boot) return null
  const fp = getPreLoginFingerprint()
  pushLog('Bootstrap', `local config hash=${boot.slice(0, 12)}… (без public HTTPS)`)
  return applyBootstrapHash(buildLocalBootstrapConfig(boot, fp), boot)
}

let connectBootstrapHeld = false
let bootstrapActive = false
let bootstrapExpired = false
let bootstrapTimeoutTimer: ReturnType<typeof setInterval> | null = null
let bootstrapSessionDeadline = 0
let statusListener: ((msg: string) => void) | null = null
let lastBootstrapWgAddress: string | null = null
let bootstrapEnsureGeneration = 0
let paymentBootstrapHeld = false
let paymentTimer: ReturnType<typeof setTimeout> | null = null

export function setBootstrapStatusListener(fn: ((msg: string) => void) | null) {
  statusListener = fn
}

function notifyStatus(msg: string) {
  statusListener?.(msg)
}

function cancelBootstrapSessionTimeout() {
  if (bootstrapTimeoutTimer) {
    clearInterval(bootstrapTimeoutTimer)
    bootstrapTimeoutTimer = null
  }
}

function startBootstrapSessionTimeout(forceNewDeadline = false) {
  const now = Date.now()
  if (forceNewDeadline || bootstrapSessionDeadline <= now) {
    bootstrapSessionDeadline = now + BOOTSTRAP_SESSION_MS
  }
  if (bootstrapTimeoutTimer) return
  const tick = () => {
    if (!bootstrapActive) {
      cancelBootstrapSessionTimeout()
      return
    }
    const leftSec = Math.floor((bootstrapSessionDeadline - Date.now()) / 1000)
    if (leftSec <= 0) {
      void expireBootstrapSession()
      return
    }
    const mm = Math.floor(leftSec / 60)
    const ss = leftSec % 60
    notifyStatus(
      `Канал готов. Осталось ${mm}:${String(ss).padStart(2, '0')} — войдите или зарегистрируйтесь`,
    )
  }
  tick()
  bootstrapTimeoutTimer = setInterval(tick, 1000)
}

function resetBootstrapDeadline() {
  cancelBootstrapSessionTimeout()
  bootstrapSessionDeadline = 0
}

async function expireBootstrapSession() {
  if (!bootstrapActive && !bootstrapExpired) return
  bootstrapEnsureGeneration += 1
  pushLog('Bootstrap', `session expired (${BOOTSTRAP_SESSION_MS / 1000}s)`)
  resetBootstrapDeadline()
  bootstrapActive = false
  connectBootstrapHeld = false
  bootstrapExpired = true
  setBootstrapApiRouting(false)
  clearTunnelApiBase()
  await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
  notifyStatus(s.bootstrapExpired)
}

export function isBootstrapVpnActive(): boolean {
  return bootstrapActive
}

export function isBootstrapExpired(): boolean {
  return bootstrapExpired
}

/** Перед login/register — API только через WG (10.66.66.1), не публичный URL. */
export function ensureBootstrapTunnelApi(): boolean {
  if (!bootstrapActive) return false
  enableTunnelApi()
  return true
}

/** Продолжить отсчёт с того же дедлайна (шаг 2 → шаг 1). */
export function refreshBootstrapSessionTimer(): void {
  if (!bootstrapActive) return
  cancelBootstrapSessionTimeout()
  startBootstrapSessionTimeout(false)
}

export function forceNewBootstrapSessionTimer(): void {
  if (!bootstrapActive) return
  cancelBootstrapSessionTimeout()
  startBootstrapSessionTimeout(true)
}

/** Остановить VPN перед полным закрытием приложения с экрана входа. */
export async function shutdownBootstrapBeforeExit(): Promise<void> {
  bootstrapEnsureGeneration += 1
  cancelBootstrapSessionTimeout()
  resetBootstrapDeadline()
  bootstrapActive = false
  connectBootstrapHeld = false
  setBootstrapApiRouting(false)
  clearTunnelApiBase()
  await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
}

async function consumeFloodEscalateFlag(): Promise<boolean> {
  try {
    const res = await (window as any).electronAPI?.consumeFloodEscalate?.()
    return !!res?.escalate
  } catch {
    return false
  }
}

/** Connect bootstrap VPN on login screen — reach backend before Silent login. */
export async function ensureBootstrapVpn(payment = false, leaseDeviceRef?: string): Promise<boolean> {
  if (bootstrapExpired) {
    pushLog('Bootstrap', 'session expired — re-bootstrap blocked')
    notifyStatus(s.bootstrapExpired)
    return false
  }
  const boot = getBootstrapHash()
  if (!boot) {
    pushLog('Bootstrap', 'no bootstrap hash', 'E')
    return false
  }
  const electron = (window as any).electronAPI
  if (!electron?.vpnConnect) {
    pushLog('Bootstrap', 'electronAPI.vpnConnect missing', 'E')
    return false
  }

  if (bootstrapActive) {
    pushLog('Bootstrap', 'already active')
    refreshBootstrapSessionTimer()
    return true
  }

  pushLog('Bootstrap', 'ensureBootstrapVpn start')
  const runId = ++bootstrapEnsureGeneration

  // Bootstrap всегда VK/WDTT — варианты обхода только после входа (основной VPN).
  SessionTrace.enter('Bootstrap.ensureVpn')
  const config = await fetchBootstrapConfig()
  if (!config?.vk_hashes?.length) {
    pushLog('Bootstrap', 'Нет VK-хеша для bootstrap', 'E')
    notifyStatus('Нет VK-хеша для bootstrap')
    return false
  }

  const peers = listBootstrapPeers()
  for (let peerIndex = 0; peerIndex < peers.length; peerIndex++) {
    if (runId !== bootstrapEnsureGeneration) return false
    const peer = peers[peerIndex]
    resetVkCredSessionEscalate()
    await electron.consumeFloodEscalate?.().catch(() => null)

    // vkcalls → (flood/timeout) → auto captcha → manual. Молчащий API — следующая сота, не капча.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (runId !== bootstrapEnsureGeneration) return false

      const bootCfg = attachVkCredLaunchParams(applyBootstrapWorkerCount(
        { ...config, ...(leaseDeviceRef ? { device_id: leaseDeviceRef } : {}) }, boot,
      ))
      const dnsServers = leaseDeviceRef ? undefined : getDnsOverrideServers()
      const bootWithDns = dnsServers
        ? { ...bootCfg, dns_override: dnsServers, wg_dns: dnsServers, server_ip: peer.ip, server_port: peer.port, payment_bootstrap: payment }
        : { ...bootCfg, server_ip: peer.ip, server_port: peer.port, payment_bootstrap: payment }
      const modeLabel = bootWithDns.vkAuthMode === 'vk-account' ? 'VK CALL' : 'VK Teams'
      pushLog(
        'Bootstrap',
        `vpnConnect n=${bootWithDns.stream_count} hashes=${bootWithDns.vk_hashes?.length ?? 0} vk=${bootWithDns.vkAuthMode} peer=${peer.ip}`,
      )
      notifyStatus(
        attempt === 0
          ? 'Подключение канала…'
          : `Запасной режим: ${modeLabel}…`,
      )

      const res = await electron.vpnConnect(bootWithDns).catch((error: Error) => ({
        error: error?.message || 'Не удалось запустить временный VPN',
      }))
      if (runId !== bootstrapEnsureGeneration || res?.cancelled) return false
      if (res?.error) {
        pushLog('Bootstrap', `vpnConnect error: ${res.error}`, 'E')
        await consumeFloodEscalateFlag()
        if (escalateVkCredSession()) {
          pushLog('Bootstrap', `escalate → ${vkCredStrategyLabel(getEffectiveVkCredStrategy())}`)
          await electron.vpnDisconnect?.({ fast: true })
          continue
        }
        void electron.vpnConnectionDiagnostics?.().catch(() => null)
        notifyStatus(res.error)
        return false
      }

      bootstrapActive = true
      bootstrapExpired = false

      const ok = await waitVpnReady(90_000, bootWithDns.stream_count ?? 9, true, bootWithDns.vkAuthMode)
      if (runId !== bootstrapEnsureGeneration || !bootstrapActive) {
        return false
      }
      if (ok === true) {
        enableTunnelApi()
        setBootstrapApiRouting(true)
        const lastPeer = peerIndex === peers.length - 1
        let apiOk = true
        if ((payment || !lastPeer) && electron.tunnelApiProbe) {
          const probe = await electron.tunnelApiProbe().catch(() => ({ ok: false }))
          apiOk = !!probe?.ok
        }
        if (runId !== bootstrapEnsureGeneration || !bootstrapActive) return false
        if (apiOk) {
          pushLog('Bootstrap', 'VPN ready')
          lastBootstrapWgAddress = bootWithDns.assigned_ip || null
          cancelBootstrapSessionTimeout()
          if (!payment) startBootstrapSessionTimeout(true)
          SessionTrace.mark('Bootstrap.tunnelReady')
          return true
        }
        pushLog('Bootstrap', `API через ${peer.ip} молчит, следующая сота`, 'W')
        bootstrapActive = false
        setBootstrapApiRouting(false)
        clearTunnelApiBase()
        await electron.vpnDisconnect?.({ fast: true })
        await waitUntilTunnelDown()
        break
      }

      pushLog('Bootstrap', 'VPN timeout', 'E')
      bootstrapActive = false
      setBootstrapApiRouting(false)
      clearTunnelApiBase()
      await electron.vpnDisconnect?.({ fast: true })

      if (escalateVkCredSession()) {
        pushLog(
          'Bootstrap',
          `${ok === 'flood' ? 'flood' : 'timeout'} escalate → ${vkCredStrategyLabel(getEffectiveVkCredStrategy())}`,
        )
        continue
      }
      break
    }
  }

  void electron.vpnConnectionDiagnostics?.().catch(() => null)
  notifyStatus(s.bootstrapFail)
  return false
}

/** Восстановление конфига на главном экране: локальный VK-канал без public API. */
export async function ensureConnectBootstrapVpn(): Promise<boolean> {
  connectBootstrapHeld = true
  bootstrapExpired = false
  try {
    return await ensureBootstrapVpn()
  } catch (error) {
    pushLog('Bootstrap', `config recovery failed: ${String(error)}`, 'W')
    return false
  }
}

/** Включая запуск: очистка login-bootstrap не должна прервать восстановление. */
export function isConnectBootstrapActive(): boolean {
  return connectBootstrapHeld
}

/** Профиль и хеши через tunnel (вызывать до disconnect bootstrap). */
export async function prefetchLoginDataViaBootstrap(): Promise<boolean> {
  const { profile, hashesOk } = await syncLoginDataViaTunnel()
  pushLog('Bootstrap', `prefetch profile=${!!profile} hashes=${hashesOk}`)
  return !!profile || hashesOk
}

/** Сброс флагов bootstrap без остановки основного VPN. */
export function resetBootstrapRendererState(): void {
  bootstrapEnsureGeneration += 1
  resetBootstrapDeadline()
  bootstrapActive = false
  bootstrapExpired = false
  connectBootstrapHeld = false
  paymentBootstrapHeld = false
  lastBootstrapWgAddress = null
  setBootstrapApiRouting(false)
  clearTunnelApiBase()
}

export async function restartBootstrapAfterVk(): Promise<boolean> {
  bootstrapEnsureGeneration += 1
  bootstrapActive = false
  bootstrapExpired = false
  return ensureBootstrapVpn()
}

/** Ждёт, пока старый туннель реально снят. Иначе новый стартует поверх и API бьёт в мёртвый 10.66.66.1. */
export async function waitUntilTunnelDown(timeoutMs = 8000): Promise<void> {
  const electron = (window as any).electronAPI
  const started = Date.now()
  for (;;) {
    const state = await electron?.vpnIsReady?.().catch(() => null)
    if (!state?.ready && !state?.bootstrap) return
    if (Date.now() - started >= timeoutMs) {
      pushLog('VPN', 'старый туннель ещё не снят', 'W')
      return
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }
}

export async function disconnectBootstrapVpn(): Promise<void> {
  bootstrapEnsureGeneration += 1
  cancelBootstrapSessionTimeout()
  if (paymentTimer) clearTimeout(paymentTimer)
  paymentTimer = null
  bootstrapActive = false
  connectBootstrapHeld = false
  paymentBootstrapHeld = false
  setBootstrapApiRouting(false)
  clearTunnelApiBase()
  await (window as any).electronAPI?.vpnDisconnect?.({ fast: true })
}

export function isPaymentBootstrapActive(): boolean {
  return paymentBootstrapHeld && bootstrapActive
}

async function requestPaymentLease(): Promise<{ device_ref?: string; remaining_seconds?: number } | null> {
  try {
    const response = await api.post('/api/payments/vpn-lease', {
      device_fingerprint: getDeviceFingerprint(), resume_only: false,
    }, { timeout: 4_000 })
    const lease = response.data
    if (!lease?.device_ref?.startsWith('boot:pay:') || !(lease.remaining_seconds > 0 && lease.remaining_seconds <= 120)) {
      throw new Error('Сервер не подтвердил доступ к оплате')
    }
    return lease
  } catch (error) {
    if (axios.isAxiosError(error)) {
      if (error.response?.status === 404) return {}
      if (!error.response) return null
    }
    throw error
  }
}

export async function ensurePaymentBootstrapVpn(): Promise<boolean> {
  if (isPaymentBootstrapActive()) return true
  if (bootstrapActive && !paymentBootstrapHeld) {
    await disconnectBootstrapVpn()
    await waitUntilTunnelDown()
  }
  let deadline = Date.now() + BOOTSTRAP_SESSION_MS
  const arm = () => {
    if (paymentTimer) clearTimeout(paymentTimer)
    paymentTimer = setTimeout(() => { void stopPaymentBootstrapVpn().catch(() => null) },
      Math.max(0, deadline - Date.now()))
  }
  const connect = async (leaseDeviceRef?: string) => {
    if (Date.now() >= deadline) return false
    paymentBootstrapHeld = true
    bootstrapExpired = false
    arm()
    return ensureBootstrapVpn(true, leaseDeviceRef)
  }
  try {
    // The public API can be unreachable when the main VPN is off. Bring up
    // the guest channel first and request the payment lease through its API.
    if (!await connect()) {
      await stopPaymentBootstrapVpn()
      return false
    }
    const lease = await requestPaymentLease()
    if (lease === null || !isPaymentBootstrapActive() || Date.now() >= deadline) {
      await stopPaymentBootstrapVpn()
      return false
    }
    if (lease.device_ref) {
      deadline = Math.min(deadline, Date.now() + (lease.remaining_seconds ?? 120) * 1000)
      await disconnectBootstrapVpn()
      await waitUntilTunnelDown()
      if (!await connect(lease.device_ref)) {
        await stopPaymentBootstrapVpn()
        return false
      }
    }
    return true
  } catch (error) {
    await stopPaymentBootstrapVpn().catch(() => null)
    throw error
  }
}

export async function stopPaymentBootstrapVpn(): Promise<void> {
  if (!paymentBootstrapHeld && !bootstrapActive) return
  paymentBootstrapHeld = false
  await disconnectBootstrapVpn()
}
