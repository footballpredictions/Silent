const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, clipboard } = require('electron')
const path = require('path')
const fs = require('fs')
const { spawn, execFile } = require('child_process')
const execFileAsync = require('util').promisify(execFile)
const dns = require('dns')
const https = require('https')
const http = require('http')
const httpAgent = new http.Agent({ keepAlive: false })
const httpsAgent = new https.Agent({ keepAlive: false })

// Self-signed сервер — как на Android (TrustAllCerts)
app.commandLine.appendSwitch('ignore-certificate-errors')
const {
  stopWireGuardTunnel,
  waitForWdttProxy,
  waitForUdpPortFree,
  waitForTunnelDown,
  isProcessElevated,
  isTunnelUpAsync,
  isServiceRunningAsync,
  buildWgConfigFromApi,
  applyWireGuardConfig: applyNativeWireGuardConfig,
  addServerBypassRoutes,
  removeHostBypassRoutes,
  capturePhysicalGateway,
  normalizeWgConfText,
  tunnelKeysMatch,
  waitWgStopIdle,
  beginWgApply,
  probeTunnelGateway,
  probeTunnelHttp,
  resolveWgMtu,
} = require('./vpn/wireguard')
const { TunnelDataWatch, readTunnelCounters } = require('./vpn/tunnelDataWatch')
const { solveVkCaptcha, cancelCaptchaSolve } = require('./vk/captchaWebView')
const { resolveVkExcludeIps, warmVkExcludeIps, invalidateVkExcludeCache } = require('./vpn/vkNetworkExcludes')
const {
  publicFailoverBases,
  publicFailoverAttemptTimeoutMs,
  publicBasesSkippingHive,
  isHivePublicBase,
  shouldLogPublicHopFail,
  isSlowPublicHop,
} = require('./vpn/apiFailover')
const {
  RELEASES_JSON_URL,
  FETCH_TIMEOUT_MS: GITHUB_OTA_TIMEOUT_MS,
  parseGithubOta,
  supportInstallerUrl,
  otaDownloadCandidates,
} = require('./vpn/otaGithubDiscovery')
const {
  cellIpsFromUrls,
  bootstrapPeers,
  chooseBootstrapPeer,
  HIVE_IP: BOOTSTRAP_HIVE_IP,
} = require('./vpn/bootstrapOverlay')
const { HIVE_PUBLIC_IP, collectTunnelBypassIps } = require('./vpn/bypassTargets')
const {
  resolveAdminPanelUrl,
  isPaymentBrowserUrl,
  bypassWithoutHiveIfCell,
  peerIsHive,
  syncAdminNipHosts,
  HIVE_IP: ADMIN_HIVE_IP,
} = require('./vpn/adminPanel')
const buildFlags = require('./buildFlags')
const { verifyWdttIntegrity, softTamperHints } = require('./integrity')
const { otaPlatform, wdttBinaryName, killOrphanWdttCmd } = require('./otaPlatform')
const { effectiveConnectWorkers, accountBootWorkers, WORKERS_PER_GROUP } = require('./workerLimits')
const workerProgress = require('./workerProgress').createWorkerProgress()
const { getWindowsConnectionHints } = require('./vpn/connectionDiagnostics')
const {
  beginOlcrtcSession,
  stopOlcrtcSession,
  isOlcrtcSessionActive,
  isOlcrtcAlive,
  setOlcrtcSessionDeadHandler,
} = require('./vpn/olcrtcSession')
const {
  beginOlcrtc2Session,
  stopOlcrtc2Session,
  isOlcrtc2SessionActive,
  isOlcrtc2Alive,
  setOlcrtc2SessionDeadHandler,
  olcrtc2ApiViaSocks,
} = require('./vpn/olcrtc2Session')

function bypassFamilyOf(config) {
  return String(config?.bypassFamily || config?.bypass_family || '').toLowerCase()
}
function wantOlcrtcFamily(config) {
  const f = bypassFamilyOf(config)
  return f === 'olcrtc' || f === 'olcrtc2'
}
function wantOlcrtc2Family(config) {
  return bypassFamilyOf(config) === 'olcrtc2'
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

const isDev = process.env.NODE_ENV === 'development'
const isDebugBuild = !!buildFlags.DEBUG_BUILD || process.env.DEBUG_BUILD === '1' || !app.isPackaged
const captureBuiltinLog = true
const WIN_WIDTH = 265
const WIN_HEIGHT = 606

let mainWindow = null
let tray = null
let isQuitting = false
let wdttProcess = null
let wgApplied = false
/** true пока applyWireGuardConfig в полёте — читает vpn-is-ready (module scope). */
let wgInstallInFlight = false
/** Debug: активен путь olcrtc (не WDTT/WG). */
let vpnOlcrtcMode = false
let pendingVkDeepLink = null
let pendingRefDeepLink = null
let pendingPaymentDeepLink = false
let vpnSessionActive = false
let connectStartedAtMs = 0
let pausedForNetwork = false
let transportSwitching = false
let lastVpnConnectConfig = null
let activeWorkerCount = 0
let lastStatsLogToUiAt = 0
let sessionTargetWorkers = 63
let sessionDnsOverride = null
let tunnelReadySent = false
let wdttStartedAtMs = 0
let networkMonitor = null
let wdttRelaunchTimer = null
let vpnConnectInFlight = false
/** Растёт на каждый connect/disconnect — отменяет устаревший vpn-connect. */
let vpnConnectSeq = 0
let tunnelReadyPollTimer = null
let vpnBootstrapMode = false
let wgCredPhase = false
let expectedCredGroups = 1
let credGroupsResolved = 0
let fullTunnelUpgradeTimer = null
let wgFullTunnelUpgradeInFlight = false
/** После subnet→full reinstall маршруты мигают ~несколько секунд (EACCES/ECONNABORTED). */
let wgRouteSettleUntil = 0
let wdttGeneration = 0
let wdttReplacing = false
let captchaSession = 0
let captchaInProgress = false
let captchaQueue = []
let captchaQueueDrainRunning = false
/** После капчи не спамить public HTTPS пока WG/bypass не устаканятся. */
let apiQuietUntil = 0
/** GETCONF во время капчи — поднять WG сразу после CAPTCHA_RESULT. */
let pendingWgAfterCaptcha = false
/** Выставляется внутри vpnConnect → requestApplyFromFile. */
let requestApplyWgAfterCaptcha = null
/** Flood control (VK error 9) — renderer каскад vkcalls→auto→manual. */
let vkFloodEscalatePending = false
/** Сота: 10.66.66.1:8000 часто ECONNREFUSED — дальше сразу public. */
let tunnelApiDown = false
let tunnelApiRetryAfter = 0

function noteVkFloodFromLog(line) {
  const m = String(line || '').toLowerCase()
  // Протухший anonym token — не flood/captcha. При живых воркерах тоже не эскалируем.
  if (m.includes('anonym_token.outdated') || m.includes('stale anonym token')) return
  if (wgApplied && activeWorkerCount >= WORKERS_PER_GROUP) return
  if (
    m.includes('legacy_escalate_captcha') ||
    m.includes('flood_escalate_captcha') ||
    m.includes('flood control') ||
    m.includes('kind=flood')
  ) {
    vkFloodEscalatePending = true
  }
}

function consumeVkFloodEscalate() {
  const escalate = vkFloodEscalatePending
  vkFloodEscalatePending = false
  return { escalate }
}

function shouldLogTunnelApiFallback() {
  return !(captchaInProgress || Date.now() < apiQuietUntil || Date.now() < wgRouteSettleUntil)
}

function isTunnelApiRefused(err) {
  const msg = String(err?.message || err || '')
  return /ECONNREFUSED/i.test(msg)
}

const SERVER_IP_FALLBACK = HIVE_PUBLIC_IP
let sessionExcludeIPs = []
let bypassRefreshTimer = null

function normalizeServerIp(raw) {
  const s = String(raw || '').trim()
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return s
  return SERVER_IP_FALLBACK
}

const { createNetworkMonitor } = require('./vpn/networkRecovery')
const { createSessionTrace } = require('./sessionTrace')
const { parseLibclientLine } = require('./libclientLogParser')
const { parseHashFailureFromLine, resetCaptchaHits } = require('./hashFailureFromLog')

const ZERO_WORKERS_RELAUNCH_MS = 90_000
let sessionVkHashes = []
const groupHashPrefix = new Map()
let zeroWorkersSinceMs = 0
let zeroWorkersWatchdogTimer = null
let tunnelDataWatch = null
let tunnelDataTimer = null
let tunnelDataCheckRunning = false

function resolveAssetPath(relativePath) {
  const rel = relativePath.replace(/^[/\\]+/, '')
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, rel)]
    : [path.join(__dirname, '../../', rel), path.join(process.resourcesPath, rel)]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return candidates[0]
}

let sessionTrace = null
function trace() {
  if (!sessionTrace) sessionTrace = createSessionTrace(sendDebugLog)
  return sessionTrace
}

const instanceLockSleep = new Int32Array(new SharedArrayBuffer(4))

function takeSingleInstanceLock() {
  if (app.requestSingleInstanceLock()) return true
  // Лаунчер убивает прошлый процесс и сразу стартует новый. Замок ещё держится
  // секунду — без ожидания этот запуск молча выходит, окно появляется со второго раза.
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    Atomics.wait(instanceLockSleep, 0, 0, 200)
    if (app.requestSingleInstanceLock()) return true
  }
  return false
}

if (!takeSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_, argv) => {
    if (isQuitting) return
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    const url = argv.find(a => typeof a === 'string' && a.startsWith('silentvpn://'))
    if (url) handleDeepLink(url)
  })
}

function handleDeepLink(url) {
  if (!url || typeof url !== 'string' || !url.startsWith('silentvpn://')) return
  try {
    const u = new URL(url)
    if (u.hostname === 'vk-linked') {
      const boot = u.searchParams.get('boot') || ''
      const vkRaw = u.searchParams.get('vk')
      const vk = vkRaw ? parseInt(vkRaw, 10) : null
      const payload = { boot, vk: Number.isFinite(vk) ? vk : null }
      if (mainWindow && !mainWindow.isDestroyed()) {
        const send = () => {
          mainWindow.webContents.send('vk-deep-link', payload)
          mainWindow.show()
          mainWindow.focus()
        }
        if (mainWindow.webContents.isLoading()) {
          pendingVkDeepLink = payload
        } else {
          send()
        }
      } else {
        pendingVkDeepLink = payload
      }
      return
    }
    if (u.hostname === 'ref') {
      const code = (u.searchParams.get('code') || '').trim()
      if (!code) return
      const payload = { code }
      if (mainWindow && !mainWindow.isDestroyed()) {
        const send = () => {
          mainWindow.webContents.send('ref-deep-link', payload)
          mainWindow.show()
          mainWindow.focus()
        }
        if (mainWindow.webContents.isLoading()) {
          pendingRefDeepLink = payload
        } else {
          send()
        }
      } else {
        pendingRefDeepLink = payload
      }
      return
    }
    if (u.hostname === 'payment') {
      const send = () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('payment-deep-link')
          mainWindow.show()
          mainWindow.focus()
        }
      }
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
        send()
      } else {
        pendingPaymentDeepLink = true
      }
    }
  } catch {}
}

if (process.platform === 'win32') {
  const launchUrl = process.argv.find(a => typeof a === 'string' && a.startsWith('silentvpn://'))
  if (launchUrl) handleDeepLink(launchUrl)
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  handleDeepLink(url)
})

function createWindow() {
  mainWindow = new BrowserWindow({
    width: WIN_WIDTH,
    height: WIN_HEIGHT,
    minWidth: WIN_WIDTH,
    minHeight: WIN_HEIGHT,
    maxWidth: WIN_WIDTH,
    maxHeight: WIN_HEIGHT,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    icon: resolveAssetPath('assets/icon.png'),
    title: 'Silent VPN',
    // Не показывать пустое окно, пока renderer не готов (белый экран).
    show: false,
  })

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.focus()
    }
  })
  // Fallback: если ready-to-show завис — всё равно показать.
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show()
    }
  }, 2500)

  if (!app.isPackaged && process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:3001')
  } else {
    mainWindow.loadFile(path.join(__dirname, '../../dist/renderer/index.html'))
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show()
      mainWindow.focus()
    }
    if (pendingVkDeepLink) {
      mainWindow.webContents.send('vk-deep-link', pendingVkDeepLink)
      pendingVkDeepLink = null
      mainWindow.show()
      mainWindow.focus()
    }
    if (pendingRefDeepLink) {
      mainWindow.webContents.send('ref-deep-link', pendingRefDeepLink)
      pendingRefDeepLink = null
      mainWindow.show()
      mainWindow.focus()
    }
    if (pendingPaymentDeepLink) {
      mainWindow.webContents.send('payment-deep-link')
      pendingPaymentDeepLink = false
      mainWindow.show()
      mainWindow.focus()
    }
  })
  mainWindow.on('close', (e) => {
    if (!isQuitting && tray) {
      e.preventDefault()
      mainWindow.hide()
    }
  })
}

function createTray() {
  let icon = nativeImage.createFromPath(resolveAssetPath('assets/tray.png'))
  if (icon.isEmpty()) icon = nativeImage.createFromPath(resolveAssetPath('assets/icon.png'))
  if (icon.isEmpty()) {
    console.error('[Tray] иконка не найдена (assets/tray.png)')
    return
  }
  icon = icon.resize({ width: 16, height: 16 })
  tray = new Tray(icon)
  tray.setToolTip('Silent VPN')
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Открыть Silent VPN', click: () => { mainWindow.show(); mainWindow.focus() } },
    { type: 'separator' },
    { label: 'Выход', click: () => quitAppFully() },
  ])
  tray.setContextMenu(contextMenu)
  tray.on('click', () => {
    if (mainWindow.isVisible()) mainWindow.hide()
    else { mainWindow.show(); mainWindow.focus() }
  })
}

function sendDebugLog(payload) {
  if (!captureBuiltinLog) return
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('debug-log', payload)
  }
}

/** Батч IPC логов: при наборе 36 воркеров иначе десятки send/сек → «Не отвечает». */
const WDTT_LOG_FLUSH_MS = 120
let wdttLogPending = new Map()
let wdttLogFlushTimer = null

function flushWdttLogBatch() {
  wdttLogFlushTimer = null
  if (!wdttLogPending.size) return
  if (!mainWindow || mainWindow.isDestroyed()) {
    wdttLogPending.clear()
    return
  }
  const batch = Array.from(wdttLogPending.values())
  wdttLogPending.clear()
  mainWindow.webContents.send('wdtt-log-batch', batch)
}

function sendWdttLog(entry) {
  if (!captureBuiltinLog || !entry?.key) return
  const prev = wdttLogPending.get(entry.key)
  if (prev) {
    wdttLogPending.set(entry.key, {
      ...entry,
      _hits: (prev._hits || 1) + 1,
    })
  } else {
    wdttLogPending.set(entry.key, { ...entry, _hits: 1 })
  }
  if (entry.isError) {
    if (wdttLogFlushTimer) {
      clearTimeout(wdttLogFlushTimer)
      wdttLogFlushTimer = null
    }
    flushWdttLogBatch()
    return
  }
  if (!wdttLogFlushTimer) {
    wdttLogFlushTimer = setTimeout(flushWdttLogBatch, WDTT_LOG_FLUSH_MS)
  }
}

function sendHashFailureReport(payload) {
  if (!payload?.hash || mainWindow?.isDestroyed()) return
  mainWindow.webContents.send('hash-failure', payload)
}

function resetHashFailureSessionState() {
  sessionVkHashes = []
  groupHashPrefix.clear()
  resetCaptchaHits()
  zeroWorkersSinceMs = 0
  if (zeroWorkersWatchdogTimer) {
    clearInterval(zeroWorkersWatchdogTimer)
    zeroWorkersWatchdogTimer = null
  }
  stopTunnelDataWatch()
}

function hashFailureCtx() {
  return {
    sessionVkHashes,
    groupHashPrefix,
    tunnelReady: wgApplied && tunnelReadySent,
  }
}

function maybeReportHashFailureFromLine(line) {
  const failure = parseHashFailureFromLine(line, hashFailureCtx())
  if (failure) sendHashFailureReport(failure)
}

function stopTunnelDataWatch() {
  if (tunnelDataTimer) {
    clearInterval(tunnelDataTimer)
    tunnelDataTimer = null
  }
  tunnelDataWatch = null
  tunnelDataCheckRunning = false
}

function restartStalledDataPath() {
  if (!vpnSessionActive || !lastVpnConnectConfig || vpnBootstrapMode || vpnOlcrtcMode) return
  if (captchaInProgress || transportSwitching) return
  sendLog('[VPN] туннель молчит при живой сети — перезапуск канала')
  transportSwitching = true
  const proc = wdttProcess
  wdttProcess = null
  activeWorkerCount = 0
  if (proc) {
    try { proc.kill() } catch { /* процесс уже ушёл */ }
  }
  scheduleWdttRelaunch(800)
}

function startTunnelDataWatch() {
  stopTunnelDataWatch()
  if (vpnBootstrapMode || vpnOlcrtcMode) return
  tunnelDataWatch = new TunnelDataWatch()
  const startedAt = Date.now()
  tunnelDataTimer = setInterval(() => {
    if (tunnelDataCheckRunning) return
    if (!vpnSessionActive || !wgApplied || !tunnelReadySent || transportSwitching || captchaInProgress) return
    if (vpnBootstrapMode || pausedForNetwork) return
    if (Date.now() - Math.max(startedAt, wdttStartedAtMs || 0) < 30_000) return
    tunnelDataCheckRunning = true
    void (async () => {
      try {
        const { hasUnderlyingInternet } = require('./vpn/networkRecovery')
        if (!hasUnderlyingInternet()) {
          tunnelDataWatch.reset()
          return
        }
        const sample = await readTunnelCounters()
        if (!sample || !tunnelDataWatch) return
        const now = Date.now()
        if (!tunnelDataWatch.observe(sample, now)) return
        tunnelDataWatch.attempted(now)
        const baseline = sample.received
        for (let attempt = 0; attempt < 2; attempt++) {
          const reachable = await probeTunnelHttp(4000)
          const after = await readTunnelCounters()
          if (reachable || (after && after.received > baseline)) return
          if (attempt === 0) await sleep(2000)
        }
        if (!vpnSessionActive || transportSwitching || captchaInProgress || pausedForNetwork) return
        if (!hasUnderlyingInternet()) return
        restartStalledDataPath()
      } finally {
        tunnelDataCheckRunning = false
      }
    })()
  }, 5000)
}

function startZeroWorkersWatchdog() {
  startTunnelDataWatch()
  if (zeroWorkersWatchdogTimer) clearInterval(zeroWorkersWatchdogTimer)
  zeroWorkersSinceMs = 0
  zeroWorkersWatchdogTimer = setInterval(() => {
    if (!vpnSessionActive || !wgApplied || !tunnelReadySent || transportSwitching) {
      zeroWorkersSinceMs = 0
      return
    }
    if (!isWdttAlive()) return
    if (activeWorkerCount > 0) {
      zeroWorkersSinceMs = 0
      return
    }
    const now = Date.now()
    if (!zeroWorkersSinceMs) zeroWorkersSinceMs = now
    else if (now - zeroWorkersSinceMs >= ZERO_WORKERS_RELAUNCH_MS) {
      if (wgApplied && isWdttAlive()) {
        zeroWorkersSinceMs = now
        sendLog('[VPN] 0 воркеров, WG жив — не рвём VPN')
        return
      }
      zeroWorkersSinceMs = 0
      const hash = sessionVkHashes[0]
      if (hash && hash.length >= 6) {
        sendHashFailureReport({
          hash,
          errorType: 'no_connections',
          message: '0 active workers for 90s',
        })
      }
      sendLog('[VPN] 0 активных воркеров 90с — перезапуск wdtt…')
      transportSwitching = true
      scheduleWdttRelaunch(800)
    }
  }, 5000)
}

let mainFileLogPath = null
let mainFileLogReady = false

function resolveMainFileLogPath() {
  if (mainFileLogPath) return mainFileLogPath
  try {
    if (process.env.SILENT_VPN_FILE_LOG) {
      mainFileLogPath = String(process.env.SILENT_VPN_FILE_LOG).trim()
    } else if (process.platform === 'darwin') {
      // Desktop под TCC: .app из Applications туда писать не может (append молча падал)
      const dir = path.join(require('os').homedir(), 'Library', 'Logs', 'Silent VPN')
      fs.mkdirSync(dir, { recursive: true })
      mainFileLogPath = path.join(dir, 'SilentVPN-main.log')
    } else if (app?.isReady?.()) {
      // Desktop — чтобы mac-test-cycle / пользователь сразу видели файл
      const desk = app.getPath('desktop')
      mainFileLogPath = path.join(desk, 'SilentVPN-main.log')
    } else {
      mainFileLogPath = path.join(require('os').tmpdir(), 'SilentVPN-main.log')
    }
  } catch {
    mainFileLogPath = path.join(require('os').tmpdir(), 'SilentVPN-main.log')
  }
  return mainFileLogPath
}

/** Диагностика debug-сборки: stderr и файл; в релизе запись отключена. */
function mirrorMainLog(line) {
  if (!buildFlags.DEBUG_BUILD) return
  const s = String(line || '').trim()
  if (!s) return
  try {
    console.error(s)
  } catch { /* ignore */ }
  try {
    const p = resolveMainFileLogPath()
    if (!mainFileLogReady) {
      mainFileLogReady = true
      try {
        if (fs.statSync(p).size > 5 * 1024 * 1024) fs.renameSync(p, `${p}.old`)
      } catch { /* нет файла */ }
      fs.appendFileSync(p, `\n=== Silent VPN main ${new Date().toISOString()} pid=${process.pid} ===\n`, 'utf8')
    }
    fs.appendFileSync(p, s + '\n', 'utf8')
  } catch { /* ignore */ }
}

function sendLog(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed) return

  noteVkFloodFromLog(trimmed)

  // TURN IP из WDTT → /32 мимо туннеля. Иначе полный маршрут заворачивает
  // relay обратно в wg-turn: Ютуб висит, 10.66.66.1 отвечает Tunnel API timeout.
  if (/\bTURN\s+\d|\bturns?:|turn_server\.urls/i.test(trimmed)) {
    try {
      const mod = process.platform === 'darwin'
        ? require('./vpn/wireguardDarwin')
        : process.platform === 'linux'
          ? require('./vpn/wireguardLinux')
          : require('./vpn/wireguard')
      if (typeof mod.noteTurnEndpointFromLog === 'function') {
        mod.noteTurnEndpointFromLog(trimmed, sendLog)
      }
    } catch { /* ignore */ }
  }

  // Сначала [WG]/[VPN]/… — иначе parseLibclientLine глотает *fail*/*timeout*
  // (probe FAIL) и SilentVPN-main.log остаётся без диагноза (лог 08:42).
  if (/^\[WG\]|^\[VPN\]|^\[API\]|^\[Workers\]|^\[Update\]|^\[olcrtc|^\[sing-box|^\[КАПЧА\]|^\[Sites\]|^\[Apps\]/.test(trimmed)) {
    mirrorMainLog(trimmed)
    // Wintun can warn while renaming a stale foreign adapter and still create
    // our interface successfully. Native startup failure is reported separately.
    const recoveredAdapterRename = /^\[Sites\].*Failed to set foreign adapter name.*Code 0x00000490/i.test(trimmed)
    const isError =
      !trimmed.startsWith('[Workers]') && !recoveredAdapterRename && (/^\[API\].*не выполнен:|\[olcrtc2?:err\]|FATAL|критич/i.test(trimmed) ||
      (/error|ошиб|таймаут|timeout|site-router:.*failed/i.test(trimmed) &&
        !/operation not permitted|unreachable network|Failed to send packet|prefetch 498|soft-miss|exit/i.test(
          trimmed,
        )))
    let tag = 'VPN'
    if (trimmed.startsWith('[WG]')) tag = 'WireGuard'
    else if (trimmed.startsWith('[API]')) tag = 'API'
    else if (trimmed.startsWith('[Workers]')) tag = 'Workers'
    else if (trimmed.startsWith('[Sites]')) tag = 'Sites'
    else if (trimmed.startsWith('[Apps]')) tag = 'Apps'
    else if (trimmed.startsWith('[КАПЧА]')) tag = 'Captcha'
    else if (trimmed.startsWith('[olcrtc')) tag = 'olcrtc'
    else if (trimmed.startsWith('[sing-box')) tag = 'sing-box'
    sendWdttLog({
      key: tag === 'Workers' ? 'workers_progress' : `sys_${tag}_${trimmed.slice(0, 36).replace(/\d+/g, '#')}`,
      message: trimmed,
      priority: isError ? 99 : 2,
      isError,
    })
    return
  }

  const parsed = parseLibclientLine(trimmed)
  if (parsed) {
    sendWdttLog(parsed)
    return
  }

  // parseLibclientLine → null: ретраи / DTLS flood / WRAP — не слать в UI
  if (/\[ВОРКЕР #|\[СЕССИЯ #|WRAP_AUTH_TIMEOUT|\[DTLS\]|Рукопожатие|Соединение установлено|\[READY\]/i.test(trimmed)) return

  // Сильный шум из VK Auth (десятки строк/сек) забивает IPC и фризит UI.
  if (/\[VK Auth\]\s+(Trying credentials|Failed with|Both VK credentials failed|Success with)/i.test(trimmed)) {
    return
  }

  if (
    /\[КЛИЕНТ\]|\[LAN\]|\[STREAM|\[ГРУППА|\[VK Auth\]|FATAL|GETCONF|CAPTCHA|ошибка|error|timeout|зарегистрирован/i.test(trimmed)
  ) {
    mirrorMainLog(trimmed)
    const isError = /error|ошиб|fail|timeout|FATAL|FLOOD_ESCALATE/i.test(trimmed)
    const noTs = trimmed.replace(/^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+/, '')
    const stream = noTs.match(/\[STREAM\s+(\d+)\]/)
    const keyCore = (stream ? `stream${stream[1]}_` : '') + noTs.slice(0, 48)
    sendWdttLog({
      key: `raw_${keyCore.replace(/\d+/g, '#')}`,
      message: trimmed,
      priority: isError ? 99 : 2,
      isError,
    })
  }
}

function clearFullTunnelUpgradeTimer() {
  if (fullTunnelUpgradeTimer) {
    clearTimeout(fullTunnelUpgradeTimer)
    fullTunnelUpgradeTimer = null
  }
}

function quitAppFully() {
  if (isQuitting) return
  isQuitting = true
  vpnConnectSeq += 1
  try {
    if (tray && !tray.isDestroyed()) {
      tray.destroy()
      tray = null
    }
  } catch { /* ignore */ }
  try {
    cleanupVpn()
  } catch { /* ignore */ }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.removeAllListeners('close')
      mainWindow.destroy()
    }
  } catch { /* ignore */ }
  const pending = vpnCleanupPromise || Promise.resolve()
  Promise.race([pending.catch(() => {}), new Promise(resolve => setTimeout(resolve, 10000))]).finally(() => {
    try { app.exit(0) } catch { app.quit() }
  })
}

function cleanupVpn() {
  if (vpnCleanupPromise) return vpnCleanupPromise
  const { clearActiveExcludedExePaths } = require('./apps/vpnAppExclusions')
  const { clearSiteBypass } = require('./apps/siteBypass')
  const routeStops = [clearActiveExcludedExePaths(sendLog), clearSiteBypass(sendLog)]
  clearTelegramWarmupTimers()
  telegramWarmupMinWorkersDone = false
  resetHashFailureSessionState()
  const skipBootstrapRoutes = vpnBootstrapMode
  vpnBootstrapMode = false
  vpnOlcrtcMode = false
  const bypassStops = [stopOlcrtcSession(sendLog), stopOlcrtc2Session(sendLog)]
  wgCredPhase = false
  expectedCredGroups = 1
  credGroupsResolved = 0
  wgFullTunnelUpgradeInFlight = false
  wgRouteSettleUntil = 0
  clearFullTunnelUpgradeTimer()
  vpnSessionActive = false
  pausedForNetwork = false
  transportSwitching = false
  tunnelApiDown = false
  lastVpnConnectConfig = null
  activeWorkerCount = 0
  if (wdttRelaunchTimer) {
    clearTimeout(wdttRelaunchTimer)
    wdttRelaunchTimer = null
  }
  networkMonitor?.stop()
  networkMonitor = null
  cancelCaptchaSolve()
  captchaInProgress = false
  captchaQueue = []
  captchaQueueDrainRunning = false
  if (wdttProcess) {
    try { wdttProcess.kill() } catch {}
    wdttProcess = null
  }
  const excludeIPs = [...sessionExcludeIPs]
  const pendingApplies = [...wireGuardApplies]
  const tunnelStop = (async () => {
    await vpnStartupRecovery
    if (pendingApplies.length && process.platform === 'win32') {
      await require('./vpn/browserRouter').stop()
    }
    await Promise.allSettled(pendingApplies)
    await stopWireGuardTunnel(isDev, __dirname, sendLog, excludeIPs, { skipRoutes: skipBootstrapRoutes })
  })()
  const hostsClear = Promise.resolve().then(() => syncAdminNipHosts(false, sendLog)).catch(() => false)
  vpnCleanupPromise = Promise.allSettled([tunnelStop, hostsClear, ...routeStops, ...bypassStops]).then(results => {
    const failed = results.find(result => result.status === 'rejected')
    if (failed) sendLog(`[VPN] Остановка: ${failed.reason?.message || failed.reason}`, 'E')
  }).finally(() => { vpnCleanupPromise = null })
  clearBypassRefresh()
  wgApplied = false
  wgInstallInFlight = false
  tunnelReadySent = false
  clearTunnelReadyPoll()
  try {
    russianServices.configure(app.getPath('userData')).tunnelStopped()
    notifyRussianServices()
  } catch { /* russianServices may not be ready during early quit */ }
  return vpnCleanupPromise
}

let vpnCleanupPromise = null
let vpnStartupRecovery = Promise.resolve()
const wireGuardApplies = new Set()

async function applyWireGuardConfig(...args) {
  const applying = applyNativeWireGuardConfig(...args)
  wireGuardApplies.add(applying)
  try {
    return await applying
  } finally {
    wireGuardApplies.delete(applying)
  }
}

function isWdttAlive() {
  if (!wdttProcess) return false
  try {
    return wdttProcess.exitCode === null && !wdttProcess.killed
  } catch {
    return false
  }
}

const TRANSPORT_RESTART_GRACE_MS = 90_000

function isTransportHealthy() {
  if (vpnOlcrtcMode) {
    return (
      (isOlcrtcSessionActive() && isOlcrtcAlive()) ||
      (isOlcrtc2SessionActive() && isOlcrtc2Alive())
    )
  }
  // WG + процесс живы; воркеры могут мигать (VK flood) — не считаем туннель мёртвым.
  return wgApplied && isWdttAlive()
}

/** olcrtc peer умер → снять sing-box/флаги и сказать UI «выкл», иначе меню блокирует VK. */
function onOlcrtcFamilyDead({ code, reason }) {
  if (!vpnOlcrtcMode) return
  sendLog(`[olcrtc] peer dead code=${code} → UI disconnect`)
  if (!vpnSessionActive) return
  vpnOlcrtcMode = false
  vpnSessionActive = false
  tunnelReadySent = false
  activeWorkerCount = 0
  lastVpnConnectConfig = null
  void cleanupVpn()
  if (mainWindow && !mainWindow.isDestroyed()) {
    // Отдельно от ручного vpn-disconnect: UI сбросит sticky и подтянет новый room.
    mainWindow.webContents.send('olcrtc-room-dead', {
      code: code ?? 1,
      reason: reason || 'peer dead',
    })
    mainWindow.webContents.send('vpn-stopped', code ?? 1)
  }
}
setOlcrtcSessionDeadHandler(onOlcrtcFamilyDead)
setOlcrtc2SessionDeadHandler(onOlcrtcFamilyDead)

function clearTunnelReadyPoll() {
  if (tunnelReadyPollTimer) {
    clearInterval(tunnelReadyPollTimer)
    tunnelReadyPollTimer = null
  }
}

function scheduleTunnelReadyPoll(sendLogFn) {
  clearTunnelReadyPoll()
  let attempts = 0
  tunnelReadyPollTimer = setInterval(() => {
    attempts += 1
    ensureVpnReadyEvent(sendLogFn)
    if (tunnelReadySent || attempts >= 120) clearTunnelReadyPoll()
  }, 500)
}

/** Legacy: full после N воркеров (сейчас main сразу full после GETCONF). */
const FULL_TUNNEL_TARGET_CAP = 9

const FALLBACK_BACKEND_IP = SERVER_IP_FALLBACK

/**
 * IP вне WG через host-route bypass (не через AllowedIPs-split):
 * peer + VK API/login/TURN — иначе WDTT auth идёт в туннель / kill-switch.
 * Публичный IP Улья — только если он и есть peer (слот «Сервер 1»).
 */
async function collectExcludeIPs(config) {
  let vkIps = []
  try {
    vkIps = await resolveVkExcludeIps()
  } catch { /* DNS fail — остаётся peer */ }
  return collectTunnelBypassIps({ serverIp: config?.server_ip, vkIps })
}

function clearBypassRefresh() {
  if (bypassRefreshTimer) {
    clearInterval(bypassRefreshTimer)
    bypassRefreshTimer = null
  }
}

function scheduleBypassRefresh(sendLogFn) {
  clearBypassRefresh()
  const intervalMs = (process.platform === 'linux' || process.platform === 'darwin') ? 30_000 : 90_000
  bypassRefreshTimer = setInterval(() => {
    if (!wgApplied || vpnBootstrapMode) return
    void addServerBypassRoutes(sessionExcludeIPs, () => {})
    if (process.platform === 'linux' || process.platform === 'darwin') {
      try {
        const mod = process.platform === 'darwin'
          ? require('./vpn/wireguardDarwin')
          : require('./vpn/wireguardLinux')
        void mod.refreshTunnelGuards(() => {})
      } catch { /* ignore */ }
    }
  }, intervalMs)
}

function minCredGroupsForFullTunnel(total) {
  return Math.min(3, Math.max(1, total))
}

function fullTunnelTargetWorkers() {
  if (vpnBootstrapMode) return 1
  const target = Math.max(1, sessionTargetWorkers || 1)
  if (target <= WORKERS_PER_GROUP) return target
  return Math.min(target, FULL_TUNNEL_TARGET_CAP)
}

function minWorkersForTunnelReady(isBootstrap = false) {
  if (isBootstrap || vpnBootstrapMode) return 1
  // UI «Подключено» после WG + 1 воркер (как Android); full tunnel ≥27 — в фоне.
  return 1
}

function isVpnReadyForUi() {
  if (!vpnSessionActive) return false
  if (tunnelReadySent) return true
  if (vpnOlcrtcMode) {
    // olcrtc2 (Телемост/WB) и legacy olcrtc v1 — оба валидны.
    return (
      (isOlcrtc2SessionActive() && isOlcrtc2Alive()) ||
      (isOlcrtcSessionActive() && isOlcrtcAlive())
    )
  }
  // WG + ≥1 воркер: api-early без GETCONF давал «Подключено» при мёртвом 10.66.66.1
  return wgApplied && activeWorkerCount >= 1 && isWdttAlive()
}

async function stopWdttForReplace(sendLogFn, reason = 'replace') {
  const proc = wdttProcess
  if (!proc) return
  wdttReplacing = true
  sendLogFn?.(`[VPN] остановка wdtt (${reason})…`)
  wdttProcess = null
  try {
    proc.kill()
  } catch { /* ignore */ }
  await waitForUdpPortFree('127.0.0.1', 9000, 10_000, sendLogFn)
  await sleep(400)
  wdttReplacing = false
}

function ensureVpnReadyEvent(sendLogFn) {
  if (tunnelReadySent || !isVpnReadyForUi()) return
  tunnelReadySent = true
  clearTunnelReadyPoll()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vpn-ready', { ok: true, bootstrap: vpnBootstrapMode })
  }
  if (vpnOlcrtcMode) {
    sendLogFn?.('[VPN] tunnel ready (olcrtc SOCKS + TUN)')
  } else {
    sendLogFn?.(`[VPN] tunnel ready (WG + ${activeWorkerCount}/${sessionTargetWorkers} workers)`)
  }
  // Telegram Desktop: не греть DC при 1 воркере — SYN часто мёртвый, клиент кэширует «нет сети».
  if (!vpnBootstrapMode && !vpnOlcrtcMode) {
    maybeWarmupTelegram(sendLogFn, { logDefer: true })
    scheduleTelegramWarmupRetries(sendLogFn)
  }
  if (!vpnBootstrapMode) void syncRussianPolicyDelivery({ forceRefresh: true })
}

let telegramWarmupTimers = []
let telegramWarmupMinWorkersDone = false

function clearTelegramWarmupTimers() {
  for (const t of telegramWarmupTimers) clearTimeout(t)
  telegramWarmupTimers = []
}

function maybeWarmupTelegram(sendLogFn, opts = {}) {
  if (!vpnSessionActive || vpnBootstrapMode || vpnOlcrtcMode) return
  if (telegramWarmupMinWorkersDone) return
  if (activeWorkerCount < WORKERS_PER_GROUP) {
    if (opts.logDefer) {
      sendLogFn?.(`[Apps] warmup Telegram отложен (workers=${activeWorkerCount}<${WORKERS_PER_GROUP})`)
    }
    return
  }
  telegramWarmupMinWorkersDone = true
  void warmupTelegramTcp(sendLogFn)
}

function scheduleTelegramWarmupRetries(sendLogFn) {
  clearTelegramWarmupTimers()
  // Первый ready часто при 1 воркере; Desktop TG поднимается, когда рамп уже идёт.
  for (const ms of [4000, 8000, 20000, 35000]) {
    telegramWarmupTimers.push(setTimeout(() => {
      if (!vpnSessionActive || vpnBootstrapMode) return
      maybeWarmupTelegram(sendLogFn)
    }, ms))
  }
}

/** TCP/DNS к DC + CDN Telegram — превью и media чувствительнее файлов. */
function warmupTelegramTcp(sendLogFn) {
  const net = require('net')
  const dns = require('dns')
  const targets = [
    // DC1–5 (типичные egress для desktop TG)
    { host: '149.154.175.50', port: 443 },
    { host: '149.154.175.100', port: 443 },
    { host: '149.154.167.51', port: 443 },
    { host: '149.154.167.91', port: 443 },
    { host: '149.154.167.40', port: 443 },
    { host: '149.154.165.92', port: 443 },
    { host: '91.108.56.165', port: 443 },
    { host: '91.108.56.100', port: 443 },
    { host: '91.108.4.134', port: 443 },
    { host: '91.108.8.68', port: 443 },
    // MTProto часто 5222 (превью/медиа), не только 443
    { host: '149.154.167.51', port: 5222 },
    { host: '149.154.167.91', port: 5222 },
    { host: '149.154.175.50', port: 5222 },
    { host: '91.108.56.165', port: 5222 },
    { host: '91.108.56.100', port: 5222 },
    { host: 'api.telegram.org', port: 443 },
  ]
  sendLogFn?.(`[Apps] warmup Telegram DC/CDN (TCP, workers=${activeWorkerCount})…`)
  for (const t of targets) {
    try {
      const sock = net.connect({ host: t.host, port: t.port, family: 4 }, () => {
        try { sock.destroy() } catch { /* ignore */ }
      })
      sock.setTimeout(5000, () => {
        try { sock.destroy() } catch { /* ignore */ }
      })
      sock.on('error', () => {})
    } catch { /* ignore */ }
  }
  const names = [
    'api.telegram.org',
    'telegram.org',
    'core.telegram.org',
    'cdn1.telegram.org',
    'cdn2.telegram.org',
    'cdn3.telegram.org',
    'cdn4.telegram.org',
    'venus.web.telegram.org',
    'flora.web.telegram.org',
  ]
  for (const name of names) {
    try { dns.lookup(name, { family: 4 }, () => {}) } catch { /* ignore */ }
  }
}

function pauseWdtt(reason) {
  if (vpnOlcrtcMode) return
  if (!vpnSessionActive || !wgApplied || pausedForNetwork) return
  sendLog(`[VPN] ${reason} — pause wdtt (WG остаётся)`)
  pausedForNetwork = true
  transportSwitching = true
  if (wdttProcess) {
    try { wdttProcess.kill() } catch {}
    wdttProcess = null
  }
  activeWorkerCount = 0
}

function restoreTransport(reason) {
  if (!vpnSessionActive || !lastVpnConnectConfig || vpnOlcrtcMode) return
  const { hasUnderlyingInternet } = require('./vpn/networkRecovery')
  if (!hasUnderlyingInternet()) return
  if (isTransportHealthy()) {
    pausedForNetwork = false
    return
  }
  sendLog(`[VPN] Восстановление транспорта (${reason}), workers=${activeWorkerCount}`)
  pausedForNetwork = false
  scheduleWdttRelaunch(800)
}

function scheduleWdttRelaunch(delayMs = 800) {
  if (!vpnSessionActive || !lastVpnConnectConfig || vpnOlcrtcMode) return
  if (wdttProcess && isWdttAlive()) return
  if (wdttRelaunchTimer) clearTimeout(wdttRelaunchTimer)
  wdttRelaunchTimer = setTimeout(() => {
    wdttRelaunchTimer = null
    if (!vpnSessionActive || wdttProcess || !lastVpnConnectConfig || vpnOlcrtcMode) return
    transportSwitching = true
    sendLog('[VPN] Перезапуск wdtt-client…')
    trace().mark('Main.wdttRelaunch')
    beginWdttSession(lastVpnConnectConfig, { switching: true }).catch(e => {
      sendLog('[VPN] relaunch failed: ' + (e.message || e))
    })
  }, delayMs)
}

function startNetworkMonitor() {
  const state = {
    get connectStartedAtMs() { return connectStartedAtMs },
    get wgApplied() { return wgApplied },
    get vpnSessionActive() { return vpnSessionActive },
    get pausedForNetwork() { return pausedForNetwork },
    set pausedForNetwork(v) { pausedForNetwork = v },
    get activeWorkerCount() { return activeWorkerCount },
    get wdttStartedAtMs() { return wdttStartedAtMs },
  }
  networkMonitor?.stop()
  networkMonitor = createNetworkMonitor(state, {
    pauseWdtt,
    restoreTransport,
    isTransportHealthy,
  })
  networkMonitor.start()
}

async function cleanupVpnAsync() {
  await cleanupVpn()
  return waitForTunnelDown(15000, sendLog)
}

async function fastDisconnectVpn() {
  // cleanupVpn гасит wdtt и стартует stopWireGuardTunnel в фоне.
  // Не ждём uninstall/sc — иначе тумблер «мёртвый» 10–20с.
  cleanupVpn()
}

function writeCaptchaResult(session, result) {
  if (session !== captchaSession) return
  const proc = wdttProcess
  if (!proc || !proc.stdin || proc.killed) return
  try {
    proc.stdin.write(`CAPTCHA_RESULT|${result}\n`)
    proc.stdin.write('') // flush hint
  } catch (e) {
    sendLog(`[КАПЧА] не удалось отправить результат: ${e.message || e}`)
  }
}

function scheduleCaptchaSolve(lineTrim) {
  captchaInProgress = true
  captchaQueue.push(lineTrim)
  void drainCaptchaQueue()
}

async function drainCaptchaQueue() {
  if (captchaQueueDrainRunning) return
  captchaQueueDrainRunning = true
  try {
    while (captchaQueue.length > 0) {
      const lineTrim = captchaQueue.shift()
      await runCaptchaSolve(lineTrim)
    }
  } finally {
    captchaQueueDrainRunning = false
    captchaInProgress = false
    apiQuietUntil = Date.now() + 10_000
    if (pendingWgAfterCaptcha) {
      pendingWgAfterCaptcha = false
      sendLog('[WG] капча готова — поднимаем туннель')
      if (typeof requestApplyWgAfterCaptcha === 'function') {
        requestApplyWgAfterCaptcha()
      }
    } else if (wgApplied) {
      void ensurePublicApiBypass(sendLog)
    }
  }
}

async function runCaptchaSolve(lineTrim) {
  const parts = lineTrim.split('|')
  if (parts.length < 3) return
  const mode = (parts[1] || 'auto').toLowerCase()
  const redirectUri = parts[2] || ''
  if (!redirectUri) return

  captchaInProgress = true
  const session = ++captchaSession
  const { normalizeCaptchaRedirectUri } = require('./vk/captchaRedirectUri')
  const uriForLog = normalizeCaptchaRedirectUri(redirectUri)
  sendLog(`[КАПЧА] ${mode === 'manual' ? 'ручное окно' : 'авто'} (${uriForLog.slice(0, 48)}…)`)

  let token = ''
  try {
    // Manual only: лёгкий bypass refresh (не блокируем auto DNS-ожиданием).
    if (mode === 'manual' && wgApplied && !vpnBootstrapMode) {
      try {
        invalidateVkExcludeCache()
        const vkIps = await resolveVkExcludeIps()
        sessionExcludeIPs = [...new Set([...(sessionExcludeIPs || []), ...vkIps])]
        await capturePhysicalGateway(sendLog)
        await addServerBypassRoutes(sessionExcludeIPs, sendLog)
      } catch { /* ignore */ }
    }
    token = await solveVkCaptcha(redirectUri, mode)
    if (session !== captchaSession) return
    sendLog('[КАПЧА] Решена ✓')
    writeCaptchaResult(session, token)
  } catch (e) {
    if (session !== captchaSession) return
    const msg = e?.message || String(e)
    if (msg === 'slider_detected' && mode !== 'manual') {
      try {
        token = await solveVkCaptcha(redirectUri, 'manual')
        if (session !== captchaSession) return
        sendLog('[КАПЧА] Решена вручную ✓')
        writeCaptchaResult(session, token)
        return
      } catch (e2) {
        writeCaptchaResult(session, `error:${e2?.message || e2}`)
        sendLog(`[КАПЧА] ${e2?.message || e2}`)
        return
      }
    }
    writeCaptchaResult(session, `error:${msg}`)
    sendLog(`[КАПЧА] ${msg}`)
  }
}

function wdttExePath() {
  const name = wdttBinaryName()
  if (isDev) {
    if (process.platform === 'linux') {
      return path.join(__dirname, '../../resources/linux', name)
    }
    if (process.platform === 'darwin') {
      return path.join(__dirname, '../../resources/mac', name)
    }
    return path.join(__dirname, '../../resources', name)
  }
  return path.join(process.resourcesPath, name)
}

ipcMain.handle('list-installed-apps', async () => {
  try {
    const { scanInstalledApps } = require('./apps/listInstalledApps')
    const apps = await scanInstalledApps()
    const withIcon = apps.filter(a => a.icon).length
    sendLog(`[Apps] ярлыки: ${apps.length}, иконок: ${withIcon}`)
    return apps
  } catch (e) {
    sendLog(`[Apps] ошибка списка: ${e?.message || e}`)
    return []
  }
})

ipcMain.handle('save-app-exclusions', (_, payload) => {
  try {
    if (russianModeChanging || russianServices.enabled()) return { ok: false, detail: 'Включён приоритет российских сервисов' }
    const { saveExclusionsState, defaultStatePath } = require('./apps/exclusionsState')
    const { applyAppExclusionsForSession, clearActiveExcludedExePaths } = require('./apps/vpnAppExclusions')
    const filePath = defaultStatePath(app.getPath('userData'))
    const selectedIds = Array.isArray(payload?.selectedIds) ? payload.selectedIds : []
    const appsList = Array.isArray(payload?.apps) ? payload.apps : []
    const whitelist = !!payload?.whitelist
    const blacklistAppIds = Array.isArray(payload?.blacklistAppIds) ? payload.blacklistAppIds : undefined
    const whitelistAppIds = Array.isArray(payload?.whitelistAppIds) ? payload.whitelistAppIds : undefined
    const saved = saveExclusionsState({
      filePath,
      selectedIds,
      apps: appsList,
      whitelist,
      blacklistAppIds,
      whitelistAppIds,
    })
    sendLog(`[Apps] сохранены исключения (${whitelist ? 'БС' : 'ЧС'}): ${saved.exePaths.length} exe`)
    // VPN уже поднят — сразу перезапустить bypass-монитор
    if (wgApplied && !vpnBootstrapMode) {
      if (saved.exePaths.length) {
        applyAppExclusionsForSession(saved.exePaths, sendLog)
      } else {
        void clearActiveExcludedExePaths(sendLog)
      }
    }
    return { ok: true, exePaths: saved.exePaths, whitelist }
  } catch (e) {
    sendLog(`[Apps] save exclusions: ${e?.message || e}`)
    return { ok: false, exePaths: [] }
  }
})

ipcMain.handle('get-app-exclusions', () => {
  const { loadExclusionsState, defaultStatePath } = require('./apps/exclusionsState')
  return loadExclusionsState(defaultStatePath(app.getPath('userData')))
})

const russianServices = require('./apps/russianServices')
let russianModeChanging = false
let russianRefreshTimer = null
function notifyRussianServices() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const store = russianServices.configure(app.getPath('userData'))
  mainWindow.webContents.send('russian-services-changed', {
    enabled: store.enabled(),
    supported: russianServices.supported(),
    delivery: store.deliveryStatus(),
  })
}
async function syncRussianPolicyDelivery({ forceRefresh = false } = {}) {
  if (!russianServices.supported() || russianModeChanging) return
  const store = russianServices.configure(app.getPath('userData'))
  if (!store.enabled()) {
    notifyRussianServices()
    return
  }
  if (!wgApplied || vpnBootstrapMode) {
    store.tunnelStopped()
    notifyRussianServices()
    return
  }
  if (forceRefresh || store.deliveryStatus() !== 'received') store.beginRefresh()
  notifyRussianServices()
  await store.refresh()
  if (!store.enabled() || !wgApplied || vpnBootstrapMode || russianModeChanging) return
  try {
    await require('./vpn/browserRouter').updatePolicy(prepareBrowserRoutingPolicy())
    store.markApplied()
    if (store.deliveryStatus() !== 'received') store.markFailed()
  } catch (error) {
    store.markFailed()
    sendLog(`[RU] обновление политики: ${error.message}`)
  }
  notifyRussianServices()
}
function startRussianPolicyRefresh() {
  if (russianRefreshTimer) return
  russianRefreshTimer = setInterval(() => {
    void syncRussianPolicyDelivery({ forceRefresh: true })
  }, 300000)
  russianRefreshTimer.unref?.()
}
ipcMain.handle('get-russian-services', () => {
  const store = russianServices.configure(app.getPath('userData'))
  return {
    enabled: store.enabled(),
    supported: russianServices.supported(),
    delivery: store.deliveryStatus(),
  }
})
ipcMain.handle('set-russian-services', async (_, enabled) => {
  if (!russianServices.supported()) return { ok: false, detail: 'Режим не поддерживается на этой платформе' }
  if (typeof enabled !== 'boolean' || russianModeChanging) return { ok: false, detail: 'Дождитесь применения режима' }
  const store = russianServices.configure(app.getPath('userData'))
  const previous = store.enabled()
  russianModeChanging = true
  try {
    store.setEnabled(enabled)
    notifyRussianServices()
    if (wgApplied && !vpnBootstrapMode) {
      const router = require('./vpn/browserRouter')
      const sites = require('./apps/siteBypass')
      const apps = require('./apps/vpnAppExclusions')
      await sites.clearSiteBypass(sendLog)
      if (enabled) {
        store.beginRefresh()
        notifyRussianServices()
        await store.refresh()
      }
      await router.updatePolicy(prepareBrowserRoutingPolicy())
      if (enabled) {
        store.markApplied()
        if (store.deliveryStatus() !== 'received') store.markFailed()
      }
      if (!enabled) {
        const { loadExclusionsState, defaultStatePath } = require('./apps/exclusionsState')
        apps.applyAppExclusionsForSession(loadExclusionsState(defaultStatePath(app.getPath('userData'))).exePaths, sendLog)
        await sites.applySiteBypassFromFile(sites.defaultSiteBypassPath(app.getPath('userData')), sendLog, {
          dnsServers: String(sessionDnsOverride || lastVpnConnectConfig?.wg_dns || '1.1.1.1,1.0.0.1,77.88.8.8').split(/[,\s]+/).filter(Boolean),
        })
      }
    }
    notifyRussianServices()
    return { ok: true, enabled, delivery: store.deliveryStatus() }
  } catch (error) {
    try {
      store.setEnabled(previous)
      if (wgApplied && !vpnBootstrapMode) await require('./vpn/browserRouter').updatePolicy(prepareBrowserRoutingPolicy())
    } catch (rollback) { sendLog(`[RU] откат режима: ${rollback.message}`) }
    notifyRussianServices()
    return { ok: false, enabled: store.enabled(), delivery: store.deliveryStatus(), detail: error.message }
  } finally { russianModeChanging = false }
})

function prepareBrowserRoutingPolicy() {
  const russian = russianServices.configure(app.getPath('userData')).snapshot()
  const { getActiveExcludedExePaths } = require('./apps/vpnAppExclusions')
  if (russian.enabled) return { whitelist: false, targets: [], domains: [], pendingDNS: false, excluded: getActiveExcludedExePaths(), russian }

  const { loadSiteBypassState, defaultSiteBypassPath, initialBrowserPolicy } = require('./apps/siteBypass')
  const state = loadSiteBypassState(defaultSiteBypassPath(app.getPath('userData')))
  // DNS may be unreachable until this tunnel exists. Start with literal IP rules
  // and domains; post-start DNS observation/snapshot fills the domain addresses.
  return { ...initialBrowserPolicy(state.rules, state.whitelist), excluded: getActiveExcludedExePaths(), russian }
}

require('./vpn/browserRouter').setFailureHandler(() => {
  if (!vpnSessionActive || vpnBootstrapMode) return
  sendLog('[Sites] Маршрутизатор завершился; VPN отключается', 'E')
  mainWindow?.webContents.send('vpn-error', 'VPN остановлен: ошибка маршрутизатора. Подключитесь повторно.')
  cleanupVpn()
})

ipcMain.handle('save-site-bypass', async (_, payload) => {
  try {
    if (russianModeChanging || russianServices.enabled()) return { ok: false, detail: 'Включён приоритет российских сервисов' }
    const {
      saveSiteBypassState,
      loadSiteBypassState,
      defaultSiteBypassPath,
      applySiteBypass,
      parseRules,
    } = require('./apps/siteBypass')
    const filePath = defaultSiteBypassPath(app.getPath('userData'))
    const current = loadSiteBypassState(filePath)
    const whitelist = typeof payload?.whitelist === 'boolean'
      ? payload.whitelist : current.whitelist
    const rules = Array.isArray(payload?.rules) ? parseRules(payload.rules.join('\n'))
      : whitelist ? current.whitelistRules : current.blacklistRules
    if (wgApplied && !vpnBootstrapMode) {
      const result = await applySiteBypass(rules, sendLog, {
        whitelist,
        dnsServers: String(sessionDnsOverride || lastVpnConnectConfig?.wg_dns || '1.1.1.1,1.0.0.1,77.88.8.8').split(/[,\s]+/).filter(Boolean),
      })
      return result.ok ? { ...result, state: saveSiteBypassState(filePath, rules, whitelist) } : result
    }
    const state = saveSiteBypassState(filePath, rules, whitelist)
    return { ok: true, targets: [], unresolved: [], deferred: true, state }
  } catch (e) {
    sendLog(`[Sites] save: ${e?.message || e}`)
    return { ok: false, targets: [], unresolved: [] }
  }
})

ipcMain.handle('get-site-bypass', () => {
  const { loadSiteBypassState, defaultSiteBypassPath } = require('./apps/siteBypass')
  return loadSiteBypassState(defaultSiteBypassPath(app.getPath('userData')))
})

ipcMain.handle('warmup-telegram-path', async () => {
  maybeWarmupTelegram(sendLog)
  return true
})

ipcMain.handle('window-minimize', () => mainWindow?.minimize())
ipcMain.handle('window-close', () => mainWindow?.hide())
ipcMain.handle('app-quit', () => {
  quitAppFully()
  return true
})
async function ensureNipIoBypassRoutes(sendLogFn = sendLog) {
  if (!wgApplied || vpnBootstrapMode) return
  const ips = new Set(sessionExcludeIPs || [])
  const list = [...ips]
  sessionExcludeIPs = list
  await capturePhysicalGateway(sendLogFn)
  await addServerBypassRoutes(sessionExcludeIPs, sendLogFn)
  await sleep(400)
}

/**
 * Перед public HTTPS (fallback с туннеля / браузер): маршрут к VPS мимо WG.
 * Без этого full-tunnel + hairpin → ETIMEDOUT на nip.io и на 89.125.188.100:443.
 * Не дёргать bypass чаще раза в 3с — иначе гонка маршрутов.
 */
let lastPublicBypassAt = 0
async function ensurePublicApiBypass(sendLogFn = sendLog, options = {}) {
  if (!wgApplied || vpnBootstrapMode) return
  const now = Date.now()
  if (!options.force && now - lastPublicBypassAt < 3000) return
  lastPublicBypassAt = now
  try {
    // Соты и Улей. Без /32 их IP уходит в full tunnel после снятия bypass.
    const cellApiIps = ['87.58.213.193', '78.17.74.27', SERVER_IP_FALLBACK].filter(Boolean)
    sessionExcludeIPs = [...new Set([...(sessionExcludeIPs || []), ...cellApiIps])]
    await ensureNipIoBypassRoutes(sendLogFn)
  } catch (e) {
    sendLogFn?.(`[API] public bypass: ${e?.message || e}`)
  }
}

function resolve4WithTimeout(host, ms = 2000) {
  return Promise.race([
    dns.promises.resolve4(host),
    new Promise((_, reject) => setTimeout(() => reject(new Error('dns timeout')), ms)),
  ])
}

/** Bank browser handoffs use the physical routes. The RollyPay checkout stays on WireGuard. */
async function ensurePaymentBypassRoutes(url, sendLogFn = sendLog) {
  if (!wgApplied || (vpnBootstrapMode && !lastVpnConnectConfig?.payment_bootstrap)) return
  if (!isPaymentBrowserUrl(url)) return
  const hosts = new Set()
  try {
    const u = new URL(String(url || ''))
    if (u.hostname && u.hostname !== 'pay.rollypay.io') hosts.add(u.hostname)
  } catch { /* ignore */ }
  hosts.add('yoomoney.ru')
  hosts.add('money.yandex.ru')
  hosts.add('sberbank.ru')
  hosts.add('online.sberbank.ru')
  hosts.add('securepayments.sberbank.ru')
  hosts.add('3dsec.sberbank.ru')
  hosts.add('acs.sberbank.ru')
  hosts.add('id.sber.ru')
  hosts.add('sberid.ru')
  hosts.add('tbank-online.com')
  hosts.add('www.tbank-online.com')
  const extra = []
  await Promise.all([...hosts].map(async (host) => {
    try {
      const ips = await resolve4WithTimeout(host, 2000)
      for (const ip of ips) {
        if (ip && !sessionExcludeIPs.includes(ip) && !extra.includes(ip)) extra.push(ip)
      }
    } catch {
      /* DNS fail/timeout — всё равно откроем браузер */
    }
  }))
  try {
    await capturePhysicalGateway(sendLogFn)
    await addServerBypassRoutes([...sessionExcludeIPs, ...extra], sendLogFn)
    sessionExcludeIPs = [...new Set([...(sessionExcludeIPs || []), ...extra])]
    await sleep(300)
  } catch (e) {
    sendLogFn('[payment-bypass] ' + (e && e.message ? e.message : e))
  }
}

ipcMain.handle('open-external', async (_, url) => {
  try {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      sendLog('[open-external] invalid url')
      return false
    }
    if (isPaymentBrowserUrl(url)) {
      await ensurePaymentBypassRoutes(url)
    }
    await shell.openExternal(url)
    return true
  } catch (e) {
    sendLog('[open-external] fail: ' + (e && e.message ? e.message : e))
    return false
  }
})
/**
 * Админка: nip.io через VPN на соте (как Android). С РФ :443 Улья без туннеля — ERR_CONNECTION_TIMED_OUT.
 * Слот Улья: публичный :443 в bypass ради WG UDP, поэтому только 10.66.66.1.
 */
ipcMain.handle('get-admin-panel-url', () => resolveAdminPanelUrl())
ipcMain.handle('open-admin-panel', async () => {
  const vpnOn = !!(vpnSessionActive || wgApplied) && !vpnBootstrapMode
  const peer = lastVpnConnectConfig?.server_ip || ''
  if (vpnOn && peer && peer !== HIVE_PUBLIC_IP) {
    const next = bypassWithoutHiveIfCell(sessionExcludeIPs, peer)
    if (next.length !== sessionExcludeIPs.length) {
      try {
        await removeHostBypassRoutes([HIVE_PUBLIC_IP], sendLog)
      } catch (e) {
        sendLog(`[Admin] remove hive bypass: ${e?.message || e}`)
      }
      sessionExcludeIPs = next
      try {
        await addServerBypassRoutes(sessionExcludeIPs, sendLog)
      } catch (e) {
        sendLog(`[Admin] restore bypass: ${e?.message || e}`)
      }
      sendLog('[Admin] Улей убран из bypass — nip.io идёт через VPN')
      await sleep(400)
    }
    await syncAdminNipHosts(false, sendLog)
  } else if (vpnOn && peer === HIVE_PUBLIC_IP) {
    await syncAdminNipHosts(true, sendLog)
    await sleep(200)
  }
  const url = resolveAdminPanelUrl()
  if (!vpnOn) {
    sendLog('[Admin] VPN выкл: nip.io:443 с РФ часто таймаут — включите VPN')
  }
  sendLog(`[Admin] ${url}`)
  await shell.openExternal(url)
  return url
})
ipcMain.handle('get-platform', () => process.platform)

ipcMain.handle('clipboard-write', (_, text) => {
  clipboard.writeText(String(text ?? ''))
  return true
})

ipcMain.handle('vk-account-logout', async () => {
  const { forgetVkAccount } = require('./vk/accountStore')
  const { signOutVkAccount } = require('./vk/oauth')
  forgetVkAccount(app.getPath('userData'))
  await signOutVkAccount()
  sendLog('[VK] CALL IN выключен, основной путь VK Teams')
  return true
})

ipcMain.handle('vk-account-saved', () => {
  const { loadVkAccount } = require('./vk/accountStore')
  const saved = loadVkAccount(app.getPath('userData'))
  if (!saved) return null
  return {
    access_token: saved.token,
    bootstrap_hash: saved.bootstrap,
    main_hashes: saved.main,
  }
})

ipcMain.handle('vk-account-login', async () => {
  const { runVkAccountLogin } = require('./vk/oauth')
  const { createAccountCallSet, resolveUserId } = require('./vk/calls')
  const { accessToken, userId } = await runVkAccountLogin()
  const calls = await createAccountCallSet(accessToken)
  const uid = userId > 0 ? userId : await resolveUserId(accessToken)
  const { saveVkAccount } = require('./vk/accountStore')
  saveVkAccount(app.getPath('userData'), { token: accessToken, hashes: calls.hashes })
  sendLog(`[VK] вход выполнен, звонков ${calls.hashes.length}`)
  return {
    access_token: accessToken,
    vk_user_id: uid,
    bootstrap_hash: calls.bootstrap,
    main_hashes: calls.main,
  }
})

let vkUserTokenRefreshUsed = false

async function refreshRejectedVkToken(config) {
  const { refreshStoredAccessToken } = require('./vk/oauth')
  const { loadVkAccount, saveVkAccount } = require('./vk/accountStore')
  const grant = await refreshStoredAccessToken()
  const token = String(grant.accessToken || '').trim()
  if (!token) throw new Error('токен не выдан')
  config.vk_access_token = token
  if (lastVpnConnectConfig) lastVpnConnectConfig.vk_access_token = token
  const saved = loadVkAccount(app.getPath('userData'))
  if (saved) saveVkAccount(app.getPath('userData'), { token, hashes: saved.hashes })
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vk-access-token', token)
  }
  sendLog('[VK] доступ обновлён из открытой сессии')
  await stopWdttForReplace(sendLog, 'vk-token')
  if (!vpnSessionActive || !lastVpnConnectConfig) return
  await beginWdttSession(lastVpnConnectConfig, { switching: true })
}

async function beginWdttSession(config, { switching = false } = {}) {
  if (!switching) vkUserTokenRefreshUsed = false
  const connectSeq = vpnConnectSeq
  vpnBootstrapMode = !!config.is_bootstrap
  if (vpnBootstrapMode) {
    const peers = bootstrapPeers({
      hiveIp: BOOTSTRAP_HIVE_IP,
      cellIps: cellIpsFromUrls([
        ...(standbyApiBases || []),
        'http://87.58.213.193:9100',
        'http://78.17.74.27:9100',
      ]),
    })
    const overlay = chooseBootstrapPeer(peers, config.server_ip)
    config.server_ip = overlay.ip
    config.server_port = overlay.port
    sendLog(`[VPN] bootstrap overlay ${overlay.ip}:${overlay.port}${overlay.isHive ? ' (hive)' : ' (cell)'}`)
  }
  config.server_ip = normalizeServerIp(config.server_ip)

  // Исключения приложений + сайты: план сессии (full VPN). Bootstrap — без user exclusions.
  try {
    const { getExcludedExePathsForVpn, defaultStatePath } = require('./apps/exclusionsState')
    const { setActiveExcludedExePaths, clearActiveExcludedExePaths } = require('./apps/vpnAppExclusions')
    const { clearSiteBypass } = require('./apps/siteBypass')
    if (config.is_bootstrap) {
      void Promise.all([clearActiveExcludedExePaths(), clearSiteBypass(sendLog)]).catch(error => {
        sendLog(`[Sites] Очистка правил: ${error?.message || error}`, 'W')
      })
    } else {
      const paths = getExcludedExePathsForVpn(defaultStatePath(app.getPath('userData')))
      setActiveExcludedExePaths(paths)
      if (paths.length) {
        sendLog(`[Apps] исключения: ${paths.length} exe — маршруты Steam/Roblox после туннеля, не на старте`)
      }
    }
  } catch (e) {
    sendLog(`[Apps] exclusions plan: ${e?.message || e}`)
  }

  const hashCount = (config.vk_hashes || []).filter(Boolean).length
  expectedCredGroups = Math.max(1, hashCount || 1)
  credGroupsResolved = 0
  wgFullTunnelUpgradeInFlight = false
  clearFullTunnelUpgradeTimer()
  // Main: один full install после GETCONF (без subnet→reinstall).
  // VK Auth идёт до WG — EACCES нет. Subnet-early + upgrade давали ~2× install.
  wgCredPhase = false
  const exePath = wdttExePath()
  if (!fs.existsSync(exePath)) {
    return { error: `${wdttBinaryName()} не найден: ${exePath}` }
  }
  const integrity = verifyWdttIntegrity({
    isPackaged: app.isPackaged,
    isDebugBuild,
    exePath,
    log: sendLog,
  })
  if (!integrity.ok) {
    sendLog(`[Integrity] ${integrity.reason}`)
    return { error: integrity.reason || 'Сборка повреждена' }
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(exePath, 0o755) } catch { /* ignore */ }
  }

  if (wdttProcess) {
    await stopWdttForReplace(sendLog, switching ? 'upgrade' : 'restart')
  }

  const tmpDir = app.getPath('temp')
  const confPath = path.join(tmpDir, 'wg-turn.conf')
  if (!switching && fs.existsSync(confPath)) fs.unlinkSync(confPath)

  if (!config.is_bootstrap) {
    const { loadVkAccount, applySavedVkAccount } = require('./vk/accountStore')
    const applied = applySavedVkAccount(config, loadVkAccount(app.getPath('userData')))
    if (applied.restored) {
      config = applied.config
      sendLog(`[VPN] сохранённый вход VK: hashes=${(config.vk_hashes || []).length} token=yes chars=${String(config.vk_access_token || '').length}`)
    }
  }

  const hashList = (config.vk_hashes || []).filter(Boolean)
  sessionVkHashes = hashList
  groupHashPrefix.clear()
  zeroWorkersSinceMs = 0
  const hashes = hashList.join(',')
  const rawN = Number(config.stream_count) || 72
  const captchaMode = String(config.captchaMode || config.captcha_mode || 'auto').trim() || 'auto'
  const vkAuthMode = String(config.vkAuthMode || config.vk_auth_mode || 'teams').trim() || 'teams'
  const workers = effectiveConnectWorkers({
    isBootstrap: !!config.is_bootstrap,
    vkAuthMode,
    streamCount: rawN,
  })
  sessionDnsOverride = String(config.dns_override || '').trim() || null
  if (!config.is_bootstrap) {
    sendLog(`[VPN] DNS режим: ${sessionDnsOverride ? 'Свой DNS' : 'Как на сервере'}`)
  }
  if (sessionDnsOverride) {
    sendLog(`[WG] DNS из меню: ${sessionDnsOverride}`)
  }
  // Legacy: boot 1 группа (капча), затем рамп до target — иначе YouTube без полосы @9.
  const legacyCaptcha = !config.is_bootstrap && vkAuthMode === 'legacy'
  sessionTargetWorkers = workers
  // Boot 9 (1 группа → быстрый GETCONF) → ramp до target.
  const hasVkToken = Boolean(String(config.vk_access_token || config.vkAccessToken || '').trim())
  const bootWorkers = accountBootWorkers({
    isBootstrap: !!config.is_bootstrap,
    vkAuthMode,
    hasVkToken,
    hashCount: hashList.length,
    workers,
  })
  if (legacyCaptcha && workers > WORKERS_PER_GROUP) {
    sendLog(`[VPN] legacy/captcha: boot ${WORKERS_PER_GROUP} → target ${workers} (рамп, без шторма)`)
  }
  const useRamp = !config.is_bootstrap && workers > bootWorkers
  sendLog(
    `[VPN] connect n=${bootWorkers}${useRamp ? `→${workers}` : ''}${config.is_bootstrap ? ' (bootstrap)' : ''} hashes=${hashList.length} vk=${vkAuthMode} captcha=${captchaMode}`,
  )
  const args = [
    '-peer', `${config.server_ip}:${config.server_port}`,
    '-vk', hashes,
    '-password', config.wdtt_password,
    '-device-id', String(config.device_id || ''),
    '-listen', '127.0.0.1:9000',
    '-n', String(bootWorkers),
    '-captcha-mode', captchaMode,
    '-vk-auth-mode', vkAuthMode,
  ]
  if (useRamp) {
    // Legacy: пауза между группами — каждая может снова пройти автокапчу.
    const rampFirst = legacyCaptcha ? '6s' : '3s'
    const rampNext = legacyCaptcha ? '5s' : '2s'
    args.push('-target-n', String(workers), '-ramp-first', rampFirst, '-ramp-next', rampNext)
  }

  // DNS bypass в фоне — не блокировать spawn/подписку на stdout (раньше теряли секунды).
  clearTelegramWarmupTimers()
  telegramWarmupMinWorkersDone = false
  workerProgress.reset()
  const excludePromise = collectExcludeIPs(config)
  // Linux/mac: hosts + LAN iface для WDTT до spawn.
  const spawnEnv = { ...process.env }
  const vkToken = String(config.vk_access_token || config.vkAccessToken || '').trim()
  if (vkToken) spawnEnv.WDTT_VK_ACCESS_TOKEN = vkToken
  sendLog(`[VPN] VK token=${vkToken ? 'yes' : 'no'} chars=${vkToken.length}`)
  if (process.platform === 'linux' || process.platform === 'darwin') {
    try {
      const mod = process.platform === 'darwin'
        ? require('./vpn/wireguardDarwin')
        : require('./vpn/wireguardLinux')
      void mod.pinVkHosts(sendLog)
      const gw = await mod.capturePhysicalGateway(sendLog)
      if (gw?.alias) spawnEnv.SILENT_LAN_IFACE = String(gw.alias)
      void mod.enableLanProtect(sendLog)
    } catch { /* ignore */ }
  }
  const apiConf = buildWgConfigFromApi(config)
  if (!vpnSessionActive || connectSeq !== vpnConnectSeq) return { cancelled: true }

  const gen = ++wdttGeneration
  const proc = spawn(exePath, args, {
    cwd: tmpDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: spawnEnv,
    windowsHide: true, // иначе Go-консоль всплывает (особенно после OTA / runAfterFinish)
  })
  wdttProcess = proc
  wdttStartedAtMs = Date.now()
  let reuseBootstrapTunnel = !!config.keep_wireguard && (wgApplied || wgInstallInFlight)
  if (!switching && !reuseBootstrapTunnel) {
    wgApplied = false
    wgInstallInFlight = false
    tunnelReadySent = false
    activeWorkerCount = 0
  } else {
    activeWorkerCount = 0
    if (reuseBootstrapTunnel) tunnelReadySent = false
  }

  let excludeIPs = collectTunnelBypassIps({ serverIp: config?.server_ip })
  const peerIp = normalizeServerIp(config?.server_ip)
  sessionExcludeIPs = [...excludeIPs]

  let wgAttempted = false
  let wgFailed = false
  let wgPoll = null
  let wgTimers = []

  const clearWgRetries = () => {
    if (wgPoll) { clearInterval(wgPoll); wgPoll = null }
    wgTimers.forEach((t) => {
      if (t && typeof t.close === 'function') {
        try { t.close() } catch { /* fs.watch */ }
      } else {
        try { clearTimeout(t) } catch { /* ignore */ }
      }
    })
    wgTimers = []
  }

  const sendVpnError = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn-error', msg)
    }
  }

  const failWireGuard = (msg) => {
    if (wgApplied || wgFailed) return
    wgFailed = true
    wgAttempted = true
    clearWgRetries()
    sendVpnError(msg)
  }

  const upgradeToFullTunnel = async (source = 'groups', attempt = 1) => {
    const wgConnectSeq = vpnConnectSeq
    if (!wgCredPhase || wgFullTunnelUpgradeInFlight) return
    if (!wgApplied) {
      if (attempt <= 20) {
        setTimeout(() => { void upgradeToFullTunnel(source, attempt + 1) }, 500)
      }
      return
    }
    while (wgInstallInFlight) {
      await sleep(200)
    }
    wgFullTunnelUpgradeInFlight = true
    clearFullTunnelUpgradeTimer()
    sendLog(`[WG] Переключение на полный туннель (${source})…`)
    try {
      if (!vpnSessionActive) return
      if (!fs.existsSync(confPath)) {
        sendLog('[WG] full tunnel upgrade: нет wg-turn.conf', 'W')
        return
      }
      // skipForceStop:false — reinstall: syncconf на Windows НЕ меняет AllowedIPs
      const ok = await applyWireGuardConfig(confPath, isDev, __dirname, sendLog, [...excludeIPs], {
        skipWdttWait: true,
        subnetOnly: false,
        skipForceStop: false,
        reuseRuntime: true,
        dnsOverride: sessionDnsOverride,
        browserRouting: process.platform === 'win32' && !vpnBootstrapMode,
        browserPolicy: process.platform === 'win32' && !vpnBootstrapMode ? await prepareBrowserRoutingPolicy() : undefined,
        isCancelled: () => !vpnSessionActive || vpnConnectSeq !== wgConnectSeq,
      })
      if (!vpnSessionActive) {
        sendLog('[WG] full tunnel upgrade отменён (disconnect)')
        return
      }
      if (ok) {
        if (!vpnBootstrapMode) await require('./vpn/browserRouter').updatePolicy(prepareBrowserRoutingPolicy())
        wgCredPhase = false
        sendLog(`[WG] Полный туннель активен, DNS = ${sessionDnsOverride || '1.1.1.1 + 77.88.8.8'}`)
        // После reinstall маршруты мигают → EACCES/ECONNABORTED на API.
        // Bypass сразу + ещё раз через 1с/3с, ConfigSync чуть позже.
        wgRouteSettleUntil = Date.now() + 10_000
        await addServerBypassRoutes([...excludeIPs], sendLog)
        await ensureNipIoBypassRoutes(sendLog)
        scheduleBypassRefresh(sendLog)
        try {
          const { refreshAppExclusionBypassAfterTunnel } = require('./apps/vpnAppExclusions')
          await refreshAppExclusionBypassAfterTunnel(sendLog)
          setTimeout(() => { void refreshAppExclusionBypassAfterTunnel(sendLog) }, 1500)
        } catch (e) {
          sendLog(`[Apps] bypass after full tunnel: ${e?.message || e}`)
        }
        setTimeout(() => { void addServerBypassRoutes([...excludeIPs], sendLog) }, 1000)
        setTimeout(() => { void addServerBypassRoutes([...excludeIPs], sendLog) }, 3000)
        setTimeout(() => { ensureVpnReadyEvent(sendLog) }, 1500)
      } else if (attempt < 3) {
        sendLog(`[WG] full tunnel retry ${attempt + 1}/3…`, 'W')
        wgFullTunnelUpgradeInFlight = false
        setTimeout(() => { void upgradeToFullTunnel(`${source}-retry`, attempt + 1) }, 3000)
        return
      } else {
        sendLog('[WG] full tunnel upgrade failed — YouTube может не работать', 'W')
      }
    } catch (e) {
      sendLog(`[WG] full tunnel upgrade: ${e?.message || e}`, 'W')
      if (attempt < 3) {
        wgFullTunnelUpgradeInFlight = false
        setTimeout(() => { void upgradeToFullTunnel(`${source}-retry`, attempt + 1) }, 3000)
        return
      }
    } finally {
      wgFullTunnelUpgradeInFlight = false
    }
  }

  const maybeScheduleFullTunnelUpgrade = () => {
    if (!wgCredPhase || fullTunnelUpgradeTimer) return
    fullTunnelUpgradeTimer = setTimeout(() => {
      fullTunnelUpgradeTimer = null
      if (activeWorkerCount >= fullTunnelTargetWorkers()) {
        void upgradeToFullTunnel('timeout-full-workers')
      }
    }, 8_000)
  }

  const onCredGroupResolved = (groupId) => {
    if (!wgCredPhase) return
    credGroupsResolved += 1
    const readyForFullWorkers = activeWorkerCount >= fullTunnelTargetWorkers()
    const minGroups = minCredGroupsForFullTunnel(expectedCredGroups)
    if ((credGroupsResolved >= minGroups || groupId >= minGroups) && readyForFullWorkers) {
      void upgradeToFullTunnel(`group #${groupId}`)
    }
  }

  const tryApplyWg = async (confText, source = 'file') => {
    const wgConnectSeq = vpnConnectSeq
    if (switching && wgApplied) return false
    if (wgApplied || wgFailed || wgInstallInFlight || !confText) return false
    if (!confText.includes('[Interface]')) return false
    if (wgAttempted) return false

    let normalizedConf = confText
    // Server profile takes priority; old API configurations keep slot defaults.
    const WG_MTU = resolveWgMtu(config)
    if (/^\s*MTU\s*=/m.test(normalizedConf)) {
      normalizedConf = normalizedConf.replace(/^\s*MTU\s*=.*/m, `MTU = ${WG_MTU}`)
    } else {
      normalizedConf = normalizedConf.replace(
        /(\[Interface\][^\[]*)/,
        (m) => m.trimEnd() + `\nMTU = ${WG_MTU}\n`,
      )
    }
    sendLog(`[WG] MTU = ${WG_MTU}${WG_MTU >= 1420 ? ' (игровой профиль)' : ''}`)
    normalizedConf = normalizeWgConfText(normalizedConf)

    wgInstallInFlight = true
    try {
      sendLog(`[WG] Применение конфига (${source})...`)
      sendLog('[WG] Ожидание WDTT UDP 127.0.0.1:9000...')
      // confPath: GETCONF уже на диске (wdtt-file) — не ждать лишний UDP poll
      const proxyWaitMs = switching ? 4_000 : 6_000
      const wdttReady = await waitForWdttProxy('127.0.0.1', 9000, proxyWaitMs, sendLog, confPath)
      if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
      if (!wdttReady) {
        wgAttempted = false
        failWireGuard('Таймаут: WDTT не подключился к серверу')
        return false
      }

      fs.writeFileSync(confPath, normalizedConf)

      // syncconf только если служба жива И ключи/peer те же (reconnect).
      // Улей↔сота: PublicKey другой — Windows syncconf его не меняет → 10.66.66.1 timeout + leak РФ.
      const alreadyUp = await isServiceRunningAsync()
      if (process.platform === 'darwin') {
        try {
          const { ensureHelperDaemon } = require('./vpn/wireguard')
          sendLog('[WG] Служба VPN: после перезагрузки macOS один раз спросит пароль, потом поднимет туннель')
          await ensureHelperDaemon(sendLog)
        } catch (e) {
          failWireGuard(String(e?.message || e))
          return false
        }
      }
      const browserPolicy = process.platform !== 'win32'
        ? undefined
        : vpnBootstrapMode
          ? { whitelist: false, targets: [], domains: [], excluded: [], dns: [], pendingDNS: false }
          : await prepareBrowserRoutingPolicy()
      if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
      const wgPromise = applyWireGuardConfig(confPath, isDev, __dirname, sendLog, [...excludeIPs], {
        skipWdttWait: true,
        subnetOnly: (vpnBootstrapMode && !config.payment_bootstrap) || wgCredPhase,
        skipForceStop: alreadyUp,
        reuseRuntime: true,
        dnsOverride: sessionDnsOverride,
        // Временный VPN на Windows тоже через адаптер. Служба WireGuard после выхода
        // ставится заново и держит экран входа десятки секунд.
        browserRouting: process.platform === 'win32',
        browserPolicy,
        isCancelled: () => !vpnSessionActive || vpnConnectSeq !== wgConnectSeq,
      })
      const timeoutMs = await isProcessElevated() ? 70000 : 90000
      let ok = false
      let installTimedOut = false
      let installTimer
      try {
        ok = await Promise.race([
          wgPromise,
          new Promise((_, reject) => {
            installTimer = setTimeout(() => {
              installTimedOut = true
              reject(new Error('WG install timeout'))
            }, timeoutMs)
          }),
        ])
      } catch (e) {
        sendLog('[WG] ' + (e.message || 'install failed'))
        ok = false
      } finally {
        clearTimeout(installTimer)
      }
      if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
      // Windows: служба Wintun иногда успевает подняться после race — soft-OK ок.
      // Darwin/Linux: «процесс/utun жив» ≠ data-plane. Лог 10:05: data-plane мёртв,
      // apply вернул false, а эта ветка всё равно ставила «успех» → сайты по Wi‑Fi.
      if (installTimedOut && (await isServiceRunningAsync())) {
        if (process.platform === 'win32') {
          sendLog('[WG] Туннель/служба активны после таймаута — считаем успехом')
          ok = true
        } else {
          sendLog('[WG] utun/служба живы, но install/probe не OK — НЕ считаем успехом')
        }
      }
      if (ok) {
        if (!vpnBootstrapMode) await require('./vpn/browserRouter').updatePolicy(prepareBrowserRoutingPolicy())
        if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
        wgApplied = true
        wgAttempted = true
        clearWgRetries()
        // Воркеры уже есть: не держать экран, пока ставятся обходные маршруты.
        scheduleTunnelReadyPoll(sendLog)
        ensureVpnReadyEvent(sendLog)
        // Handshake после смены сервера: ConfigSync не должен сразу уходить на public IP Улья.
        wgRouteSettleUntil = Date.now() + 15_000
        if (vpnBootstrapMode) return true
        await addServerBypassRoutes([...excludeIPs], sendLog)
        if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
        await ensureNipIoBypassRoutes(sendLog)
        if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
        await syncAdminNipHosts(peerIsHive(config?.server_ip, ADMIN_HIVE_IP), sendLog)
        if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
        scheduleBypassRefresh(sendLog)
        try {
          const { refreshAppExclusionBypassAfterTunnel } = require('./apps/vpnAppExclusions')
          await refreshAppExclusionBypassAfterTunnel(sendLog)
          const { applySiteBypassFromFile, defaultSiteBypassPath } = require('./apps/siteBypass')
          void applySiteBypassFromFile(defaultSiteBypassPath(app.getPath('userData')), sendLog, {
            dnsServers: String(sessionDnsOverride || config?.wg_dns || '1.1.1.1,1.0.0.1,77.88.8.8').split(/[,\s]+/).filter(Boolean),
          }).catch(e => sendLog(`[Sites] ${e.message}`))
        } catch (e) {
          sendLog(`[Apps] bypass after tunnel: ${e?.message || e}`)
        }
        if (wgCredPhase) maybeScheduleFullTunnelUpgrade()
        return true
      }
      failWireGuard(
        process.platform === 'darwin'
          ? 'VPN на Mac не поднялся (нет ответа туннеля или служба VPN не установлена). Тумблер сброшен, чтобы сайты не шли мимо VPN — попробуйте ещё раз.'
          : process.platform === 'linux'
            ? 'WireGuard не запустился. Проверьте helper / polkit'
            : await isProcessElevated()
              ? 'WireGuard не запустился. Проверьте services.msc → WireGuardTunnel$wg-turn'
              : 'Разрешите UAC (Да) или запустите «Silent VPN (Admin).bat»',
      )
      return false
    } catch (error) {
      if (!vpnSessionActive || vpnConnectSeq !== wgConnectSeq) return false
      failWireGuard(String(error?.message || error))
      return false
    } finally {
      const superseded = vpnConnectSeq !== wgConnectSeq
      // Старый apply не снимает замок, который уже взяло следующее подключение.
      if (!superseded) wgInstallInFlight = false
      if (superseded && vpnSessionActive && !wgApplied && typeof requestApplyWgAfterCaptcha === 'function') {
        requestApplyWgAfterCaptcha()
      }
    }
  }

  const applyFromFile = async () => {
    if (!fs.existsSync(confPath)) return false
    const text = fs.readFileSync(confPath, 'utf8')
    if (!text.includes('[Interface]')) return false
    if (wgApplied || wgInstallInFlight) return false
    if (wgFailed) {
      wgFailed = false
      wgAttempted = false
    }
    return tryApplyWg(text, 'wdtt-file')
  }

  let applyFromFileQueued = false
  const requestApplyFromFile = () => {
    if (applyFromFileQueued || wgApplied || wgInstallInFlight) return
    // Пока WebView капчи грузит id.vk.ru — не рвём сеть full-tunnel install.
    if (captchaInProgress) {
      pendingWgAfterCaptcha = true
      sendLog('[WG] ждём капчу перед установкой туннеля')
      return
    }
    applyFromFileQueued = true
    setImmediate(() => {
      applyFromFileQueued = false
      void applyFromFile()
    })
  }
  requestApplyWgAfterCaptcha = requestApplyFromFile

  const { shouldRefreshRejectedVkToken } = require('./vk/policy')
  const handleLine = (line) => {
    if (isDebugBuild) workerProgress.observe(line)
    const lineTrim = String(line || '').trim()
    if (lineTrim.startsWith('CAPTCHA_SOLVE|')) {
      scheduleCaptchaSolve(lineTrim)
      return
    }
    maybeReportHashFailureFromLine(line)
    const statsMatch = line.match(/Активных:\s*(\d+)/)
    if (statsMatch) {
      activeWorkerCount = parseInt(statsMatch[1], 10)
      if (activeWorkerCount > 0) zeroWorkersSinceMs = 0
      if (
        wgCredPhase &&
        wgApplied &&
        activeWorkerCount >= fullTunnelTargetWorkers() &&
        !wgFullTunnelUpgradeInFlight
      ) {
        void upgradeToFullTunnel(`workers>=${fullTunnelTargetWorkers()}`)
      }
      if (wgApplied && !reuseBootstrapTunnel) ensureVpnReadyEvent(sendLog)
      if (wgApplied && !telegramWarmupMinWorkersDone && activeWorkerCount >= WORKERS_PER_GROUP) {
        maybeWarmupTelegram(sendLog)
      }
      const now = Date.now()
      if (now - lastStatsLogToUiAt >= 8000) {
        lastStatsLogToUiAt = now
        sendLog(line)
        if (isDebugBuild && !vpnBootstrapMode) {
          sendLog(workerProgress.format(sessionTargetWorkers, activeWorkerCount))
        }
      }
      return
    }
    sendLog(line)
    const credOkMatch = line.match(/\[ГРУППА #(\d+)\] Креды OK/)
    if (credOkMatch) {
      onCredGroupResolved(parseInt(credOkMatch[1], 10))
    } else if (
      /Первые креды|Учётные данные проверены|Креды OK/i.test(line)
    ) {
      onCredGroupResolved(Math.min(credGroupsResolved + 1, expectedCredGroups))
    }
    if (shouldRefreshRejectedVkToken(lineTrim, vkUserTokenRefreshUsed, activeWorkerCount)) {
      vkUserTokenRefreshUsed = true
      void refreshRejectedVkToken(config).catch(() => {
        sendLog('[VK] сохранённая сессия не обновила доступ, нужен вход')
      })
    }
    const credFailMatch = line.match(/\[ГРУППА #(\d+)\] Ошибка кредов/)
    if (credFailMatch) {
      onCredGroupResolved(parseInt(credFailMatch[1], 10))
    }
    const regMatch = line.match(/зарегистрирован \(всего:\s*(\d+)\)/)
    if (regMatch) {
      activeWorkerCount = parseInt(regMatch[1], 10)
      if (!wgApplied && !wgInstallInFlight && activeWorkerCount >= 1) {
        requestApplyFromFile()
      }
      if (
        wgCredPhase &&
        wgApplied &&
        activeWorkerCount >= fullTunnelTargetWorkers() &&
        !wgFullTunnelUpgradeInFlight
      ) {
        void upgradeToFullTunnel(`workers>=${fullTunnelTargetWorkers()}`)
      }
      if (wgApplied && !reuseBootstrapTunnel) ensureVpnReadyEvent(sendLog)
      if (wgApplied && !telegramWarmupMinWorkersDone && activeWorkerCount >= WORKERS_PER_GROUP) {
        maybeWarmupTelegram(sendLog)
      }
    }
    // TURN IP в AllowedIPs не добавляем: split 0.0.0.0/0 → сотни маршрутов, WG на Windows падает (exit 10).

    if (!switching && line.includes('[КОНФИГ]') && line.includes('Сохранён')) {
      if (wgFailed) {
        wgFailed = false
        wgAttempted = false
      }
      if (reuseBootstrapTunnel && wgApplied) {
        let sameKeys = false
        try { sameKeys = tunnelKeysMatch(fs.readFileSync(confPath, 'utf8')) } catch { /* новый файл */ }
        if (sameKeys) {
          sendLog('[WG] Ключи те же, службу не переустанавливаем')
          reuseBootstrapTunnel = false
          ensureVpnReadyEvent(sendLog)
          return
        }
        reuseBootstrapTunnel = false
        sendLog('[WG] Новые ключи временного канала, одна переустановка')
        wgApplied = false
        wgAttempted = false
      }
      requestApplyFromFile()
      return
    }

    if (line.includes('╔') && line.includes('WireGuard')) {
      return
    }
  }

  let collecting = false
  const boxBuilder = []
  const parseBox = async (line) => {
    if (!config.is_bootstrap) return
    if (line.includes('╔') && line.includes('WireGuard')) {
      collecting = true
      boxBuilder.length = 0
      return
    }
    if (!collecting) return
    if (line.includes('╚')) {
      collecting = false
      const cfg = boxBuilder.join('\n').trim()
      if (cfg && !(switching && wgApplied)) await tryApplyWg(cfg, 'box')
      return
    }
    if (line.includes('║')) {
      const c = line.replace(/║/g, '').trim()
      if (c) boxBuilder.push(c)
    }
  }

  proc.stdout.on('data', (d) => {
    if (gen !== wdttGeneration) return
    d.toString().split('\n').forEach(l => {
      if (!l) return
      handleLine(l)
      parseBox(l)
    })
  })
  proc.stderr.on('data', (d) => {
    if (gen !== wdttGeneration) return
    d.toString().split('\n').forEach(l => { if (l) handleLine(l) })
  })

  proc.on('close', (code) => {
    if (gen !== wdttGeneration || wdttReplacing) return
    clearWgRetries()
    if (wdttProcess === proc) wdttProcess = null
    activeWorkerCount = 0
    if (transportSwitching && vpnSessionActive && !isQuitting) {
      // Это плановое переключение транспорта — UI не трогаем и WG не опускаем.
      return
    }
    if (vpnSessionActive && wgApplied && !isQuitting && !transportSwitching) {
      sendLog(`[VPN] wdtt завершился (code=${code}), WG остаётся — перезапуск транспорта…`)
      transportSwitching = true
      scheduleWdttRelaunch(800)
      return
    }
    // cleanupVpn уже гасит WG и сказал UI «выкл». Поздний close не должен
    // Disable-NetAdapter / vpn-stopped поверх нового connect (Улей после соты).
    if (!vpnSessionActive || isQuitting) return
    transportSwitching = false
    void stopWireGuardTunnel(isDev, __dirname, sendLog, sessionExcludeIPs)
    clearBypassRefresh()
    wgApplied = false
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('vpn-stopped', code)
    }
  })

  if (switching && wgApplied) {
    transportSwitching = false
    return { success: true }
  }

  // Poll GETCONF каждые 150мс + fs.watch — WG сразу после первого успешного auth
  wgPoll = setInterval(() => {
    if (wgApplied || wgFailed || wgInstallInFlight) {
      if (wgApplied || wgFailed) clearWgRetries()
      return
    }
    void applyFromFile()
  }, 150)

  try {
    const confWatcher = fs.watch(tmpDir, { persistent: false }, (_eventType, filename) => {
      if (!filename || String(filename).toLowerCase() !== 'wg-turn.conf') return
      if (wgApplied || wgFailed || wgInstallInFlight) return
      requestApplyFromFile()
    })
    wgTimers.push(confWatcher)
  } catch { /* watch недоступен — остаётся poll */ }

  void excludePromise.then((resolved) => {
    if (!resolved?.length) return
    excludeIPs = resolved
    sessionExcludeIPs = [...excludeIPs]
    sendLog(`[WG] Bypass hosts: ${excludeIPs.length} (API/peer + VK)`)
    if (wgApplied) void addServerBypassRoutes(excludeIPs, sendLog)
  }).catch(() => {})

  // НЕ api-early: чужие ключи + syncconf на Windows → мёртвый 10.66.66.1.
  // Main: только GETCONF (wdtt-file). Bootstrap: api-fallback через 5с.
  if (apiConf && config.is_bootstrap) {
    wgTimers.push(setTimeout(async () => {
      if (wgApplied || wgFailed || wgInstallInFlight) return
      await tryApplyWg(apiConf, 'api-fallback')
    }, 5_000))
  }

  return { success: true }
}

function sameVpnPeer(a, b) {
  if (!a || !b) return false
  const pubA = String(a.server_public_key || '').trim()
  const pubB = String(b.server_public_key || '').trim()
  const ipA = String(a.server_ip || '').trim()
  const ipB = String(b.server_ip || '').trim()
  if (pubA && pubB && pubA !== pubB) return false
  if (ipA && ipB && ipA !== ipB) return false
  return !!(pubA || ipA)
}

async function waitVpnConnectIdle(seq, timeoutMs = 20000) {
  const started = Date.now()
  while (vpnConnectInFlight) {
    if (seq !== vpnConnectSeq) return false
    if (Date.now() - started > timeoutMs) return false
    await sleep(40)
  }
  return seq === vpnConnectSeq
}

ipcMain.handle('vpn-connect', async (_, config) => {
  trace().enter('Main.vpnConnect', `bootstrap=${!!config?.is_bootstrap} n=${config?.stream_count ?? '?'}`)
  vkFloodEscalatePending = false
  tunnelApiDown = false
  const wantBootstrap = !!config?.is_bootstrap
  const paymentBootstrapChanged = wantBootstrap && vpnBootstrapMode
    && !!config.payment_bootstrap !== !!lastVpnConnectConfig?.payment_bootstrap
  const wantOlcrtc = wantOlcrtcFamily(config)
  const useOlcrtc2 = wantOlcrtc2Family(config)
  const seq = ++vpnConnectSeq
  await vpnStartupRecovery
  await vpnCleanupPromise
  if (isQuitting || seq !== vpnConnectSeq) return { cancelled: true }

  if (vpnConnectInFlight) {
    sendLog('[VPN] connect: ждём завершения предыдущего…')
    const idle = await waitVpnConnectIdle(seq)
    if (!idle) {
      sendLog('[VPN] connect: отменён (новый disconnect/connect)')
      return { cancelled: true }
    }
    await vpnCleanupPromise
    if (seq !== vpnConnectSeq) return { cancelled: true }
  }

  if (vpnSessionActive && (wantBootstrap !== vpnBootstrapMode || paymentBootstrapChanged)) {
    sendLog('[VPN] connect: смена основного/временного туннеля, полный перезапуск')
    if (!await cleanupVpnAsync()) return { error: 'Предыдущий туннель VPN ещё работает' }
    if (seq !== vpnConnectSeq) return { cancelled: true }
  }

  if (vpnSessionActive && isTransportHealthy() && wantBootstrap === vpnBootstrapMode && wantOlcrtc === vpnOlcrtcMode) {
    if (sameVpnPeer(lastVpnConnectConfig, config)) {
      const hashList = (value) => (value?.vk_hashes || []).filter(Boolean).join('|')
      const sameHashes = hashList(lastVpnConnectConfig) === hashList(config) && hashList(config) !== ''
      if (!wantBootstrap || sameHashes) {
        sendLog('[VPN] connect: туннель уже работает')
        ensureVpnReadyEvent(sendLog)
        return { success: true, alreadyActive: true }
      }
      if (wgApplied) {
        sendLog('[VPN] bootstrap: новые хеши, туннель оставляем')
        config.keep_wireguard = true
      } else {
        sendLog('[VPN] connect: другой сервер/peer — полный перезапуск')
        await cleanupVpnAsync()
        if (seq !== vpnConnectSeq) return { cancelled: true }
      }
    } else {
      sendLog('[VPN] connect: другой сервер/peer — полный перезапуск')
      await cleanupVpnAsync()
      if (seq !== vpnConnectSeq) return { cancelled: true }
    }
  }

  // Мёртвый olcrtc / зависшая сессия — иначе UI «включён», меню блокирует смену на VK.
  // Смена хеша на той же соте не снимает службу: иначе вход ждёт вторую установку.
  if (vpnSessionActive && !isTransportHealthy()) {
    const sameBootstrap = wantBootstrap && vpnBootstrapMode && sameVpnPeer(lastVpnConnectConfig, config)
    if (sameBootstrap && (wgApplied || wgInstallInFlight)) {
      sendLog('[VPN] bootstrap: обновление хеша без снятия туннеля')
      config.keep_wireguard = true
    } else {
      sendLog('[VPN] connect: мёртвая сессия — полный сброс')
      await cleanupVpnAsync()
      if (seq !== vpnConnectSeq) return { cancelled: true }
    }
  }

  vpnConnectInFlight = true
  try {
    if (seq !== vpnConnectSeq) return { cancelled: true }
    if (wantOlcrtc) {
      // Всегда полный сброс WG/sing-box ДО prefetch: иначе Node/Go HTTPS
      // к cloud-api/stream.wb уходит в мёртвый TUN → timeout (на Android — whitelist).
      await cleanupVpnAsync()
      await new Promise((r) => setTimeout(r, 250))
      if (seq !== vpnConnectSeq) return { cancelled: true }
      lastVpnConnectConfig = config
      vpnSessionActive = true
      vpnOlcrtcMode = true
      vpnBootstrapMode = wantBootstrap
      connectStartedAtMs = Date.now()
      pausedForNetwork = false
      transportSwitching = false
      tunnelReadySent = false
      const begin = useOlcrtc2 ? beginOlcrtc2Session : beginOlcrtcSession
      const result = await begin(config, {
        log: sendLog,
        isCancelled: () => seq !== vpnConnectSeq || !vpnSessionActive,
        onReady: () => {
          activeWorkerCount = 1
          // Сразу после SOCKS+TUN — не ждать poll (иначе waitVpnReady → ложный alert).
          ensureVpnReadyEvent(sendLog)
          if (!tunnelReadySent && isVpnReadyForUi()) {
            tunnelReadySent = true
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('vpn-ready', { ok: true, bootstrap: false })
            }
            sendLog('[VPN] tunnel ready (olcrtc2 SOCKS auth + TUN)')
          }
        },
      })
      if (seq !== vpnConnectSeq) return { cancelled: true }
      if (result.error) {
        vpnSessionActive = false
        vpnOlcrtcMode = false
        lastVpnConnectConfig = null
      } else {
        startNetworkMonitor()
      }
      trace().exit('Main.vpnConnect', result.error ? `error=${result.error}` : useOlcrtc2 ? 'olcrtc2-ok' : 'olcrtc-ok')
      return result
    }

    // WDTT после olcrtc: обязательно убить sing-box/olcrtc (иначе «VPN уже поднят» + code=4).
    if (vpnOlcrtcMode || isOlcrtcAlive() || isOlcrtcSessionActive() || isOlcrtc2Alive() || isOlcrtc2SessionActive()) {
      sendLog('[VPN] connect: смена olcrtc → WDTT, полный сброс')
      await cleanupVpnAsync()
      if (seq !== vpnConnectSeq) return { cancelled: true }
    }

    // Дождаться фонового stop: иначе /uninstalltunnelservice снимет уже новый wg-turn
    // (1.5с cap оставлял гонку → 0 МБ и Tunnel API timeout).
    beginWgApply()
    await waitWgStopIdle()
    if (seq !== vpnConnectSeq) return { cancelled: true }
    if (wdttProcess && !transportSwitching && !isTransportHealthy() && !config.keep_wireguard) {
      sendLog('[VPN] Переподключение: остановка предыдущей сессии...')
      await cleanupVpnAsync()
      if (seq !== vpnConnectSeq) return { cancelled: true }
    }
    // Службу wg-turn НЕ снимаем заранее — apply сделает syncconf (~1с) вместо install.

    const exePath = wdttExePath()
    if (!fs.existsSync(exePath)) {
      return { error: `${wdttBinaryName()} не найден: ${exePath}` }
    }

    lastVpnConnectConfig = config
    vpnSessionActive = true
    vpnOlcrtcMode = false
    connectStartedAtMs = Date.now()
    pausedForNetwork = false
    transportSwitching = false

    const result = await beginWdttSession(config, { switching: false })
    if (seq !== vpnConnectSeq) {
      // Новый connect уже владеет туннелем. Глушить здесь нельзя: иначе вход
      // снимает wg-turn и 25 обходных маршрутов у только что запущенной сессии.
      sendLog('[VPN] connect: сессия отменена после старта — туннель оставляем новому connect')
      return { cancelled: true }
    }
    if (!result.error) {
      startNetworkMonitor()
      startZeroWorkersWatchdog()
    }
    trace().exit('Main.vpnConnect', result.error ? `error=${result.error}` : 'ok')
    return result
  } finally {
    vpnConnectInFlight = false
  }
})

ipcMain.handle('vpn-disconnect', async (_, opts) => {
  vpnConnectSeq += 1
  if (opts?.slow) {
    return { success: await cleanupVpnAsync() }
  }
  await fastDisconnectVpn()
  return { success: true }
})

ipcMain.handle('vpn-read-config', async () => {
  const confPath = path.join(app.getPath('temp'), 'wg-turn.conf')
  return fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : null
})

ipcMain.handle('vpn-is-ready', async () => ({
  ready: isVpnReadyForUi() && !vpnBootstrapMode,
  bootstrap: vpnBootstrapMode && isVpnReadyForUi(),
  olcrtc: !!vpnOlcrtcMode,
  workers: activeWorkerCount,
  target: sessionTargetWorkers,
  min: minWorkersForTunnelReady(vpnBootstrapMode),
  wg: !!wgApplied,
  installing: !!wgInstallInFlight,
}))

let connectionDiagnosticsPending = false
ipcMain.handle('vpn-connection-diagnostics', async () => {
  if (process.platform !== 'win32' || connectionDiagnosticsPending || isVpnReadyForUi()) return
  connectionDiagnosticsPending = true
  try {
    const hints = await getWindowsConnectionHints({ wireGuardApplied: wgApplied || wgInstallInFlight })
    if (!isVpnReadyForUi()) {
      for (const hint of hints) sendLog(`[VPN] Диагностика: ${hint}`)
    }
  } finally {
    connectionDiagnosticsPending = false
  }
})

ipcMain.handle('vpn-consume-flood-escalate', async () => consumeVkFloodEscalate())

ipcMain.handle('app-version', () => app.getVersion())

const UPDATE_PUBLIC_BASE = 'https://89-125-188-100.nip.io'
const UPDATE_HOST = '89-125-188-100.nip.io'
const TUNNEL_API_ORIGIN = 'http://10.66.66.1:8000'
const BAKED_STANDBY_API = ['http://87.58.213.193:9100', 'http://78.17.74.27:9100']
let standbyApiBases = []

/** При полном VPN OTA только через tunnel — public IP hairpin через 0.0.0.0/0 не доходит. */
function shouldUseTunnelForOta() {
  return !!(wgApplied && vpnSessionActive && !vpnBootstrapMode)
}

/**
 * URL для скачивания OTA: всегда GitHub, если он есть.
 * Hive/tunnel — только когда GitHub URL нет (старый манифест).
 */
function resolveUpdateDownloadUrl(urlOrPath, tunnelPath) {
  const git = String(urlOrPath || '').trim()
  if (/^https?:\/\//i.test(git) && /github\.com|github\.io/i.test(git)) {
    return git
  }
  if (shouldUseTunnelForOta()) {
    const fallback = `/api/updates/download/${otaPlatform()}`
    const tp = String(tunnelPath || fallback).trim() || fallback
    const path = tp.startsWith('/') ? tp : `/${tp}`
    return `${TUNNEL_API_ORIGIN}${path}`
  }
  if (/^https?:\/\//i.test(git)) {
    return git
  }
  if (!git) return null
  const pathname = git.startsWith('/') ? git : `/${git}`
  return `${UPDATE_PUBLIC_BASE}${pathname}`
}

/** Минимальная проверка, что скачали установщик, а не HTML 404. */
function assertValidUpdatePayload(destPath, expectedSize) {
  if (!destPath || !fs.existsSync(destPath)) {
    throw new Error('Файл обновления не найден')
  }
  const st = fs.statSync(destPath)
  const minBytes = 1_000_000
  if (st.size < minBytes) {
    try { fs.unlinkSync(destPath) } catch { /* ignore */ }
    throw new Error(`Файл повреждён или пустой (${st.size} байт) — скачивание не удалось`)
  }
  const expect = Number(expectedSize) || 0
  if (expect > minBytes && st.size < Math.floor(expect * 0.5)) {
    try { fs.unlinkSync(destPath) } catch { /* ignore */ }
    throw new Error(`Файл повреждён (ожидалось ~${expect} байт, получено ${st.size})`)
  }
  const fd = fs.openSync(destPath, 'r')
  try {
    const buf = Buffer.alloc(72)
    fs.readSync(fd, buf, 0, buf.length, 0)
    if (process.platform === 'linux') {
      try {
        require('./linuxUpdate').linuxUpdateFormat(buf)
      } catch (error) {
        try { fs.unlinkSync(destPath) } catch { /* ignore */ }
        throw error
      }
      return
    }
    if (process.platform === 'darwin') {
      // .dmg / .zip — не MZ, не ELF; размер уже проверен выше
      if (buf[0] === 0x4d && buf[1] === 0x5a) {
        try { fs.unlinkSync(destPath) } catch { /* ignore */ }
        throw new Error('Файл повреждён (это Windows EXE, не Mac)')
      }
      if (buf[0] === 0x7f && buf[1] === 0x45) {
        try { fs.unlinkSync(destPath) } catch { /* ignore */ }
        throw new Error('Файл повреждён (это Linux ELF, не Mac)')
      }
      return
    }
    if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
      try { fs.unlinkSync(destPath) } catch { /* ignore */ }
      throw new Error('Файл повреждён (это не установщик Windows)')
    }
  } finally {
    fs.closeSync(fd)
  }
}

function assertValidPcInstaller(destPath, expectedSize) {
  return assertValidUpdatePayload(destPath, expectedSize)
}

/** PC: API через public HTTPS Улья, при недоступности — HTTP cell-agent сот. */
function getPublicFailoverBases() {
  return publicFailoverBases({
    hiveHost: UPDATE_HOST,
    hiveIp: SERVER_IP_FALLBACK,
    standby: standbyApiBases,
    baked: BAKED_STANDBY_API,
  })
}

ipcMain.handle('set-standby-api-bases', (_, urls) => {
  if (Array.isArray(urls)) {
    standbyApiBases = urls.map((u) => String(u || '').replace(/\/$/, '')).filter(Boolean)
  }
  return true
})

let hivePublicSlowUntil = 0
let publicApiPreferredBase = ''

function publicDirectRequest({ method = 'GET', path: reqPath, headers = {}, body = null, timeout = 20000, skipHive = false, shouldSwitchToTunnel = null }) {
  const readOnly = /^(GET|HEAD)$/i.test(method)
  const controller = new AbortController()
  const superseded = () => shouldSwitchToTunnel?.() === true
  let completed = false
  let readinessTimer = null
  const hive = { hiveHost: UPDATE_HOST, hiveIp: SERVER_IP_FALLBACK }
  let bases = getPublicFailoverBases()
  if (skipHive || Date.now() < hivePublicSlowUntil) bases = publicBasesSkippingHive(bases, hive)
  if (bases.includes(publicApiPreferredBase)) {
    bases = [publicApiPreferredBase, ...bases.filter(base => base !== publicApiPreferredBase)]
  }
  // Короткий запрос конфига спрашивает только Улей. Соты — путь временного VPN, не ещё одна пауза.
  if ((Number(timeout) || 20000) <= 1500 && bases.length > 1) {
    bases = bases.slice(0, 1)
  }

  const runChain = (list, { quietHive = false } = {}) => {
    const tryOne = (index, retrySame = true) => {
      if (completed) return Promise.reject(new Error('Public API request completed'))
      if (superseded()) return Promise.reject(new Error('Public API request superseded by VPN'))
      if (index >= list.length) {
        return Promise.reject(new Error('All public API bases failed'))
      }
      const base = list[index]
      let u
      try {
        u = new URL(base)
      } catch {
        return tryOne(index + 1)
      }
      const isHttps = u.protocol === 'https:'
      const port = u.port ? Number(u.port) : isHttps ? 443 : 80
      const hiveHop = isHivePublicBase(base, hive)
      return backendHttpRequest({
        protocol: isHttps ? 'https' : 'http',
        // This fixed nip.io name encodes the configured hive IP. DNS outages
        // must not block the first public attempt; HTTPS keeps its Host/SNI.
        hostname: u.hostname === UPDATE_HOST ? SERVER_IP_FALLBACK : u.hostname,
        port,
        path: reqPath,
        method,
        headers: { ...headers, Host: isHttps ? UPDATE_HOST : u.host },
        body,
        timeout: publicFailoverAttemptTimeoutMs(base, timeout || 20000, hive),
        rejectUnauthorized: false,
        servername: isHttps ? UPDATE_HOST : undefined,
        signal: controller.signal,
      }).then(res => {
        if (readOnly && res.status >= 500) throw new Error(`Public API HTTP ${res.status}`)
        if (!completed && res.status >= 200 && res.status < 500) publicApiPreferredBase = base
        return res
      }).catch((err) => {
        // A read started before WG can outlive adapter setup. Its old public
        // route is obsolete: let the caller retry the now-ready tunnel, rather
        // than walking every public address/port on the previous network.
        if (completed || superseded()) throw err
        // Only a failure before TCP/TLS connection proves a mutation was not sent.
        if (!readOnly && err?.requestDispatched !== false) throw err
        const msg = String(err?.message || err)
        const later = index + 1 < list.length
        if (hiveHop && isSlowPublicHop(msg)) hivePublicSlowUntil = Date.now() + 120_000
        const hideHiveTimeout = quietHive && hiveHop && isSlowPublicHop(msg)
        if (!hideHiveTimeout && shouldLogPublicHopFail(base, msg, hive, later)) {
          // An intermediate hop failure is diagnostic evidence, not the outcome
          // of the API request. The IPC handler reports a final failure only.
          mirrorMainLog(`[API] ${new Date().toISOString()} ${method} ${String(reqPath || '').split('?')[0]} public ${u.host} fail: ${msg}`)
        }
        if (retrySame && /socket hang up|ECONNRESET/i.test(msg)) {
          return tryOne(index, false)
        }
        return tryOne(index + 1)
      })
    }
    return tryOne(0)
  }

  const hiveBases = bases.filter((base) => isHivePublicBase(base, hive))
  const rest = publicBasesSkippingHive(bases, hive)
  const finish = promise => promise.finally(() => {
    completed = true
    if (readinessTimer) clearInterval(readinessTimer)
    controller.abort()
  })
  // Public sockets started before adapter setup can remain blocked for seconds.
  // Once WG is ready, abort those reads so the IPC caller can use the live API.
  // Mutations are never aborted/replayed on a different route.
  if (readOnly && shouldSwitchToTunnel) {
    readinessTimer = setInterval(() => {
      if (superseded()) controller.abort()
    }, 50)
  }
  if (!readOnly || !hiveBases.length || !rest.length) return finish(runChain(bases))

  // Улей :443 и сота сразу. Кто ответил первым — тот и есть API. Таймаут Улья не ждём и не пишем.
  const hiveTry = runChain(hiveBases, { quietHive: true }).then(
    (res) => ({ ok: true, res }),
    (err) => ({ ok: false, err }),
  )
  const cellTry = runChain(rest).then(
    (res) => ({ ok: true, res }),
    (err) => ({ ok: false, err }),
  )
  return finish(new Promise((resolve, reject) => {
    let pending = 2
    let failure = null
    const done = (result) => {
      if (result.ok) {
        resolve(result.res)
        return
      }
      if (superseded()) {
        reject(result.err)
        return
      }
      failure = failure || result.err
      pending -= 1
      if (pending === 0) reject(failure || new Error('All public API bases failed'))
    }
    hiveTry.then(done)
    cellTry.then(done)
  }))
}

function tunnelHttpRequest({ method = 'GET', path: reqPath, headers = {}, body = null, timeout = 8000 }) {
  return backendHttpRequest({
    protocol: 'http',
    hostname: '10.66.66.1',
    port: 8000,
    path: reqPath,
    method,
    headers: { ...headers, Host: '10.66.66.1' },
    body,
    timeout,
  })
}

/** Любой HTTP-статус (включая 4xx) → resolve; сеть/таймаут → reject. */
function backendHttpRequest({
  protocol,
  hostname,
  port,
  path: reqPath,
  method = 'GET',
  headers = {},
  body = null,
  timeout = 20000,
  rejectUnauthorized,
  servername,
  signal,
}) {
  return new Promise((resolve, reject) => {
    const path = reqPath.startsWith('/') ? reqPath : `/${reqPath}`
    const hdrs = {}
    for (const [k, v] of Object.entries(headers || {})) {
      if (v == null) continue
      const key = String(k)
      // Не тащим чужой Content-Length — пересчитаем сами
      if (key.toLowerCase() === 'content-length') continue
      if (key.toLowerCase() === 'host') continue
      hdrs[key] = String(v)
    }
    for (const [k, v] of Object.entries(headers || {})) {
      if (k.toLowerCase() === 'host' && v != null) hdrs.Host = String(v)
    }

    let payload = null
    if (body != null && body !== '') {
      payload = typeof body === 'string' ? body : JSON.stringify(body)
      if (!Object.keys(hdrs).some((k) => k.toLowerCase() === 'content-type')) {
        hdrs['Content-Type'] = 'application/json'
      }
      hdrs['Content-Length'] = Buffer.byteLength(payload)
    }

    const opts = {
      hostname,
      port,
      path,
      method: String(method || 'GET').toUpperCase(),
      headers: hdrs,
      timeout,
      agent: protocol === 'https' ? httpsAgent : httpAgent,
      signal,
    }
    if (protocol === 'https') {
      opts.rejectUnauthorized = rejectUnauthorized !== false ? false : true
      if (servername) opts.servername = servername
    }

    const proto = protocol === 'https' ? https : http
    const req = proto.request(opts, (res) => {
      // A peer can close after headers/partial JSON. In that case IncomingMessage
      // emits an error instead of end; leaving it unhandled strands the API call.
      res.on('error', error => {
        error.requestDispatched = true
        reject(error)
      })
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const loc = res.headers.location
        const nextPath = loc.startsWith('http') ? new URL(loc).pathname + new URL(loc).search : loc
        backendHttpRequest({
          protocol,
          hostname,
          port,
          path: nextPath,
          method,
          headers,
          body,
          timeout,
          rejectUnauthorized,
          servername,
          signal,
        }).then(resolve).catch(reject)
        res.resume()
        return
      }
      let raw = ''
      res.on('data', (chunk) => { raw += chunk })
      res.on('end', () => {
        let data = raw
        try { data = JSON.parse(raw) } catch { /* plain text */ }
        // 4xx/5xx тоже resolve — иначе login 400 теряется и ломает fallback
        resolve({ status: res.statusCode || 0, data })
      })
    })
    let requestDispatched = false
    req.on('socket', socket => {
      if (req.reusedSocket) requestDispatched = true
      else socket.once(protocol === 'https' ? 'secureConnect' : 'connect', () => { requestDispatched = true })
    })
    req.on('error', error => {
      error.requestDispatched = requestDispatched
      reject(error)
    })
    req.on('timeout', () => {
      req.destroy(new Error(hostname === '10.66.66.1' ? 'Tunnel API timeout' : 'Public API timeout'))
    })
    if (payload != null) req.write(payload)
    req.end()
  })
}

function isOlcrtc2ApiPath(path) {
  return /\/olcrtc2-(config|heartbeat|room-failure)/.test(String(path || ''))
}

ipcMain.handle('tunnel-api-probe', async () => {
  try {
    const { probeTunnelHttp } = require('./vpn/wireguard')
    return { ok: await probeTunnelHttp(6000) }
  } catch {
    return { ok: false }
  }
})

ipcMain.handle('tunnel-api-request', async (_, payload) => {
  // Как Android: при поднятом WG API через 10.66.66.1; иначе / fallback — public HTTPS.
  // Важно: HTTP 4xx — не «сбой туннеля», а ответ API (вернуть в renderer).
  const p = payload || {}
  const opts = { ...p, timeout: p.timeout || 25_000 }
  const path = opts.path || ''
  const olcrtc2 = isOlcrtc2ApiPath(path)
  const tunnelTimeout = olcrtc2
    ? Math.max(opts.timeout || 90_000, 90_000)
    : Math.min(opts.timeout || 8000, vpnBootstrapMode ? 25_000 : 8000)
  const readOnly = /^(GET|HEAD)$/i.test(opts.method || 'GET')
  const paymentInit = String(path).split('?')[0] === '/api/payments/init'
  try {
    const recoverPublicRead = async (publicError) => {
      // Never replay payment/init or other mutations on a new transport: the
      // public server might have processed a POST before its response was lost.
      if (!readOnly || !wgApplied || olcrtc2) throw publicError
      try {
        const res = await tunnelHttpRequest({ ...opts, timeout: Math.max(tunnelTimeout, 12000) })
        if (res.status >= 200 && res.status < 500) {
          tunnelApiDown = false
          tunnelApiRetryAfter = 0
          return res
        }
      } catch { /* preserve the public failure if neither route recovered */ }
      throw publicError
    }

    // Временный канал ещё поднимается. Публичные адреса с этой сети молчат минутами,
    // поэтому вход не уходит туда, а коротко ждёт адаптер.
    if (!wgApplied && (vpnBootstrapMode || vpnConnectInFlight)) {
      for (let i = 0; i < 40 && !wgApplied; i++) await sleep(250)
      if (!wgApplied) {
        const err = new Error('временный канал ещё не готов')
        err.code = 'TUNNEL_DOWN'
        throw err
      }
    }
    // Во время капчи WG часто снят → public HTTPS ловит ECONNABORTED; ConfigSync/Update не долбим.
    if (captchaInProgress && !wgApplied) {
      const err = new Error('API paused during captcha')
      err.code = 'CAPTCHA_BUSY'
      throw err
    }
    // A connected socket may have delivered a mutation even if its response was
    // lost. Do not let the read retry/settle loop dispatch that mutation again.
    if (!readOnly) {
      if (paymentInit) {
        if (!wgApplied) {
          const err = new Error('VPN для оплаты не готов')
          err.code = 'TUNNEL_DOWN'
          throw err
        }
        return await tunnelHttpRequest({ ...opts, timeout: tunnelTimeout })
      }
      if (!wgApplied) {
        const bare = String(path).split('?')[0]
        if (bare === '/api/vpn/disconnect' || bare === '/api/users/logout') {
          const err = new Error('tunnel down')
          err.code = 'TUNNEL_DOWN'
          throw err
        }
        return await publicDirectRequest(opts)
      }
      // Маршрут 10.66.66.1 появляется чуть позже «tunnel ready» (браузерный туннель
      // возвращает управление до DNS). EHOSTUNREACH в этом окне — не отказ API.
      const routeSettling = Date.now() < wgRouteSettleUntil
      const maxPostAttempts = routeSettling ? 6 : 3
      let lastErr = null
      for (let attempt = 1; attempt <= maxPostAttempts; attempt++) {
        try {
          const res = await tunnelHttpRequest({ ...opts, timeout: tunnelTimeout })
          if (olcrtc2 && res.status >= 500) {
            const err = new Error(`Tunnel API HTTP ${res.status}`)
            err.code = 'OLCRTC_TUNNEL_ONLY'
            throw err
          }
          if (res.status >= 200 && res.status < 500) return res
          lastErr = new Error(`Tunnel API HTTP ${res.status}`)
        } catch (error) {
          const bare = String(path).split('?')[0]
          const closing = (bare === '/api/vpn/disconnect' || bare === '/api/users/logout')
            && /ECONNRESET|ECONNABORTED|EPIPE|socket hang up/i.test(String(error?.message || error))
          if (closing) {
            const err = new Error('tunnel down')
            err.code = 'TUNNEL_DOWN'
            throw err
          }
          if (olcrtc2 || error?.requestDispatched === true) throw error
          lastErr = error
        }
        if (attempt < maxPostAttempts) await sleep(routeSettling ? 500 * attempt : 400 * attempt)
      }
      throw lastErr || new Error('Tunnel API fail')
    }
    // Сразу после капчи / WG settle — только tunnel, без шума public fallback.
    if (Date.now() < apiQuietUntil && wgApplied && !tunnelApiDown) {
      try {
        const res = await tunnelHttpRequest({
          ...opts,
          timeout: olcrtc2 ? tunnelTimeout : Math.min(opts.timeout || 8000, 6000),
        })
        if (res.status >= 200 && res.status < 500) return res
      } catch { /* fall through to normal path */ }
    }

    const viaPublic = async () => {
      // Пока WireGuard поднят, бэкенд доступен только через 10.66.66.1.
      // Прямой обход с этой сети не отвечает.
      if (wgApplied) {
        let lastErr = null
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const res = await tunnelHttpRequest({ ...opts, timeout: Math.max(tunnelTimeout, 12000) })
            if (res.status >= 200 && res.status < 500) {
              tunnelApiDown = false
              tunnelApiRetryAfter = 0
              return res
            }
            lastErr = new Error(`Tunnel API HTTP ${res.status}`)
          } catch (error) {
            lastErr = error
          }
          if (attempt < 3) await sleep(400 * attempt)
        }
        throw lastErr || new Error('Tunnel API fail')
      }
      await ensurePublicApiBypass(sendLog, { force: true })
      return await publicDirectRequest({ ...opts, skipHive: true }).catch(recoverPublicRead)
    }

    if (wgApplied && tunnelApiDown && !olcrtc2) {
      if (Date.now() < tunnelApiRetryAfter) return await viaPublic()
      tunnelApiDown = false
    }

    if (wgApplied) {
      const settling = Date.now() < wgRouteSettleUntil
      const fragile = wgFullTunnelUpgradeInFlight || wgCredPhase || settling
      const maxAttempts = fragile ? 4 : 2
      let lastErr = null
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const res = await tunnelHttpRequest({
            ...opts,
            timeout: olcrtc2
              ? tunnelTimeout
              : fragile
                ? Math.min(opts.timeout || 8000, 5000)
                : tunnelTimeout,
          })
          if (res.status >= 200 && res.status < 500) {
            if (res.status >= 400) {
              sendLog(`[API] tunnel ${path} → HTTP ${res.status}`)
            }
            return res
          }
          // 5xx — olcrtc2 не уводим на public (БС + второй assign затирает комнату).
          if (olcrtc2) {
            sendLog(`[API] tunnel ${path} HTTP ${res.status} — без public fallback`)
            const err = new Error(`Tunnel API HTTP ${res.status}`)
            err.code = 'OLCRTC_TUNNEL_ONLY'
            throw err
          }
          if (fragile) {
            await sleep(400 * attempt)
            continue
          }
          if (shouldLogTunnelApiFallback()) {
            sendLog(`[API] tunnel HTTP ${res.status} — повтор через публичный API`)
          }
          return await viaPublic()
        } catch (e) {
          lastErr = e
          if (e?.code === 'OLCRTC_TUNNEL_ONLY') throw e
          const msg = String(e?.message || e)
          if (!olcrtc2 && !fragile && isTunnelApiRefused(e)) {
            tunnelApiDown = true
            tunnelApiRetryAfter = Date.now() + 30_000
            return await viaPublic()
          }
          // EACCES/ECONNABORTED — типично при WG reinstall (маршруты/адаптер мигают)
          const transient = /EHOSTUNREACH|ENETUNREACH|ECONNREFUSED|ECONNRESET|ECONNABORTED|EACCES|ETIMEDOUT|timeout|Tunnel API/i.test(msg)
          if (transient && attempt < maxAttempts) {
            if (!olcrtc2 && !fragile) await ensurePublicApiBypass(sendLog)
            await sleep(500 * attempt)
            continue
          }
          if (olcrtc2) {
            sendLog(`[API] tunnel 10.66.66.1 fail (olcrtc2, no public): ${msg}`)
            throw lastErr || e
          }
          if (fragile && transient) {
            sendLog('[API] tunnel ещё поднимается — ждём, без публичного API')
            await sleep(600 * attempt)
            continue
          }
          if (shouldLogTunnelApiFallback()) {
            sendLog(`[API] tunnel ${msg} — повтор через публичный API`)
          }
          try {
            return await viaPublic()
          } catch (pubErr) {
            const pubMsg = String(pubErr?.message || pubErr)
            if (/EACCES|ECONNABORTED|ECONNRESET|ETIMEDOUT/i.test(pubMsg) && attempt < maxAttempts) {
              await ensurePublicApiBypass(sendLog)
              await sleep(600 * attempt)
              continue
            }
            throw pubErr
          }
        }
      }
      if (olcrtc2) {
        sendLog(`[API] tunnel 10.66.66.1 fail (olcrtc2, no public): ${lastErr?.message || lastErr}`)
        throw lastErr || new Error('Tunnel API fail')
      }
      if (Date.now() < wgRouteSettleUntil && !tunnelApiDown) {
        const waitMs = Math.min(wgRouteSettleUntil - Date.now(), 8_000)
        if (waitMs > 200) await sleep(waitMs)
        try {
          const res = await tunnelHttpRequest({
            ...opts,
            timeout: Math.min(opts.timeout || 12_000, 12_000),
          })
          if (res.status >= 200 && res.status < 500) return res
        } catch { /* public ниже */ }
      }
      if (shouldLogTunnelApiFallback() && !isTunnelApiRefused(lastErr)) {
        sendLog(`[API] tunnel ${lastErr?.message || lastErr} — публичный API`)
      }
      return await viaPublic()
    }
    return await publicDirectRequest({ ...opts, shouldSwitchToTunnel: () => readOnly && !olcrtc2 && wgApplied }).catch(recoverPublicRead)
  } catch (error) {
    if (error?.code !== 'CAPTCHA_BUSY' && error?.code !== 'TUNNEL_DOWN') {
      const method = String(opts.method || 'GET').toUpperCase()
      const safePath = String(path).split('?')[0]
      sendLog(`[API] ${method} ${safePath} не выполнен: ${error?.message || error}`)
    }
    throw error
  }
})

ipcMain.handle('olcrtc2-api-via-socks', async (_, payload) => {
  return olcrtc2ApiViaSocks(payload || {})
})

function fetchJsonGet(url, hostHeader = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url)
    const isHttps = urlObj.protocol === 'https:'
    const proto = isHttps ? https : http
    const opts = isHttps
      ? {
          hostname: urlObj.hostname,
          port: urlObj.port || 443,
          path: urlObj.pathname + urlObj.search,
          rejectUnauthorized: false,
          servername: hostHeader || urlObj.hostname,
          headers: hostHeader ? { Host: hostHeader } : undefined,
        }
      : { hostname: urlObj.hostname, port: urlObj.port || 80, path: urlObj.pathname + urlObj.search }
    const req = proto.get(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchJsonGet(res.headers.location, hostHeader).then(resolve).catch(reject)
        res.resume()
        return
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`))
        res.resume()
        return
      }
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(45_000, () => {
      req.destroy(new Error('Update check timeout'))
    })
  })
}

function fetchGithubReleasesJson() {
  return new Promise((resolve, reject) => {
    const url = new URL(RELEASES_JSON_URL)
    // VPN включён: github.io идёт в туннель и успевает дольше, чем прямой обход с РФ.
    const timeoutMs = wgApplied ? 20_000 : GITHUB_OTA_TIMEOUT_MS
    const req = https.get({
      hostname: url.hostname,
      path: `${url.pathname}?_=${Date.now()}`,
      timeout: timeoutMs,
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`github.io HTTP ${res.statusCode}`))
        res.resume()
        return
      }
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve(body))
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(new Error('github.io OTA timeout'))
    })
  })
}

ipcMain.handle('open-latest-installer', async () => {
  try {
    const url = supportInstallerUrl(await fetchGithubReleasesJson(), process.platform, process.arch)
    if (!url) return false
    await shell.openExternal(url)
    return true
  } catch {
    return false
  }
})

ipcMain.handle('app-update-check', async (_, { version, platform } = {}) => {
  const plat = otaPlatform(platform)
  // github.io с РФ без туннеля висит до OTA timeout. Проверка пойдёт, когда VPN поднят.
  if (!wgApplied || captchaInProgress) {
    return null
  }
  try {
    let raw
    try {
      raw = await fetchGithubReleasesJson()
    } catch (e) {
      if (!(wgApplied && /timeout/i.test(String(e?.message || e)))) throw e
      await sleep(1500)
      raw = await fetchGithubReleasesJson()
    }
    const macArch = process.arch === 'arm64' ? 'arm64' : 'x64'
    const parsed = parseGithubOta(raw, plat, version, macArch)
    if (parsed.kind === 'available') {
      sendLog('[Update] check via github.io OK')
      return parsed
    }
    if (parsed.kind === 'current') {
      sendLog('[Update] github.io current')
      return null
    }
    sendLog('[Update] github.io unreadable')
  } catch (e) {
    sendLog(`[Update] github.io check fail: ${e?.message || e}`)
  }
  sendLog('[Update] check fail')
  return null
})

function downloadFileWithProgress(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    let urlObj
    try {
      urlObj = new URL(url)
    } catch (e) {
      reject(e)
      return
    }
    const isHttps = urlObj.protocol === 'https:'
    const proto = isHttps ? https : http
    const opts = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      timeout: 600_000,
    }
    if (isHttps) {
      opts.rejectUnauthorized = false
      if (urlObj.hostname === SERVER_IP_FALLBACK) {
        opts.servername = UPDATE_HOST
        opts.headers = { ...(opts.headers || {}), Host: UPDATE_HOST }
      }
    }
    const req = proto.get(opts, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const loc = res.headers.location
        const next = loc.startsWith('http') ? loc : `${urlObj.protocol}//${urlObj.host}${loc}`
        downloadFileWithProgress(next, destPath, onProgress).then(resolve).catch(reject)
        res.resume()
        return
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`))
        res.resume()
        return
      }
      const total = parseInt(res.headers['content-length'] || '0', 10)
      let received = 0
      const file = fs.createWriteStream(destPath)
      res.on('data', (chunk) => {
        received += chunk.length
        if (onProgress) {
          if (total > 0) onProgress(Math.min(99, Math.round((received / total) * 100)))
          else onProgress(Math.min(95, Math.round(received / (1024 * 1024)))) // без CL: грубо по МБ
        }
      })
      res.pipe(file)
      file.on('finish', () => file.close(() => resolve(destPath)))
      file.on('error', (err) => {
        fs.unlink(destPath, () => {})
        reject(err)
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy(new Error('Download timeout'))
    })
  })
}

ipcMain.handle('app-update-download', async (_, { url, filename, tunnelUrl, expectedSize }) => {
  try {
    const safeName = path.basename(filename || 'update.exe')
    const dest = path.join(app.getPath('temp'), safeName)
    const hivePath = String(tunnelUrl || '/api/updates/download/pc').trim() || '/api/updates/download/pc'
    const uniq = otaDownloadCandidates({
      githubUrl: url,
      vpnUp: !!wgApplied,
      tunnelOrigin: TUNNEL_API_ORIGIN,
      hiveDownloadPath: hivePath,
    })
    if (!uniq.length) {
      return { ok: false, error: 'Empty download URL' }
    }
    await ensurePublicApiBypass(sendLog)
    const sendProgress = (pct) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update-progress', pct)
      }
    }
    let lastErr = null
    for (const finalUrl of uniq) {
      const via = finalUrl.startsWith(TUNNEL_API_ORIGIN)
        ? 'tunnel'
        : finalUrl.includes(SERVER_IP_FALLBACK)
          ? 'public-ip'
          : 'public'
      sendLog(`[Update] download try ${via}: ${finalUrl}`)
      try {
        await downloadFileWithProgress(finalUrl, dest, sendProgress)
        assertValidPcInstaller(dest, expectedSize)
        sendProgress(100)
        return { ok: true, path: dest }
      } catch (e) {
        lastErr = e
        sendLog(`[Update] download ${via} fail: ${e?.message || e}`)
      }
    }
    return { ok: false, error: lastErr?.message || String(lastErr || 'download failed') }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
})

/**
 * OTA: отложенный запуск Setup ПОСЛЕ выхода Electron.
 *
 * Почему не spawn/Start-Process сразу:
 * 1) Job Object Electron убивает детей при app.exit
 * 2) Клиент requireAdministrator → Setup стартует без UAC-паузы
 * 3) NSIS customInit делает taskkill /IM "Silent VPN.exe" /T → если Setup ещё
 *    child клиента, /T убивает и сам установщик (100% → тишина)
 *
 * Bat: sleep → start Setup → когда Silent VPN.exe уже мёртв, /T безобиден.
 */
function scheduleMacUpdateAfterExit(filePath) {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs)) {
    return { ok: false, error: 'File not found' }
  }
  const logPath = path.join(app.getPath('temp'), 'silent-ota-launch.log')
  const shPath = path.join(app.getPath('temp'), `silent-ota-launch-${Date.now()}.sh`)
  const setup = abs.replace(/"/g, '')
  const lines = [
    '#!/bin/sh',
    `echo "$(date -Iseconds) waiting" > "${logPath.replace(/"/g, '')}"`,
    'sleep 3',
    `echo "$(date -Iseconds) opening" >> "${logPath.replace(/"/g, '')}"`,
    `open "${setup}"`,
    'rm -f "$0"',
    '',
  ]
  fs.writeFileSync(shPath, lines.join('\n'), { encoding: 'utf8', mode: 0o755 })
  sendLog(`[Update] scheduled mac launcher: ${shPath}`)
  const child = spawn('sh', [shPath], { detached: true, stdio: 'ignore' })
  child.unref()
  return { ok: true, batPath: shPath, logPath }
}

function scheduleLinuxUpdateAfterExit(filePath) {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs)) {
    return { ok: false, error: 'File not found' }
  }
  const logPath = path.join(app.getPath('temp'), 'silent-ota-launch.log')
  const shPath = path.join(app.getPath('temp'), `silent-ota-launch-${Date.now()}.sh`)
  const { readLinuxUpdateFormat, linuxUpdateScript } = require('./linuxUpdate')
  const current = String(process.env.APPIMAGE || '')
  const script = linuxUpdateScript({
    format: readLinuxUpdateFormat(abs), setup: abs, current, logPath,
    elevated: typeof process.getuid === 'function' && process.getuid() === 0,
    previousLauncher: current || process.execPath,
  })
  fs.writeFileSync(shPath, script, { encoding: 'utf8', mode: 0o755 })
  sendLog(`[Update] scheduled linux launcher: ${shPath}`)
  const child = spawn('sh', [shPath], { detached: true, stdio: 'ignore' })
  child.unref()
  return { ok: true, batPath: shPath, logPath }
}

async function killOrphanWdtt() {
  try {
    const spec = killOrphanWdttCmd()
    await execFileAsync(spec.cmd, spec.args, { windowsHide: true, timeout: 5000 })
  } catch { /* нет процесса */ }
}

function schedulePcInstallerAfterExit(filePath) {
  const abs = path.resolve(filePath)
  if (!fs.existsSync(abs)) {
    return { ok: false, error: 'File not found' }
  }
  const logPath = path.join(app.getPath('temp'), 'silent-ota-launch.log')
  const batPath = path.join(app.getPath('temp'), `silent-ota-launch-${Date.now()}.cmd`)
  const setup = abs.replace(/"/g, '')
  const logEsc = logPath.replace(/"/g, '')
  const bat = [
    '@echo off',
    `echo [%date% %time%] waiting > "${logEsc}"`,
    'ping -n 4 127.0.0.1 >nul',
    `echo [%date% %time%] starting >> "${logEsc}"`,
    `start "" "${setup}"`,
    `echo [%date% %time%] start done >> "${logEsc}"`,
    'ping -n 2 127.0.0.1 >nul',
    'del "%~f0" >nul 2>&1',
    '',
  ].join('\r\n')
  fs.writeFileSync(batPath, bat, 'utf8')
  sendLog(`[Update] scheduled launcher: ${batPath}`)
  try {
    fs.writeFileSync(logPath, `[${new Date().toISOString()}] bat=${batPath}\nsetup=${setup}\n`, 'utf8')
  } catch { /* ignore */ }

  // cmd /c start запускает bat в новом окне вне job; сам cmd сразу выходит
  const child = spawn(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/c', 'start', '', '/min', batPath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    },
  )
  child.once('error', (e) => {
    sendLog(`[Update] schedule launcher error: ${e?.message || e}`)
  })
  child.unref()
  return { ok: true, batPath, logPath }
}

ipcMain.handle('app-update-install', async (_, filePath) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: 'File not found' }
    }
    sendLog('[Update] stopping VPN before install…')
    vpnConnectSeq += 1
    if (!await cleanupVpnAsync()) {
      return { ok: false, error: 'Не удалось остановить VPN перед обновлением' }
    }
    await killOrphanWdtt()
    await sleep(300)

    sendLog('[Update] schedule installer after exit: ' + filePath)
    const scheduled = process.platform === 'linux'
      ? scheduleLinuxUpdateAfterExit(filePath)
      : process.platform === 'darwin'
        ? scheduleMacUpdateAfterExit(filePath)
        : schedulePcInstallerAfterExit(filePath)
    if (!scheduled.ok) {
      return { ok: false, error: scheduled.error || 'schedule failed' }
    }

    isQuitting = true
    // Сразу выходим — bat подождёт ~3с и запустит Setup уже без нашего дерева процессов
    setImmediate(() => {
      try { app.exit(0) } catch { app.quit() }
    })
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
})

app.whenReady().then(async () => {
  russianServices.configure(app.getPath('userData'))
  startRussianPolicyRefresh()
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('silentvpn', process.execPath, [path.resolve(process.argv[1])])
    }
  } else {
    app.setAsDefaultProtocolClient('silentvpn')
  }
  softTamperHints({ isPackaged: app.isPackaged, isDebugBuild, log: sendLog })

  vpnStartupRecovery = Promise.resolve(killOrphanWdtt()).then(async () => {
    if (process.platform === 'win32') {
      const { recoverIdleWindowsTunnel } = require('./vpn/wireguard')
      await recoverIdleWindowsTunnel(isDev, __dirname, sendLog)
    }
  }).catch(error => {
    sendLog(`[WG] Восстановление после предыдущего запуска: ${error?.message || error}`, 'E')
  })

  // Show the window before potentially slow firewall commands. The router still
  // waits for the shared preparation promise before creating its adapter.
  createWindow()
  createTray()
  warmVkExcludeIps()

  // One-shot Firewall allow for site-router (install + current path) so Windows
  // does not re-prompt on every VPN start. Non-fatal if netsh fails.
  if (process.platform === 'win32') {
    try {
      const resPath = app.isPackaged
        ? process.resourcesPath
        : path.join(__dirname, '../../resources')
      await require('./firewallAllow').ensureSilentVpnFirewallAllow(resPath, sendLog)
    } catch (e) {
      sendLog(`[FW] allow rules: ${e?.message || e}`)
    }
  }

})

let vpnQuitFlushDone = false
app.on('before-quit', (e) => {
  isQuitting = true
  try { app.releaseSingleInstanceLock() } catch { /* ignore */ }
  if (!vpnQuitFlushDone) {
    e.preventDefault()
    vpnConnectSeq += 1
    const pending = cleanupVpn()
    Promise.race([
      pending.catch(() => {}),
      new Promise((r) => setTimeout(r, 8000)),
    ]).finally(() => {
      vpnQuitFlushDone = true
      app.quit()
    })
    return
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
