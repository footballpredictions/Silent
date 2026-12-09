/**
 * WireGuard Windows: wireguard.exe + wintun.dll bundled в PC-клиенте (resources/wireguard/).
 * Устанавливает службу WireGuardTunnel$wg-turn через /installtunnelservice.
 */
const path = require('path')
const fs = require('fs')
const os = require('os')
const net = require('net')
const http = require('http')
const { exec, execSync, execFile, spawn } = require('child_process')
const { promisify } = require('util')
const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)
const browserRouter = require('./browserRouter')

const TUNNEL_NAME = 'wg-turn'
const TUNNEL_CONF_NAME = 'wg-turn.conf'
const SERVICE_NAME = `WireGuardTunnel$${TUNNEL_NAME}`
const STABLE_CONF_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'SilentVPN')
const STABLE_WG_DIR = path.join(STABLE_CONF_DIR, 'wireguard')
const IPV6_RESTORE_MARKER = path.join(STABLE_CONF_DIR, 'restore-ipv6.pending')
const FALLBACK_BACKEND_IP = '89.125.188.100'
/** DNS: Cloudflare+Yandex по умолчанию. Меню DNS — через options/config.dns_override. */
const WG_DNS = '1.1.1.1, 1.0.0.1, 77.88.8.8'
const {
  WG_MTU_DEFAULT,
  WG_MTU_GAME,
  resolveWgMtu,
} = require('./wgMtu')

function mtuFromConfText(confText, fallback = WG_MTU_DEFAULT) {
  const m = String(confText || '').match(/^\s*MTU\s*=\s*(\d+)/mi)
  const n = m ? Number(m[1]) : NaN
  return Number.isFinite(n) && n >= 1200 && n <= 1500 ? n : fallback
}

function pickDnsServers(value) {
  return String(value || '')
    .split(/[,;\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .join(', ')
}

function normalizeDnsValue(raw, override) {
  const fromOverride = pickDnsServers(override)
  if (fromOverride) return fromOverride
  const fromServer = pickDnsServers(raw)
  // Фильтр угроз на улье — единственный серверный DNS, который нельзя подменять.
  if (fromServer.split(/,\s*/).includes('10.66.66.1')) return fromServer
  // Как в 1.0.160: Cloudflare + Yandex. Серверный только-Яндекс ломал Telegram Desktop
  // (системный DNS), при том что Chrome/YouTube живут на DoH.
  return WG_DNS
}

let lastRuntimeDir = null
/** Физический шлюз до установки WG — для bypass API/админки при full tunnel. */
let savedPhysicalGateway = null
/** Сериализация stop/install — disconnect в фоне не гоняется с новым connect. */
let wgStopChain = Promise.resolve()
/** Сериализация bypass: параллельные delete+add → blackhole peer/VK и «нет интернета». */
let bypassChain = Promise.resolve()
/**
 * Поколение apply/connect. Фоновый stop (fast disconnect) не должен
 * Disable-NetAdapter после того, как уже стартовал новый туннель (Улей после соты).
 */
let wgApplyEpoch = 0

function beginWgApply() {
  wgApplyEpoch += 1
  return wgApplyEpoch
}

function currentWgApplyEpoch() {
  return wgApplyEpoch
}

function confCryptoIdentity(confText) {
  const text = String(confText || '')
  const priv = (text.match(/^\s*PrivateKey\s*=\s*(\S+)/m) || [])[1] || ''
  const pub = (text.match(/^\s*PublicKey\s*=\s*(\S+)/m) || [])[1] || ''
  if (!priv && !pub) return ''
  return `${priv}|${pub}`
}

function tunnelKeysMatch(confText) {
  const next = confCryptoIdentity(confText)
  const prev = confCryptoIdentity(lastStableConfText())
  return !!(next && prev && next === prev)
}

function lastStableConfText() {
  try {
    const p = path.join(STABLE_CONF_DIR, TUNNEL_CONF_NAME)
    if (!fs.existsSync(p)) return ''
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

function enqueueWgStop(fn) {
  const next = wgStopChain.then(fn, fn)
  wgStopChain = next.catch(() => {})
  return next
}

function enqueueBypass(fn) {
  const next = bypassChain.then(fn, fn)
  bypassChain = next.catch(() => {})
  return next
}

/** Дождаться завершения фонового stop (disconnect) перед новым install. */
function waitWgStopIdle() {
  return wgStopChain
}

function resourcesDir(isDev, dirname) {
  return isDev ? path.join(dirname, '../../resources') : process.resourcesPath
}

const SYSTEM_WG_DIR = 'C:\\Program Files\\WireGuard'

function findBundledDir(isDev, dirname) {
  const base = resourcesDir(isDev, dirname)
  const candidates = [
    path.join(base, 'wireguard'),
    base,
  ]
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'wireguard.exe'))) return dir
  }
  return null
}

function findWintunDll(dir) {
  if (!dir) return null
  const p = path.join(dir, 'wintun.dll')
  return fs.existsSync(p) ? p : null
}

async function wgExeVersion(dir) {
  const exe = path.join(dir || '', 'wireguard.exe')
  if (!fs.existsSync(exe)) return '0'
  try {
    const { stdout } = await execAsync(
      `powershell.exe -NoProfile -Command "(Get-Item -LiteralPath '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion"`,
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    )
    return String(stdout || '').trim() || '0'
  } catch {
    return '0'
  }
}

/** semver-ish: "1.1" > "1.0.1" > "0.5.3" */
function cmpVersion(a, b) {
  const pa = String(a || '0').split(/[^\d]+/).filter(Boolean).map(n => parseInt(n, 10) || 0)
  const pb = String(b || '0').split(/[^\d]+/).filter(Boolean).map(n => parseInt(n, 10) || 0)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

async function pickBestWgSource(isDev, dirname, send) {
  const candidates = []
  const bundled = findBundledDir(isDev, dirname)
  if (bundled) candidates.push({ dir: bundled, label: 'bundled' })
  if (fs.existsSync(path.join(SYSTEM_WG_DIR, 'wireguard.exe'))) {
    candidates.push({ dir: SYSTEM_WG_DIR, label: 'Program Files' })
  }
  // ProgramData — только цель копирования, не источник (залипает 0.5.3 / wintun.dll).
  let best = null
  for (const c of candidates) {
    const ver = await wgExeVersion(c.dir)
    if (!best || cmpVersion(ver, best.ver) > 0) {
      best = { ...c, ver }
    }
  }
  if (best) send?.(`[WG] WireGuard ${best.ver} ← ${best.label} (${best.dir})`)
  return best
}

// The privilege level of this Electron process cannot change while it runs.
let elevationCheck
async function isProcessElevated() {
  elevationCheck ??= execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    '$identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '$principal = [Security.Principal.WindowsPrincipal]::new($identity)',
    'if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }',
  ].join('; ')], { windowsHide: true, timeout: 5000 }).then(() => true, () => false)
  return elevationCheck
}

/**
 * WireGuardNT 1.x + wintun.dll в той же папке → служба падает SCM 7024.
 * wintun нужен только для legacy < 1.0.
 */
function cleanupLegacyWintun(dir, wgVer, send) {
  if (!dir || cmpVersion(wgVer, '1.0') < 0) return
  const wintun = path.join(dir, 'wintun.dll')
  if (!fs.existsSync(wintun)) return
  try {
    fs.unlinkSync(wintun)
    send?.('[WG] Удалён wintun.dll (WireGuardNT 1.x, иначе SCM 7024)')
  } catch (e) {
    send?.(`[WG] wintun.dll не удалить: ${e.message} — переключимся на Program Files`)
  }
}

/**
 * Если ProgramData залип на старом 0.5.3 (служба держит файл) —
 * снять службу и перезаписать бинарники с best (как делает установщик).
 */
async function forceRefreshProgramDataFrom(best, send) {
  if (!best?.dir || !(await isProcessElevated())) return false
  const stableVer = await wgExeVersion(STABLE_WG_DIR)
  if (!(cmpVersion(best.ver, stableVer) > 0)) return false

  send?.(`[WG] ProgramData ${stableVer} устарел → ${best.ver}, сбрасываю службу…`)
  const tryExe = [
    path.join(SYSTEM_WG_DIR, 'wireguard.exe'),
    path.join(best.dir, 'wireguard.exe'),
    path.join(STABLE_WG_DIR, 'wireguard.exe'),
  ]
  for (const exe of tryExe) {
    if (!fs.existsSync(exe)) continue
    try {
      await runCmdAsync(`"${exe}" /uninstalltunnelservice ${TUNNEL_NAME}`, path.dirname(exe))
    } catch { /* ignore */ }
  }
  await runCmdAsync(`sc stop "${SERVICE_NAME}"`)
  await runCmdAsync(`sc delete "${SERVICE_NAME}"`)

  fs.mkdirSync(STABLE_WG_DIR, { recursive: true })
  let copied = false
  for (const name of ['wireguard.exe', 'wg.exe']) {
    const src = path.join(best.dir, name)
    const dest = path.join(STABLE_WG_DIR, name)
    if (!fs.existsSync(src)) continue
    try {
      fs.copyFileSync(src, dest)
      copied = true
    } catch (e) {
      send?.(`[WG] refresh ${name}: ${e.message}`)
    }
  }
  if (copied) {
    cleanupLegacyWintun(STABLE_WG_DIR, best.ver, send)
    send?.(`[WG] ProgramData обновлён до ${await wgExeVersion(STABLE_WG_DIR)}`)
  }
  return copied
}

/**
 * Runtime для службы: актуальный wireguard.exe (1.1+ / WireGuardNT).
 * wintun.dll опционален (с 1.0 драйвер WireGuardNT, не Wintun).
 * Не залипаем на старом ProgramData 0.5.3 при reuse.
 */
async function prepareRuntimeDir(isDev, dirname, send, options = {}) {
  const best = await pickBestWgSource(isDev, dirname, send)
  if (!best) {
    send?.('[WG] Не найден wireguard.exe (resources/wireguard или Program Files\\WireGuard)')
    return null
  }

  await forceRefreshProgramDataFrom(best, send)

  const stableVer = await wgExeVersion(STABLE_WG_DIR)
  const reuse = options.reuse === true
    && fs.existsSync(path.join(STABLE_WG_DIR, 'wireguard.exe'))
    && cmpVersion(stableVer, best.ver) >= 0
    && !fs.existsSync(path.join(STABLE_WG_DIR, 'wintun.dll'))

  if (reuse) {
    cleanupLegacyWintun(STABLE_WG_DIR, stableVer, send)
    lastRuntimeDir = STABLE_WG_DIR
    send?.(`[WG] Runtime: ${STABLE_WG_DIR} (reuse ${stableVer})`)
    return STABLE_WG_DIR
  }

  // Program Files уже лучший и стабильный путь — служба может ссылаться туда напрямую.
  if (best.dir === SYSTEM_WG_DIR) {
    cleanupLegacyWintun(STABLE_WG_DIR, best.ver, send)
    lastRuntimeDir = SYSTEM_WG_DIR
    send?.(`[WG] Runtime: ${SYSTEM_WG_DIR} (system ${best.ver})`)
    return SYSTEM_WG_DIR
  }

  fs.mkdirSync(STABLE_WG_DIR, { recursive: true })
  for (const name of ['wireguard.exe', 'wg.exe']) {
    const src = path.join(best.dir, name)
    const dest = path.join(STABLE_WG_DIR, name)
    if (!fs.existsSync(src)) continue
    try {
      fs.copyFileSync(src, dest)
    } catch (e) {
      if (e.code === 'EBUSY' && fs.existsSync(dest)) {
        // Если в ProgramData старая версия и занята — лучше system, если есть.
        if (fs.existsSync(path.join(SYSTEM_WG_DIR, 'wireguard.exe'))
          && cmpVersion(await wgExeVersion(SYSTEM_WG_DIR), stableVer) > 0) {
          lastRuntimeDir = SYSTEM_WG_DIR
          send?.(`[WG] ${name} занят — переключаемся на Program Files`)
          return SYSTEM_WG_DIR
        }
        send?.(`[WG] ${name} занят службой — используем ${dest}`)
      } else if (fs.existsSync(dest)) {
        send?.(`[WG] ${name}: ${e.message} — используем существующий`)
      } else if (fs.existsSync(path.join(SYSTEM_WG_DIR, 'wireguard.exe'))) {
        lastRuntimeDir = SYSTEM_WG_DIR
        send?.(`[WG] Не удалось скопировать ${name} — Program Files`)
        return SYSTEM_WG_DIR
      } else {
        throw e
      }
    }
  }

  cleanupLegacyWintun(STABLE_WG_DIR, best.ver, send)

  const wintunSrc = findWintunDll(best.dir)
  if (wintunSrc && cmpVersion(best.ver, '1.0') < 0) {
    const wintunDest = path.join(STABLE_WG_DIR, 'wintun.dll')
    try {
      fs.copyFileSync(wintunSrc, wintunDest)
    } catch (e) {
      if (!(e.code === 'EBUSY' && fs.existsSync(wintunDest))) {
        send?.(`[WG] wintun.dll: ${e.message}`)
      }
    }
  } else if (cmpVersion(best.ver, '1.0') >= 0) {
    cleanupLegacyWintun(STABLE_WG_DIR, best.ver, send)
  }

  const copiedVer = await wgExeVersion(STABLE_WG_DIR)
  if (cmpVersion(copiedVer, best.ver) < 0) {
    if (fs.existsSync(path.join(SYSTEM_WG_DIR, 'wireguard.exe'))) {
      lastRuntimeDir = SYSTEM_WG_DIR
      send?.(`[WG] ProgramData ${copiedVer} < ${best.ver} — Program Files`)
      return SYSTEM_WG_DIR
    }
    lastRuntimeDir = best.dir
    send?.(`[WG] ProgramData не обновлён — runtime ${best.dir}`)
    return best.dir
  }

  if (cmpVersion(best.ver, copiedVer) > 0 && fs.existsSync(path.join(SYSTEM_WG_DIR, 'wireguard.exe'))) {
    lastRuntimeDir = SYSTEM_WG_DIR
    send?.(`[WG] ProgramData остался ${copiedVer}, берём system ${best.ver}`)
    return SYSTEM_WG_DIR
  }

  lastRuntimeDir = STABLE_WG_DIR
  send?.(`[WG] Runtime: ${STABLE_WG_DIR} (${copiedVer})`)
  return STABLE_WG_DIR
}

/** Async — не блокирует Electron main (иначе UI «Не отвечает» при bootstrap). */
async function runCmdAsync(cmd, cwd, timeoutMs = 45000) {
  try {
    const { stdout, stderr } = await execAsync(cmd, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    })
    return [stdout, stderr].filter(Boolean).join('\n').trim() || null
  } catch (e) {
    const out = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim()
    return out || null
  }
}

function isAccessDeniedOut(text) {
  return /access is denied|отказано в доступе|error:\s*5\b|недостаточно привилегий/i.test(String(text || ''))
}

function isAlreadyInstalledOut(text) {
  return /already installed and running/i.test(String(text || ''))
}

function isStartDenied1058(text) {
  return /\b1058\b|отключена|no enabled devices|не имеет включенных устройств/i.test(String(text || ''))
}

async function enableWgAdapters(send) {
  await psExecAsync(`
    Get-NetAdapter -ErrorAction SilentlyContinue |
      Where-Object {
        $_.Name -eq '${TUNNEL_NAME}'
      } |
      ForEach-Object {
        try { Enable-NetAdapter -Name $_.Name -Confirm:$false -ErrorAction Stop }
        catch { netsh.exe interface set interface name="$($_.Name)" admin=enabled 2>$null | Out-Null }
      }
  `)
}

async function queryWgService() {
  try {
    const { stdout } = await execAsync(`sc query "${SERVICE_NAME}"`, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    const out = String(stdout || '')
    const running = /\bSTATE\s*:\s*4\b/i.test(out)
      || /\bСостояние\s*:\s*4\b/i.test(out)
      || /\bRUNNING\b/i.test(out)
      || /\bРАБОТАЕТ\b/i.test(out)
    return { exists: true, running, out }
  } catch (e) {
    const out = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n')
    if (/1060|does not exist|не существует|не найден/i.test(out)) {
      return { exists: false, running: false, out }
    }
    return { exists: true, running: false, out }
  }
}

async function startWgService(send) {
  if (!await setWgServiceManual(send)) return { ok: false }
  await enableWgAdapters(send)
  try {
    await execAsync(`sc start "${SERVICE_NAME}"`, {
      windowsHide: true,
      timeout: 20000,
      encoding: 'utf8',
    })
    return { ok: true }
  } catch (e) {
    const msg = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim()
    if (/1056|already running|уже запущен/i.test(msg)) return { ok: true }
    if (isStartDenied1058(msg)) {
      send('[WG] sc start 1058 — адаптер был Disabled, включаем и повторяем')
      await enableWgAdapters(send)
      await sleep(1000)
      try {
        await execAsync(`sc start "${SERVICE_NAME}"`, {
          windowsHide: true,
          timeout: 20000,
          encoding: 'utf8',
        })
        return { ok: true }
      } catch (e2) {
        const msg2 = [e2.stdout, e2.stderr, e2.message].filter(Boolean).join('\n').trim()
        if (/1056|already running|уже запущен/i.test(msg2)) return { ok: true }
        if (msg2) send('[WG] sc start: ' + msg2.slice(0, 220))
        return { ok: false, out: msg2 }
      }
    }
    if (msg && !/1056|already running|уже запущен/i.test(msg)) {
      send('[WG] sc start: ' + msg.slice(0, 220))
    }
    if (isAccessDeniedOut(msg)) return { ok: false, accessDenied: true, out: msg }
    return { ok: false, out: msg }
  }
}

async function setWgServiceManual(send) {
  try {
    await execFileAsync('sc.exe', ['config', SERVICE_NAME, 'start=', 'demand'], {
      windowsHide: true, timeout: 8000,
    })
    return true
  } catch {
    send?.('[WG] Не удалось отключить автозапуск службы wg-turn', 'W')
    return false
  }
}

async function runWgInstall(wgExe, stableConf, runtimeDir, send) {
  send('[WG] Установка службы WireGuardTunnel$wg-turn...')
  await enableWgAdapters(send)
  const before = await queryWgService()
  if (before.running) {
    if (!await setWgServiceManual(send)) return { ok: false, out: '' }
    send('[WG] служба уже RUNNING — install пропускаем')
    return { ok: true, accessDenied: false, out: '' }
  }
  if (before.exists) {
    send('[WG] служба есть, но не RUNNING — старт без uninstall')
    const started = await startWgService(send)
    if (started.ok) return { ok: true, accessDenied: false, out: started.out || '' }
    send('[WG] старт не удался — переустановка службы…', 'W')
  }

  const uninstallOut = await runCmdAsync(`"${wgExe}" /uninstalltunnelservice ${TUNNEL_NAME}`, runtimeDir)
  if (uninstallOut && isAccessDeniedOut(uninstallOut)) {
    send('[WG] uninstall: Access is denied — нужны права администратора')
  }
  await sleep(800)
  const installOut = await runCmdAsync(`"${wgExe}" /installtunnelservice "${stableConf}"`, runtimeDir)
  if (installOut) send('[WG] install: ' + installOut.slice(0, 400))
  if (isAccessDeniedOut(installOut)) {
    return { ok: false, accessDenied: true, out: installOut }
  }
  if (isAlreadyInstalledOut(installOut)) {
    send('[WG] туннель уже стоит — Enable-NetAdapter + sc start, без повторного install')
    const started = await startWgService(send)
    return { ok: started.ok, accessDenied: !!started.accessDenied, out: installOut }
  }
  const started = await startWgService(send)
  return { ok: started.ok !== false, accessDenied: !!started.accessDenied, out: installOut }
}

/**
 * wg.exe syncconf понимает только ключи самого wg (не wg-quick).
 * Address/DNS/MTU → «Line unrecognized» → ложный fallback на uninstall/reinstall.
 */
function stripConfForSyncconf(confText) {
  const drop = new Set(['Address', 'DNS', 'MTU', 'PreUp', 'PostUp', 'PreDown', 'PostDown', 'SaveConfig', 'Table'])
  return normalizeWgConfText(confText)
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      if (!t || t.startsWith('[') || t.startsWith('#')) return true
      const eq = t.indexOf('=')
      if (eq <= 0) return true
      const key = t.slice(0, eq).trim()
      return !drop.has(key)
    })
    .join('\n')
}

async function trySyncConf(runtimeDir, stableConf, send) {
  const wgCli = path.join(runtimeDir, 'wg.exe')
  if (!fs.existsSync(wgCli)) return false
  const syncPath = path.join(STABLE_CONF_DIR, 'wg-turn.sync.conf')
  try {
    const raw = fs.readFileSync(stableConf, 'utf8')
    const forInstall = normalizeWgConfText(raw)
    fs.writeFileSync(stableConf, forInstall, 'utf8')
    const forSync = stripConfForSyncconf(forInstall)
    fs.writeFileSync(syncPath, forSync, 'utf8')
    await execFileAsync(wgCli, ['syncconf', TUNNEL_NAME, syncPath], {
      windowsHide: true,
      timeout: 12000,
    })
    send('[WG] syncconf OK (без переустановки службы)')
    return true
  } catch (e) {
    const msg = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim()
    if (/No such file or directory|cannot find|не найден/i.test(msg)) {
      send('[WG] syncconf пропущен — интерфейса ещё нет, ставим службу')
      return false
    }
    if (msg) send('[WG] syncconf: ' + msg.slice(0, 200))
    return false
  }
}

async function psExecAsync(script) {
  const file = path.join(os.tmpdir(), `silent-wg-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`)
  try {
    fs.writeFileSync(file, script, 'utf8')
    await execAsync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${file}"`, {
      windowsHide: true,
      timeout: 30000,
    })
  } catch { /* ignore */ } finally {
    try { fs.unlinkSync(file) } catch {}
  }
}

function isTunnelUp() {
  if (browserRouter.isActive()) return true
  try {
    const out = execSync(
      'powershell.exe -NoProfile -Command "Get-NetAdapter -EA SilentlyContinue | ? { $_.Name -eq \'wg-turn\' -and $_.Status -eq \'Up\' } | Select -First 1 -Expand Name"',
      { windowsHide: true, encoding: 'utf8', timeout: 10000 },
    )
    return !!out.trim()
  } catch {
    return false
  }
}

async function isTunnelUpAsync() {
  if (browserRouter.isActive()) return true
  try {
    const { stdout } = await execAsync(
      'powershell.exe -NoProfile -Command "Get-NetAdapter -EA SilentlyContinue | ? { $_.Name -eq \'wg-turn\' -and $_.Status -eq \'Up\' } | Select -First 1 -Expand Name"',
      { windowsHide: true, encoding: 'utf8', timeout: 10000 },
    )
    return !!String(stdout || '').trim()
  } catch {
    return false
  }
}

/** STATE : 4 = Running (текст локализован на RU Windows). */
function isServiceRunning() {
  if (browserRouter.isActive()) return true
  try {
    const out = execSync(`sc query "${SERVICE_NAME}"`, { encoding: 'utf8', windowsHide: true })
    if (/\bSTATE\s*:\s*4\b/i.test(out) || /\bСостояние\s*:\s*4\b/i.test(out)) return true
    return /\bRUNNING\b/i.test(out) || /\bРАБОТАЕТ\b/i.test(out)
  } catch {
    return false
  }
}

async function isServiceRunningAsync() {
  if (browserRouter.isActive()) return true
  try {
    const { stdout } = await execAsync(`sc query "${SERVICE_NAME}"`, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    const out = String(stdout || '')
    if (/\bSTATE\s*:\s*4\b/i.test(out) || /\bСостояние\s*:\s*4\b/i.test(out)) return true
    return /\bRUNNING\b/i.test(out) || /\bРАБОТАЕТ\b/i.test(out)
  } catch {
    return false
  }
}

/** Профиль Private + MTU с адаптера (из conf: 1200 или 1420 на server3). */
async function polishWgNetworkProfile(send, mtu = WG_MTU_DEFAULT) {
  const mtuNum = Number(mtu) || WG_MTU_DEFAULT
  try {
    await execAsync(
      `powershell.exe -NoProfile -Command "& { $a = Get-NetAdapter -EA SilentlyContinue | Where-Object { $_.Name -eq '${TUNNEL_NAME}' } | Select-Object -First 1; if ($a) { Set-NetConnectionProfile -InterfaceIndex $a.ifIndex -NetworkCategory Private -ErrorAction SilentlyContinue; netsh interface ipv4 set subinterface $a.ifIndex mtu=${mtuNum} store=persistent | Out-Null } }"`,
      { windowsHide: true, timeout: 12000 },
    )
    send?.(`[WG] Адаптер wg-turn: профиль Private, MTU ${mtuNum}`)
  } catch { /* ignore */ }
}

/** Сохранить default gateway до того, как WG перехватит маршруты. */
async function capturePhysicalGateway(send) {
  const prev = savedPhysicalGateway
  try {
    const { stdout } = await execAsync(
      `powershell.exe -NoProfile -Command "$r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $_.NextHop -ne '0.0.0.0' -and $_.InterfaceAlias -notmatch 'WireGuard|wg-turn' } | Sort-Object RouteMetric | Select-Object -First 1; if ($r) { $r | ConvertTo-Json -Compress }"`,
      { encoding: 'utf8', windowsHide: true, timeout: 12000 },
    )
    const out = String(stdout || '').trim()
    if (!out) {
      if (prev?.nextHop) return prev
      return null
    }
    const route = JSON.parse(out)
    if (!route?.NextHop || route.InterfaceIndex == null) {
      if (prev?.nextHop) return prev
      return null
    }
    savedPhysicalGateway = {
      nextHop: String(route.NextHop),
      ifIndex: Number(route.InterfaceIndex),
      alias: String(route.InterfaceAlias || ''),
    }
    send?.(`[WG] Шлюз до VPN: ${savedPhysicalGateway.nextHop} (${savedPhysicalGateway.alias || savedPhysicalGateway.ifIndex})`)
    flushLiveTurnIps(send)
    return savedPhysicalGateway
  } catch {
    return prev?.nextHop ? prev : null
  }
}

function prefixToMask(prefix) {
  const n = Math.min(32, Math.max(0, Number(prefix) || 32))
  if (n === 0) return '0.0.0.0'
  const mask = n === 32 ? 0xffffffff : ((0xffffffff << (32 - n)) >>> 0)
  return [
    (mask >>> 24) & 255,
    (mask >>> 16) & 255,
    (mask >>> 8) & 255,
    mask & 255,
  ].join('.')
}

function parseBypassTarget(raw) {
  const s = String(raw || '').trim()
  const m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?$/)
  if (!m) return null
  const ip = m[1]
  const prefix = m[2] != null ? Number(m[2]) : 32
  if (prefix < 0 || prefix > 32) return null
  return { ip, prefix, mask: prefixToMask(prefix), dest: `${ip}/${prefix}` }
}

function buildElevatedBypassBlock(ips) {
  const targets = [...new Set(ips.map(parseBypassTarget).filter(Boolean))]
  if (!targets.length) return ''
  const lines = targets.map(t =>
    `    cmd /c "route delete ${t.ip}" 2>$null | Out-Null\n`
    + `    cmd /c "route add ${t.ip} mask ${t.mask} $($phys.NextHop) metric 0 if $($phys.InterfaceIndex)" 2>$null | Out-Null\n`
    + `    Log "bypass ${t.dest} -> $($phys.NextHop) if $($phys.InterfaceIndex)"`,
  ).join('\n')
  return `
  if ($phys) {
${lines}
  }
`
}

function bypassRoutePs1Lines(ips, requireAll = false) {
  const targets = [...new Set(ips.map(parseBypassTarget).filter(Boolean))]
  if (!targets.length) return 'exit 0'
  const arr = targets.map(t => `@{ Ip='${t.ip}'; Mask='${t.mask}'; Dest='${t.dest}' }`).join(', ')
  // Важно: НЕ делать route delete до успешного add — параллельные bypass (Update/OTA)
  // сносили /32 peer+VK → full-tunnel blackhole → «нет интернета» при живых воркерах.
  return `
$BypassTargets = @(${arr})
$phys = $null
if ('${(savedPhysicalGateway?.nextHop || '').replace(/'/g, "''")}' -and ${savedPhysicalGateway?.ifIndex ?? 0}) {
  $phys = [PSCustomObject]@{ NextHop = '${(savedPhysicalGateway?.nextHop || '').replace(/'/g, "''")}'; InterfaceIndex = ${savedPhysicalGateway?.ifIndex ?? 0} }
}
if (-not $phys) {
  $phys = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object {
    $_.NextHop -ne '0.0.0.0' -and $_.InterfaceAlias -notmatch 'WireGuard|wg-turn'
  } | Sort-Object RouteMetric | Select-Object -First 1
}
if (-not $phys) { exit 2 }
$added = 0
foreach ($t in $BypassTargets) {
  $cur = Get-NetRoute -DestinationPrefix $t.Dest -ErrorAction SilentlyContinue |
    Where-Object { $_.NextHop -eq $phys.NextHop -and [int]$_.InterfaceIndex -eq [int]$phys.InterfaceIndex } |
    Select-Object -First 1
  if ($cur) { $added++; continue }
  cmd /c "route change $($t.Ip) mask $($t.Mask) $($phys.NextHop) metric 1 if $($phys.InterfaceIndex)" 2>$null | Out-Null
  $has = cmd /c "route print $($t.Ip)" 2>$null | Select-String -SimpleMatch $phys.NextHop
  if (-not $has) {
    cmd /c "route add $($t.Ip) mask $($t.Mask) $($phys.NextHop) metric 1 if $($phys.InterfaceIndex)" 2>$null | Out-Null
  }
  New-NetRoute -DestinationPrefix $t.Dest -NextHop $phys.NextHop -InterfaceIndex $phys.InterfaceIndex -RouteMetric 0 -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Out-Null
  Get-NetRoute -DestinationPrefix $t.Dest -ErrorAction SilentlyContinue | Where-Object {
    $_.NextHop -ne $phys.NextHop -or [int]$_.InterfaceIndex -ne [int]$phys.InterfaceIndex
  } | ForEach-Object {
    Remove-NetRoute -DestinationPrefix $_.DestinationPrefix -NextHop $_.NextHop -InterfaceIndex $_.InterfaceIndex -Confirm:$false -ErrorAction SilentlyContinue
  }
  if (Get-NetRoute -DestinationPrefix $t.Dest -ErrorAction SilentlyContinue | Where-Object { $_.NextHop -eq $phys.NextHop }) { $added++ }
  elseif (cmd /c "route print $($t.Ip)" 2>$null | Select-String -SimpleMatch $phys.NextHop) { $added++ }
}
if ($added -lt ${requireAll ? targets.length : 1}) { exit 1 }
exit 0
`
}

const turnBypassIps = new Set()
let pendingLiveTurnIps = []
let liveTurnTimer = null

function isPublicTurnIp(ip) {
  const parts = String(ip).split('.').map(Number)
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
  if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return false
  if (parts[0] === 192 && parts[1] === 168) return false
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return false
  return true
}

/** Строка кредов Teams: `TURN 91.231.135.154:19302, 95.163.34.139:19302`. */
function turnIpsFromLog(line) {
  const text = String(line || '')
  if (!/\bTURN\b|\bturns?:|turn_server\.urls/i.test(text)) return []
  const found = text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []
  const out = []
  for (const ip of found) {
    if (!isPublicTurnIp(ip) || out.includes(ip)) continue
    out.push(ip)
  }
  return out
}

function queueTurnIp(ip) {
  if (turnBypassIps.has(ip)) return 0
  turnBypassIps.add(ip)
  pendingLiveTurnIps.push(ip)
  return 1
}

function flushLiveTurnIps(send) {
  if (!savedPhysicalGateway?.nextHop || liveTurnTimer) return
  liveTurnTimer = setTimeout(() => {
    liveTurnTimer = null
    const batch = pendingLiveTurnIps.splice(0)
    if (batch.length) void addServerBypassRoutes(batch, send, { label: 'TURN' })
  }, 100)
}

function noteTurnEndpointFromLog(line, send) {
  const ips = turnIpsFromLog(line)
  let added = 0
  for (const ip of ips) added += queueTurnIp(ip)
  if (added) flushLiveTurnIps(send)
  return added
}

/** Явный маршрут через физический шлюз: IP или CIDR (x.x.x.x/n). */
async function addServerBypassRoutes(excludeIPs, send, options = {}) {
  return enqueueBypass(() => addServerBypassRoutesUnlocked(excludeIPs, send, options))
}

async function addServerBypassRoutesUnlocked(excludeIPs, send, options = {}) {
  const targets = [...new Set(
    (excludeIPs || []).map(parseBypassTarget).filter(Boolean).map(t => t.dest),
  )]
  if (!targets.length) return false
  if (!options.label || options.label === 'API' || options.label === 'TURN') {
    browserRouter.protectBypassTargets(targets)
  }
  const quiet = options.quiet === true
  const label = String(options.label || 'API').trim() || 'API'
  const chunkSize = 40
  let anyOk = false
  let allOk = true
  for (let i = 0; i < targets.length; i += chunkSize) {
    const chunk = targets.slice(i, i + chunkSize)
    const scriptPath = path.join(os.tmpdir(), `silent-wg-bypass-${Date.now()}-${i}.ps1`)
    const ps1 = `
$ErrorActionPreference = 'SilentlyContinue'
${bypassRoutePs1Lines(chunk, options.requireAll)}
`
    try {
      fs.writeFileSync(scriptPath, ps1, 'utf8')
      await execAsync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`, {
        windowsHide: true,
        timeout: Math.min(120000, 20000 + chunk.length * 400),
      })
      anyOk = true
    } catch (e) {
      const msg = String(e?.message || e)
      send?.(`[WG] Bypass ${label} chunk ${Math.floor(i / chunkSize) + 1}: повтор…`, 'W')
      try {
        await sleep(400)
        await execAsync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`, {
          windowsHide: true,
          timeout: Math.min(120000, 20000 + chunk.length * 400),
        })
        anyOk = true
        if (!quiet) send?.(`[WG] Bypass ${label} chunk ${Math.floor(i / chunkSize) + 1}: OK (retry)`)
      } catch {
        allOk = false
        send?.(`[WG] Bypass ${label} chunk ${Math.floor(i / chunkSize) + 1}: ${msg.slice(0, 120)}`, 'W')
      }
    } finally {
      try { fs.unlinkSync(scriptPath) } catch {}
    }
  }
  if (!anyOk || (options.requireAll && !allOk)) {
    send?.(`[WG] Bypass ${label} не применён`, 'W')
    return false
  }
  if (!quiet) {
    const preview = targets.length <= 6 ? targets.join(', ') : `${targets.slice(0, 6).join(', ')}…(+${targets.length - 6})`
    send?.(`[WG] Bypass ${label}: ${preview} → ${savedPhysicalGateway?.nextHop || 'шлюз'}`)
  }
  return true
}

/** Снять host/CIDR routes без сброса сохранённого физического шлюза. */
async function removeHostBypassRoutes(excludeIPs, send, epoch = null, options = {}) {
  const targets = [...new Set(
    (excludeIPs || []).map(parseBypassTarget).filter(Boolean),
  )]
  if (!targets.length) return
  if (options.physicalOnly) {
    const gateway = options.gateway || savedPhysicalGateway
    if (!gateway?.nextHop || !gateway?.ifIndex) return
    const prefixes = targets.map(t => `'${t.dest}'`).join(',')
    const scriptPath = path.join(os.tmpdir(), `silent-site-routes-remove-${Date.now()}.ps1`)
    try {
      fs.writeFileSync(scriptPath,
        `@(${prefixes}) | ForEach-Object { Remove-NetRoute -DestinationPrefix $_ -NextHop '${gateway.nextHop}' -InterfaceIndex ${gateway.ifIndex} -Confirm:$false -ErrorAction SilentlyContinue }`, 'utf8')
      await execAsync(
        `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
        { windowsHide: true, timeout: 120000 },
      ).catch(() => {})
    } finally {
      try { fs.unlinkSync(scriptPath) } catch {}
    }
    return
  }
  const scriptPath = path.join(os.tmpdir(), `silent-bypass-remove-${Date.now()}.ps1`)
  const lines = [
    ...targets.map(t => `cmd /c "route delete ${t.ip}" | Out-Null`),
    ...targets.map(t => `Remove-NetRoute -DestinationPrefix '${t.dest}' -Confirm:$false -ErrorAction SilentlyContinue`),
  ]
  try {
    fs.writeFileSync(scriptPath, lines.join('\n'), 'utf8')
    await execAsync(
      `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`,
      { windowsHide: true, timeout: 12000 },
    )
  } catch { /* один проход, не по маршруту */ }
  finally {
    try { fs.unlinkSync(scriptPath) } catch { /* ignore */ }
  }
  if (epoch != null && epoch !== wgApplyEpoch) return
  send?.(`[WG] Bypass host routes сняты: ${targets.length}`)
}

async function removeServerBypassRoutes(excludeIPs, send, epoch = null) {
  await removeHostBypassRoutes(excludeIPs, send, epoch)
  if (epoch != null && epoch !== wgApplyEpoch) return
  const list = (excludeIPs || []).filter(Boolean)
  if (list.length) {
    send?.(`[WG] Bypass API снят: ${list.join(', ')}`)
  }
  // Шлюз не сбрасываем здесь — нужен при reconnect/full tunnel.
}

async function applyWgDns(send, dnsValue = WG_DNS) {
  const servers = pickDnsServers(dnsValue)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!servers.length) return
  const psServers = servers.map((s) => `'${s.replace(/'/g, "''")}'`).join(',')
  try {
    await execAsync(
      `powershell.exe -NoProfile -Command "& { $a = Get-NetAdapter -EA SilentlyContinue | Where-Object { $_.Name -eq '${TUNNEL_NAME}' } | Select-Object -First 1; if ($a) { Set-DnsClientServerAddress -InterfaceIndex $a.ifIndex -ServerAddresses @(${psServers}) -ErrorAction SilentlyContinue } }"`,
      { windowsHide: true, timeout: 12000 },
    )
    send?.(`[WG] DNS на адаптере: ${servers.join(', ')}`)
  } catch { /* ignore */ }
}

async function finalizeTunnelUp(send, excludeIPs, subnetOnly, dnsValue = WG_DNS, mtu = WG_MTU_DEFAULT) {
  if (subnetOnly) return
  await polishWgNetworkProfile(send, mtu)
  await applyWgDns(send, dnsValue)
  await blockIpv6Leak(send)
  if (excludeIPs.length) {
    await addServerBypassRoutes(excludeIPs, send)
  }
}

async function logServiceState(send) {
  try {
    const { stdout } = await execAsync(`sc query "${SERVICE_NAME}"`, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
    })
    const out = String(stdout || '')
    const state = (out.match(/STATE\s*:\s*\d+\s+(\S+)/) || out.match(/Состояние\s*:\s*\d+\s+(\S+)/) || [])[1] || '?'
    send(`[WG] Служба ${SERVICE_NAME}: ${state}`)
  } catch {
    send(`[WG] Служба ${SERVICE_NAME} не найдена`)
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

/** TCP до шлюза API в туннеле. syncconf после соты часто оставляет 10.66.66.1 мёртвым. */
/** Один GET /api/health. Молчание — сота не проксирует вход, без повторов и без публичного обхода. */
function probeTunnelHttp(timeoutMs = 6000, target = {}) {
  const host = target.host || '10.66.66.1'
  const port = target.port || 8000
  return new Promise((resolve) => {
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      resolve(ok)
    }
    const req = http.get({
      host,
      port,
      path: '/api/health',
      timeout: timeoutMs,
    }, (res) => {
      res.resume()
      const status = res.statusCode || 0
      finish(status >= 200 && status < 500)
    })
    req.on('timeout', () => {
      req.destroy()
      finish(false)
    })
    req.on('error', () => finish(false))
  })
}

function probeTunnelGateway(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '10.66.66.1', port: 8000 })
    const timer = setTimeout(() => {
      sock.destroy()
      resolve(false)
    }, timeoutMs)
    sock.once('connect', () => {
      clearTimeout(timer)
      sock.destroy()
      resolve(true)
    })
    sock.once('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

async function waitForTunnelUp(maxMs = 30000, send, isCancelled = () => false) {
  const deadline = Date.now() + maxMs
  let enabled = false
  while (Date.now() < deadline && !isCancelled()) {
    if (await isServiceRunningAsync()) return true
    if (!enabled) {
      enabled = true
      await enableWgAdapters(send)
    }
    await sleep(300)
  }
  if (isCancelled()) return false
  const up = await isServiceRunningAsync()
  if (!up) await logServiceState(send)
  return up
}

async function waitForTunnelDown(maxMs = 15000, send) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (!(await isTunnelUpAsync()) && !(await isServiceRunningAsync())) return true
    await sleep(400)
  }
  const down = !(await isTunnelUpAsync()) && !(await isServiceRunningAsync())
  if (!down) {
    send?.('[WG] Туннель ещё не остановлен полностью')
    await logServiceState(send)
  }
  return down
}

/** WDTT слушает UDP :9000. Bind-probe быстрее и надёжнее netstat (локаль/права). */
async function isUdpPortListening(port, host = '127.0.0.1') {
  const dgram = require('dgram')
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4')
    let settled = false
    const done = (v) => {
      if (settled) return
      settled = true
      try { s.close() } catch { /* ignore */ }
      resolve(v)
    }
    s.once('error', (e) => {
      done(/EADDRINUSE/i.test(String(e?.message || e)))
    })
    try {
      s.bind(port, host, () => done(false))
    } catch {
      done(false)
    }
    setTimeout(() => done(false), 400)
  })
}

function waitForPort(host, port, timeoutMs = 8000) {
  return waitForWdttProxy(host, port, timeoutMs)
}

/**
 * Ждём локальный WDTT UDP :9000.
 * confPath: если задан — готовый GETCONF тоже ок (не для api-early!).
 */
async function waitForWdttProxy(host, port, timeoutMs = 60000, send, confPath = null) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isUdpPortListening(port, host)) {
      send?.('[WG] WDTT: UDP прокси слушает ' + host + ':' + port)
      return true
    }
    if (confPath && fs.existsSync(confPath)) {
      try {
        const text = fs.readFileSync(confPath, 'utf8')
        if (text.includes('[Interface]') && text.includes(`127.0.0.1:${port}`)) {
          send?.('[WG] WDTT: конфиг wg-turn.conf готов')
          return true
        }
      } catch { /* ignore */ }
    }
    await sleep(50)
  }
  send?.('[WG] WDTT: таймаут ожидания UDP ' + host + ':' + port)
  return false
}

/** Ждём освобождения UDP-порта после kill wdtt (иначе два libclient на 9000). */
async function waitForUdpPortFree(host, port, timeoutMs = 8000, send) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!(await isUdpPortListening(port, host))) {
      send?.('[WG] UDP ' + host + ':' + port + ' свободен')
      return true
    }
    await sleep(200)
  }
  send?.('[WG] UDP ' + host + ':' + port + ' всё ещё занят')
  return false
}

function copyStableConf(confPath) {
  fs.mkdirSync(STABLE_CONF_DIR, { recursive: true })
  const stable = path.join(STABLE_CONF_DIR, TUNNEL_CONF_NAME)
  const normalized = normalizeWgConfText(fs.readFileSync(confPath, 'utf8'))
  fs.writeFileSync(stable, normalized, 'utf8')
  return stable
}

async function isWgStillPresentAsync() {
  const service = await queryWgService()
  if (!service.exists) return false
  if (service.running) return true
  return isTunnelUpAsync()
}

/**
 * Win10 часто оставляет адаптер Up после sc stop / частичного uninstall —
 * маршруты 0.0.0.0/1 остаются → «нет интернета» пока не выключить вручную.
 */
async function disableWgAdapters(send, epoch = null) {
  if (epoch != null && epoch !== wgApplyEpoch) {
    send?.('[WG] Disable-NetAdapter отменён — уже новый connect')
    return
  }
  send?.('[WG] Адаптер wg-turn: попытка Disable-NetAdapter')
  try {
    await execAsync(
      `netsh interface set interface name="${TUNNEL_NAME}" admin=disabled`,
      { windowsHide: true, timeout: 4000 },
    )
  } catch {
    await psExecAsync(`Disable-NetAdapter -Name '${TUNNEL_NAME}' -Confirm:$false -ErrorAction SilentlyContinue`)
  }
}

async function stopWgServiceLocal(wgExe, runtimeDir, send) {
  await runCmdAsync(`sc.exe config "${SERVICE_NAME}" start= demand`, undefined, 8000)
  if (wgExe && fs.existsSync(wgExe)) {
    const out = await runCmdAsync(`"${wgExe}" /uninstalltunnelservice ${TUNNEL_NAME}`, runtimeDir, 6000)
    if (out && isAccessDeniedOut(out)) {
      send?.('[WG] uninstall: Access is denied')
      return { accessDenied: true }
    }
  }
  try {
    await execAsync(`sc stop "${SERVICE_NAME}"`, { windowsHide: true, timeout: 8000 })
  } catch { /* ignore */ }
  await sleep(600)
  try {
    await execAsync(`sc delete "${SERVICE_NAME}"`, { windowsHide: true, timeout: 8000 })
  } catch { /* ignore */ }
  await psExecAsync(`
    Get-CimInstance Win32_Process -Filter "Name='wireguard.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -match '[/]tunnelservice.*[\\/]SilentVPN[\\/]wg-turn\.conf' } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  `)
  return { accessDenied: false }
}

/** UAC-снятие туннеля — зеркало installTunnelElevated (нужно, если install был через RunAs). */
function uninstallTunnelElevated(wgExe, runtimeDir, send) {
  return new Promise((resolve) => {
    const logPath = path.join(STABLE_CONF_DIR, 'wg-uninstall.log')
    const scriptPath = path.join(STABLE_CONF_DIR, 'wg-uninstall.ps1')
    fs.mkdirSync(STABLE_CONF_DIR, { recursive: true })
    const exe = String(wgExe || '').replace(/'/g, "''")
    const ps1 = `
$log = '${logPath.replace(/'/g, "''")}'
function Log($m) { Add-Content -Path $log -Value $m -Encoding UTF8 }
Log "=== WG uninstall $(Get-Date -Format o) ==="
try {
  if (Test-Path '${exe}') {
    & '${exe}' /uninstalltunnelservice ${TUNNEL_NAME} 2>&1 | ForEach-Object { Log $_ }
  }
  sc.exe config '${SERVICE_NAME}' start= demand 2>&1 | ForEach-Object { Log $_ }
  sc.exe stop '${SERVICE_NAME}' 2>&1 | ForEach-Object { Log $_ }
  Start-Sleep -Milliseconds 800
  sc.exe delete '${SERVICE_NAME}' 2>&1 | ForEach-Object { Log $_ }
  Get-NetAdapter -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq '${TUNNEL_NAME}' } |
    ForEach-Object {
      Log "disable adapter $($_.Name) ($($_.Status))"
      try { Disable-NetAdapter -Name $_.Name -Confirm:$false -ErrorAction Stop }
      catch { netsh.exe interface set interface name="$($_.Name)" admin=disabled 2>&1 | ForEach-Object { Log $_ } }
    }
  Log "OK"
  exit 0
} catch {
  Log "ERROR: $_"
  exit 1
}
`
    fs.writeFileSync(scriptPath, ps1, 'utf8')
    send?.('[WG] Запрос UAC — снятие wg-turn (иначе Win10 оставляет туннель)…')

    const launcher = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command',
      `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${scriptPath.replace(/'/g, "''")}'`,
    ], { windowsHide: true })

    launcher.on('close', async (code) => {
      if (fs.existsSync(logPath)) {
        const log = fs.readFileSync(logPath, 'utf8').trim()
        log.split('\n').slice(-8).forEach((line) => { if (line.trim()) send?.('[WG] ' + line.trim()) })
      }
      if (code !== 0) {
        send?.('[WG] UAC отменён или uninstall не удался')
        resolve(false)
        return
      }
      resolve(!(await isWgStillPresentAsync()))
    })
    launcher.on('error', () => {
      send?.('[WG] Не удалось запустить UAC uninstall')
      resolve(false)
    })
  })
}

async function forceStopWireGuard(isDev, dirname, send) {
  const epoch = wgApplyEpoch
  return enqueueWgStop(async () => {
    if (epoch !== wgApplyEpoch) {
      send?.('[WG] stop отменён — уже новый connect')
      return
    }
    await browserRouter.stop()
    const alreadyDown = !(await isTunnelUpAsync()) && (await queryWgService()).exists === false
    if (alreadyDown) {
      // Нет службы/адаптера — не спамить «Остановка» при каждом olcrtc connect.
      return
    }

    send?.('[WG] Остановка туннеля...')

    const runtimeDir = lastRuntimeDir || STABLE_WG_DIR
    const wgExe = path.join(runtimeDir, 'wireguard.exe')

    // Сначала гасим адаптер — Windows сразу снимает «VPN включён»,
    // uninstall службы может идти ещё 10–20 с.
    if (epoch !== wgApplyEpoch) {
      send?.('[WG] stop отменён перед Disable-NetAdapter — новый connect')
      return
    }
    await disableWgAdapters(send, epoch)
    if (epoch !== wgApplyEpoch) {
      send?.('[WG] stop отменён до uninstall — новый connect')
      return
    }
    const first = await stopWgServiceLocal(wgExe, runtimeDir, send)

    if (!(await isWgStillPresentAsync())) {
      send?.('[WG] Туннель wg-turn снят')
      return
    }

    send?.('[WG] wg-turn ещё активен после stop — повтор…', 'W')
    if (epoch !== wgApplyEpoch) {
      send?.('[WG] stop отменён (повтор) — новый connect')
      return
    }
    await stopWgServiceLocal(wgExe, runtimeDir, send)
    await disableWgAdapters(send, epoch)
    await sleep(500)

    if (!(await isWgStillPresentAsync())) {
      send?.('[WG] Туннель wg-turn снят (повтор)')
      return
    }

    if (epoch !== wgApplyEpoch) {
      send?.('[WG] stop отменён (UAC) — новый connect')
      return
    }
    // Install мог пройти через elevated UAC, а Electron без админа — локальный uninstall молча no-op на Win10.
    if (!(await isProcessElevated()) || first.accessDenied) {
      const ok = await uninstallTunnelElevated(wgExe, runtimeDir, send)
      if (ok) {
        send?.('[WG] Туннель wg-turn снят (UAC)')
        return
      }
    } else {
      // Elevated, но адаптер залип (типично Win10) — ещё раз disable + uninstall
      await stopWgServiceLocal(wgExe, runtimeDir, send)
      await disableWgAdapters(send, epoch)
      await sleep(800)
      if (!(await isWgStillPresentAsync())) {
        send?.('[WG] Туннель wg-turn снят (hard disable)')
        return
      }
    }

    send?.(
      '[WG] Не удалось снять wg-turn — отключите адаптер в «Сетевые подключения» или запустите SilentVPN-Admin.bat',
      'E',
    )
    await logServiceState(send)
  })
}

async function stopWireGuardTunnel(isDev, dirname, send, excludeIPs = [], options = {}) {
  const epoch = wgApplyEpoch
  // Сначала туннель: иначе bypass снят, а /1+/1 остаются → нет интернета (Win10).
  await forceStopWireGuard(isDev, dirname, send)
  await restoreIpv6Leak(send)
  if (options.skipRoutes) return
  // Снятие bypass — в той же очереди stop, иначе waitWgStopIdle возвращается
  // раньше, новый туннель встаёт, а route delete догоняет и вырезает API/VK.
  await enqueueWgStop(async () => {
    if (epoch !== wgApplyEpoch) {
      send?.('[WG] bypass не снимаем — уже новый connect')
      return
    }
    await removeServerBypassRoutes(
      excludeIPs.length ? excludeIPs : [FALLBACK_BACKEND_IP],
      send,
      epoch,
    )
    if (epoch === wgApplyEpoch) {
      savedPhysicalGateway = null
    }
  })
}

async function recoverIdleWindowsTunnel(isDev, dirname, send) {
  const [service, adapterUp] = await Promise.all([queryWgService(), isTunnelUpAsync()])
  if (!service.exists && !adapterUp && !fs.existsSync(IPV6_RESTORE_MARKER)) return
  send?.('[WG] Снимаем wg-turn, оставшийся после завершения приложения')
  await forceStopWireGuard(isDev, dirname, send)
  await restoreIpv6Leak(send)
}

function buildWgConfigFromApi(config, listenPort = 9000) {
  const priv = (config.wg_private_key || '').trim()
  const pub = (config.server_public_key || '').trim()
  if (!priv || !pub) return null
  const addr = (config.wg_address || config.assigned_ip || '').trim()
  if (!addr) return null
  const dns = normalizeDnsValue(config.wg_dns || config.dns, config.dns_override)
  const mtu = resolveWgMtu(config)
  return `[Interface]
PrivateKey = ${priv}
Address = ${addr}
DNS = ${dns}
MTU = ${mtu}

[Peer]
PublicKey = ${pub}
Endpoint = 127.0.0.1:${listenPort}
AllowedIPs = 0.0.0.0/0
PersistentKeepalive = 25
`
}

/** Windows WireGuard tunnel падает (exit 10), если маршрутов слишком много. */
const MAX_WINDOWS_ALLOWED_ROUTES = 32

function countAllowedRoutes(allowedIPsValue) {
  return allowedIPsValue.split(',').map(s => s.trim()).filter(Boolean).length
}

/** wg.exe syncconf на Windows требует «Key = value» (с пробелами). Сервер иногда шлёт Address=… */
function normalizeWgConfText(conf) {
  const known = new Set([
    'PrivateKey', 'Address', 'DNS', 'MTU', 'PublicKey', 'Endpoint',
    'AllowedIPs', 'PersistentKeepalive', 'PresharedKey', 'ListenPort',
  ])
  return String(conf || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => {
      const trimmed = line.trimEnd()
      const eq = trimmed.indexOf('=')
      if (eq <= 0) return trimmed
      const key = trimmed.slice(0, eq).trim()
      if (!known.has(key)) return trimmed
      const val = trimmed.slice(eq + 1).trim()
      const indent = line.match(/^(\s*)/)?.[1] || ''
      return `${indent}${key} = ${val}`
    })
    .join('\n')
}

function buildAllowedIPsForWindows(excludeIPs, send) {
  // Windows WireGuard:
  // - 0.0.0.0/0 → WFP kill-switch режет WDTT→VK (EACCES), даже с bypass /32
  // - CIDR-exclude 1 IP ≈32 маршрута → 1–2 Мбит, YouTube не грузится
  // - 0.0.0.0/1 + 128.0.0.0/1 = весь IPv4 БЕЗ kill-switch (2 маршрута);
  //   peer/API/VK держим на физ. NIC через addServerBypassRoutes (/32).
  // IPv6 НЕ кладём в AllowedIPs: иначе Happy Eyeballs висит в мёртвом туннеле.
  // Утечку режет blockIpv6Leak() (blackhole), как Linux helper.
  void excludeIPs
  send?.('[WG] AllowedIPs = 0.0.0.0/1, 128.0.0.0/1 (full без kill-switch; API/VK bypass)')
  return '0.0.0.0/1, 128.0.0.0/1'
}

/** К WG Address добавить ULA — иначе Windows не ставит IPv6 AllowedIPs. */
function ensureWgIpv6Address(confText) {
  const text = String(confText || '')
  const m = text.match(/^\s*Address\s*=\s*(.+)$/m)
  if (!m) return text
  const cur = m[1].trim()
  if (/:[0-9a-fA-F]/.test(cur) || cur.includes('::')) return text
  return text.replace(/^\s*Address\s*=\s*.+$/m, `Address = ${cur}, fd00:67:67::2/128`)
}

/**
 * Как Linux ipv6-block: без :: в AllowedIPs, blackhole default + выкл RA/Teredo.
 * Иначе Gemini на Wi‑Fi уходит мимо Сервера 4 (Android VPN режет IPv6 сам).
 */
async function blockIpv6Leak(send) {
  // Remember that the physical bindings need restoring even after a crash.
  fs.mkdirSync(STABLE_CONF_DIR, { recursive: true })
  fs.writeFileSync(IPV6_RESTORE_MARKER, '')
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    "netsh interface teredo set state disabled | Out-Null",
    "netsh interface 6to4 set state disabled | Out-Null",
    "netsh interface isatap set state disabled | Out-Null",
    // Жёстко: снять IPv6 с Wi‑Fi/Ethernet (Android VPN делает это сам).
    // Иначе Chrome DoH/Happy Eyeballs уходят мимо Сервера 4 → Gemini мёртв на ПК.
    "Get-NetAdapter | Where-Object {",
    "  $_.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'WireGuard|Wintun|Loopback'",
    "  -and $_.Name -notmatch 'WireGuard|wg-turn|Loopback'",
    "} | ForEach-Object {",
    "  Disable-NetAdapterBinding -Name $_.Name -ComponentID ms_tcpip6 -ErrorAction SilentlyContinue",
    "}",
    "Get-NetIPInterface -AddressFamily IPv6 | Where-Object {",
    "  $_.InterfaceAlias -notmatch 'Loopback|WireGuard|wg-turn|isatap|Teredo|6to4'",
    "} | ForEach-Object {",
    "  Set-NetIPInterface -InterfaceIndex $_.InterfaceIndex -RouterDiscovery Disabled -ErrorAction SilentlyContinue",
    "}",
    "Get-NetRoute -AddressFamily IPv6 -DestinationPrefix '::/0' -ErrorAction SilentlyContinue | Where-Object {",
    "  $_.InterfaceAlias -notmatch 'Loopback'",
    "} | Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue",
    "$loop = Get-NetIPInterface -AddressFamily IPv6 | Where-Object { $_.InterfaceAlias -match 'Loopback' } | Select-Object -First 1",
    "if ($loop) {",
    "  New-NetRoute -DestinationPrefix '::/0' -InterfaceIndex $loop.InterfaceIndex -NextHop '::1' -RouteMetric 1 -Publish No -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Out-Null",
    "}",
    "Write-Output 'ok'",
  ].join('; ')
  try {
    const { stdout } = await execAsync(
      `powershell.exe -NoProfile -NonInteractive -Command "${ps.replace(/"/g, '\\"')}"`,
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    )
    if (String(stdout || '').includes('ok')) {
      send?.('[WG] IPv6 leak blocked (ms_tcpip6 off + blackhole)')
    } else {
      send?.('[WG] IPv6 block: нет подтверждения', 'W')
    }
  } catch (e) {
    send?.('[WG] IPv6 block: ' + (e.message || e), 'W')
  }
}

async function restoreIpv6Leak(send) {
  const pending = fs.existsSync(IPV6_RESTORE_MARKER)
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$blackhole = @(Get-NetRoute -AddressFamily IPv6 -DestinationPrefix '::/0' -ErrorAction SilentlyContinue | Where-Object {",
    "  $_.InterfaceAlias -match 'Loopback' -and $_.NextHop -eq '::1'",
    "})",
    ...(pending ? [] : ["if (-not $blackhole) { exit 0 }"]),
    "Get-NetAdapter | Where-Object {",
    "  $_.InterfaceDescription -notmatch 'WireGuard|Wintun|Loopback'",
    "  -and $_.Name -notmatch 'WireGuard|wg-turn|Loopback'",
    "} | ForEach-Object {",
    "  Enable-NetAdapterBinding -Name $_.Name -ComponentID ms_tcpip6 -ErrorAction SilentlyContinue",
    "}",
    "Get-NetIPInterface -AddressFamily IPv6 | Where-Object {",
    "  $_.InterfaceAlias -notmatch 'Loopback|WireGuard|wg-turn'",
    "} | ForEach-Object {",
    "  Set-NetIPInterface -InterfaceIndex $_.InterfaceIndex -RouterDiscovery Controlled -ErrorAction SilentlyContinue",
    "}",
    "$blackhole | Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue",
    "Write-Output 'ok'",
  ].join('; ')
  try {
    const { stdout } = await execAsync(
      `powershell.exe -NoProfile -NonInteractive -Command "${ps.replace(/"/g, '\\"')}"`,
      { encoding: 'utf8', windowsHide: true, timeout: 20000 },
    )
    if (String(stdout || '').includes('ok')) {
      if (pending) fs.unlinkSync(IPV6_RESTORE_MARKER)
      send?.('[WG] IPv6 restored (ms_tcpip6 on)')
    }
  } catch (e) {
    send?.('[WG] IPv6 restore: ' + (e.message || e), 'W')
  }
}

function generateExclusionAllowedIPs(excludeIPs) {
  const ipToNum = ip => ip.split('.').reduce((a, b) => (a << 8 | Number(b)) >>> 0, 0)
  const numToIp = n => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].join('.')

  function cidrExclude(netNum, prefix, excludeNum) {
    const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0)
    if ((excludeNum & mask) !== (netNum & mask)) return [[netNum, prefix]]
    if (prefix === 32) return []
    const np = prefix + 1
    const left = netNum
    const right = (netNum | (1 << (31 - prefix))) >>> 0
    const nm = ((0xffffffff << (32 - np)) >>> 0)
    if ((excludeNum & nm) === (left & nm)) return [...cidrExclude(left, np, excludeNum), [right, np]]
    return [[left, np], ...cidrExclude(right, np, excludeNum)]
  }

  let networks = [[0, 0]]
  for (const ip of excludeIPs) {
    networks = networks.flatMap(([net, pfx]) => cidrExclude(net, pfx, ipToNum(ip)))
  }
  return networks.map(([n, p]) => `${numToIp(n)}/${p}`).join(', ')
}

function installTunnelElevated(wgExe, stableConf, runtimeDir, send, excludeIPs = [], subnetOnly = false, isCancelled = () => false) {
  return new Promise((resolve) => {
    const logPath = path.join(STABLE_CONF_DIR, 'wg-install.log')
    const scriptPath = path.join(STABLE_CONF_DIR, 'wg-install.ps1')
    fs.mkdirSync(STABLE_CONF_DIR, { recursive: true })
    const bypassPs1 = subnetOnly ? '' : buildElevatedBypassBlock(excludeIPs)

    const ps1 = `
$log = '${logPath.replace(/'/g, "''")}'
function Log($m) { Add-Content -Path $log -Value $m -Encoding UTF8 }
Log "=== WG install $(Get-Date -Format o) ==="
try {
  $phys = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object {
    $_.NextHop -ne '0.0.0.0' -and $_.InterfaceAlias -notmatch 'WireGuard|wg-turn'
  } | Sort-Object RouteMetric | Select-Object -First 1
  if ($phys) { Log "gateway=$($phys.NextHop) if=$($phys.InterfaceAlias)" }
  & '${wgExe.replace(/'/g, "''")}' /uninstalltunnelservice ${TUNNEL_NAME} 2>&1 | ForEach-Object { Log $_ }
  $out = & '${wgExe.replace(/'/g, "''")}' /installtunnelservice '${stableConf.replace(/'/g, "''")}' 2>&1
  $out | ForEach-Object { Log $_ }
  if ($LASTEXITCODE -ne 0) { Log "install exit=$LASTEXITCODE"; exit $LASTEXITCODE }
  sc.exe config '${SERVICE_NAME}' start= demand 2>&1 | ForEach-Object { Log $_ }
  if ($LASTEXITCODE -ne 0) {
    & '${wgExe.replace(/'/g, "''")}' /uninstalltunnelservice ${TUNNEL_NAME} 2>&1 | ForEach-Object { Log $_ }
    exit 1
  }
  Start-Sleep -Milliseconds 400
${bypassPs1}
  Log "OK"
  exit 0
} catch {
  Log "ERROR: $_"
  exit 1
}
`
    fs.writeFileSync(scriptPath, ps1, 'utf8')
    send('[WG] Запрос UAC — нажмите «Да» для установки WireGuard...')

    const launcher = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command',
      `Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${scriptPath.replace(/'/g, "''")}'`,
    ], { windowsHide: true })

    launcher.on('close', async (code) => {
      if (fs.existsSync(logPath)) {
        const log = fs.readFileSync(logPath, 'utf8').trim()
        log.split('\n').slice(-6).forEach(line => { if (line.trim()) send('[WG] ' + line.trim()) })
      }
      if (code !== 0) {
        send('[WG] UAC отменён или установка не удалась')
        resolve(false)
        return
      }
      resolve(await waitForTunnelUp(35000, send, isCancelled))
    })

    launcher.on('error', () => {
      send('[WG] Не удалось запустить UAC')
      resolve(false)
    })
  })
}

async function applyWireGuardConfig(confPath, isDev, dirname, send, excludeIPs = [], options = {}) {
  // Отдать event loop UI (иначе клик тумблера → «Не отвечает» на секунду)
  await sleep(0)
  await waitWgStopIdle()
  if (options.isCancelled?.()) return false
  const skipWdttWait = options.skipWdttWait === true
  const subnetOnly = options.subnetOnly === true
  const skipForceStop = options.skipForceStop === true
  const reuseRuntime = options.reuseRuntime === true
  // Gateway в фоне — не блокировать install (как origin: sync без await-цепочки)
  const gatewayPromise = excludeIPs.length || options.browserRouting ? capturePhysicalGateway(send) : Promise.resolve(null)
  const runtimeDir = await prepareRuntimeDir(isDev, dirname, send, { reuse: reuseRuntime })
  if (options.isCancelled?.()) return false
  if (!runtimeDir) {
    send('[WG] Нет wireguard.exe / wintun.dll — переустановите Silent VPN')
    return false
  }

  const wgExe = path.join(runtimeDir, 'wireguard.exe')
  send(`[WG] wireguard.exe: ${wgExe}`)

  let resolvedDns = WG_DNS
  let resolvedMtu = WG_MTU_DEFAULT
  if (fs.existsSync(confPath)) {
    try {
      let conf = fs.readFileSync(confPath, 'utf8')
      resolvedMtu = mtuFromConfText(conf)
      const allowed = subnetOnly
        ? '10.66.66.0/24'
        : buildAllowedIPsForWindows(excludeIPs, send)
      if (subnetOnly) {
        send?.('[WG] AllowedIPs = 10.66.66.0/24 (bootstrap/cred: только API)')
        // DNS через WG при split-route ломает резолв на Windows → «нет интернета»
        conf = conf.replace(/^\s*DNS\s*=.*\r?\n/m, '')
      } else {
        const isFull = allowed === '0.0.0.0/0' || allowed.startsWith('0.0.0.0/1')
        send?.(`[WG] AllowedIPs = ${isFull ? allowed + ' (полный туннель)' : allowed.slice(0, 72) + (allowed.length > 72 ? '…' : '') + ' (split, сервер вне туннеля)'}`)
        const dnsLine = conf.match(/^\s*DNS\s*=\s*(.+)$/m)
        const dns = normalizeDnsValue(dnsLine ? dnsLine[1] : '', options.dnsOverride)
        resolvedDns = dns
        conf = conf.replace(/^\s*DNS\s*=.*\r?\n/m, '')
        conf = conf.replace(
          /(\[Interface\][^\[]*)/,
          m => `${m.trimEnd()}\nDNS = ${dns}\n`,
        )
        send?.(`[WG] DNS = ${dns}`)
      }
      conf = conf.replace(/AllowedIPs\s*=\s*.+/, `AllowedIPs = ${allowed}`)
      conf = normalizeWgConfText(conf)
      fs.writeFileSync(confPath, conf, 'utf8')
    } catch (e) {
      send('[WG] AllowedIPs: ' + e.message)
    }
  }

  if (!skipWdttWait) {
    send('[WG] Ожидание WDTT...')
    await waitForPort('127.0.0.1', 9000, 8000)
  } else {
    send('[WG] WDTT активен, поднимаем WireGuard...')
  }

  if (options.isCancelled?.()) return false
  if (options.browserRouting) {
    if (!(await isProcessElevated())) {
      send('[WG] Для раздельных правил запустите SilentVPN-Admin.bat', 'E')
      return false
    }
    const gateway = await gatewayPromise
    if (options.isCancelled?.()) return false
    await forceStopWireGuard(isDev, dirname, send)
    if (options.isCancelled?.()) return false
    try {
      await browserRouter.start({
        conf: fs.readFileSync(confPath, 'utf8'), gateway, send,
        protectedTargets: excludeIPs,
        resourcesPath: isDev ? path.resolve(dirname, '../../resources') : process.resourcesPath,
        initialPolicy: { ...options.browserPolicy, dns: subnetOnly ? [] : String(resolvedDns).split(/[,\s]+/).filter(Boolean) },
        isCancelled: options.isCancelled,
        fullTunnel: !subnetOnly,
      })
      if (options.isCancelled?.()) return false
      send(subnetOnly
        ? '[WG] Временный туннель активен (только API, без установки службы)'
        : '[WG] Туннель с независимыми правилами браузеров активен')
      if (!subnetOnly) {
        // DNS, IPv6 и обходные маршруты не держат экран: воркеры уже гоняют трафик.
        void finalizeTunnelUp(send, excludeIPs, false, resolvedDns, resolvedMtu).catch((error) => {
          send('[WG] ' + (error?.message || error), 'E')
        })
      }
      // Адаптер уже есть, а маршрут до 10.66.66.1 — ещё нет. Не отдавать «готов»,
      // пока первый TCP в шлюз не проходит, иначе профиль и connect ловят EHOSTUNREACH.
      const routeDeadline = Date.now() + 8000
      while (Date.now() < routeDeadline && !options.isCancelled?.()) {
        if (await probeTunnelGateway(800)) break
        await sleep(300)
      }
      return true
    } catch (error) {
      send('[WG] ' + (error?.message || error), 'E')
      // Служба после неудачного адаптера — это как раз зависание выхода:
      // установка WireGuardTunnel$wg-turn идёт десятки секунд и спорит со снятием.
      return false
    }
  }

  // sc query быстрее Get-NetAdapter
  const serviceUp = await isServiceRunningAsync()
  const incomingConf = fs.existsSync(confPath) ? fs.readFileSync(confPath, 'utf8') : ''
  const oldIdentity = confCryptoIdentity(lastStableConfText())
  const newIdentity = confCryptoIdentity(incomingConf)
  const cryptoChanged = !!(oldIdentity && newIdentity && oldIdentity !== newIdentity)
  if (cryptoChanged) {
    send('[WG] ключи/peer сменились — полная переустановка, не syncconf')
  }
  const stableConf = copyStableConf(confPath)
  send(`[WG] Конфиг: ${stableConf}`)

  // Windows syncconf НЕ меняет PrivateKey/PublicKey/AllowedIPs.
  // leftover служба после соты + syncconf на Улей → мёртвый 10.66.66.1 и leak (страна РФ).
  const adapterUp = await isTunnelUpAsync()
  const allowSyncconf = skipForceStop && serviceUp && adapterUp && !cryptoChanged
  if (allowSyncconf) {
    if (await trySyncConf(runtimeDir, stableConf, send)) {
      await gatewayPromise
      await finalizeTunnelUp(send, excludeIPs, subnetOnly, resolvedDns, resolvedMtu)
      await sleep(400)
      if (subnetOnly || await probeTunnelGateway()) {
        send('[WG] Туннель активен (syncconf)')
        if (!subnetOnly) send('[WG] tunnel API 10.66.66.1:8000 ok')
        return true
      }
      send('[WG] syncconf: 10.66.66.1:8000 мёртв — полная переустановка', 'W')
    } else {
      send?.('[WG] syncconf не удался — переустановка службы…', 'W')
    }
    if (options.isCancelled?.()) return false
    await forceStopWireGuard(isDev, dirname, send)
    await sleep(200)
  } else if (serviceUp || (await isTunnelUpAsync())) {
    if (options.isCancelled?.()) return false
    await forceStopWireGuard(isDev, dirname, send)
    await sleep(200)
  }

  if (options.isCancelled?.()) return false
  const finishOk = async () => {
    if (options.isCancelled?.()) return false
    if (subnetOnly) {
      void gatewayPromise
      send('[WG] Туннель активен')
      return true
    }
    await gatewayPromise
    await finalizeTunnelUp(send, excludeIPs, subnetOnly, resolvedDns, resolvedMtu)
    await sleep(400)
    if (!subnetOnly) {
      const apiOk = await probeTunnelGateway()
      send(apiOk ? '[WG] tunnel API 10.66.66.1:8000 ok' : '[WG] tunnel API 10.66.66.1:8000 FAIL', apiOk ? undefined : 'W')
    }
    send('[WG] Туннель активен')
    try {
      const wgCli = path.join(runtimeDir, 'wg.exe')
      if (fs.existsSync(wgCli)) {
        const { stdout: st } = await execFileAsync(wgCli, ['show', TUNNEL_NAME], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 8000,
        })
        String(st || '').split('\n').filter(l => l.trim()).slice(0, 5).forEach(l => send('[WG] ' + l.trim()))
      }
    } catch { /* ignore */ }
    return true
  }

  const elevated = await isProcessElevated()
  send(elevated ? '[WG] Процесс с правами администратора' : '[WG] Без админа — нужен UAC для службы WireGuard')

  // Win10: прошлый disconnect мог только Disable-NetAdapter — перед install включим.
  await enableWgAdapters(send)
  if (options.isCancelled?.()) return false

  if (!elevated) {
    const ok = await installTunnelElevated(wgExe, stableConf, runtimeDir, send, excludeIPs, subnetOnly, options.isCancelled)
    if (ok) return finishOk()
    send('[WG] Нужны права администратора (UAC). Переустановите Silent VPN или запустите SilentVPN-Admin.bat')
    return false
  }

  const installResult = await runWgInstall(wgExe, stableConf, runtimeDir, send)

  if (installResult.ok && await waitForTunnelUp(25000, send, options.isCancelled)) {
    return finishOk()
  }

  if (options.isCancelled?.()) return false
  send('[WG] Служба не поднялась — Enable-NetAdapter + sc start, без второго uninstall…')
  await enableWgAdapters(send)
  const restarted = await startWgService(send)
  if (restarted.ok && await waitForTunnelUp(15000, send, options.isCancelled)) {
    return finishOk()
  }

  if (options.isCancelled?.()) return false
  send('[WG] Служба не поднялась — повтор установки через 2с…')
  await sleep(2000)
  if (options.isCancelled?.()) return false
  const retryResult = await runWgInstall(wgExe, stableConf, runtimeDir, send)
  if (retryResult.ok && await waitForTunnelUp(25000, send, options.isCancelled)) {
    return finishOk()
  }

  if (options.isCancelled?.()) return false
  // Ложный «elevated» или Access Denied — fallback на UAC-скрипт.
  if (installResult.accessDenied || retryResult.accessDenied || !(await isServiceRunningAsync())) {
    send('[WG] Служба не создалась — повтор через UAC…')
    const ok = await installTunnelElevated(wgExe, stableConf, runtimeDir, send, excludeIPs, subnetOnly, options.isCancelled)
    if (ok) return finishOk()
  }

  await logServiceState(send)
  try {
    const { stdout: evt } = await execAsync(
      `powershell.exe -NoProfile -Command "Get-WinEvent -LogName Application -MaxEvents 30 | Where-Object { $_.ProviderName -match 'WireGuard' } | Select-Object -First 3 -ExpandProperty Message"`,
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    )
    if (String(evt || '').trim()) send('[WG] Event log: ' + String(evt).trim().slice(0, 300))
  } catch { /* ignore */ }

  if (options.isCancelled?.()) return false
  send('[WG] Служба не поднялась — services.msc → WireGuardTunnel$wg-turn')
  send('[WG] Переустановите Silent VPN (установщик чинит WG 1.1) или SilentVPN-Admin.bat')
  return false
}

module.exports = {
  TUNNEL_CONF_NAME,
  TUNNEL_NAME,
  FALLBACK_BACKEND_IP,
  isProcessElevated,
  waitForPort,
  waitForWdttProxy,
  waitForUdpPortFree,
  isUdpPortListening,
  waitForTunnelDown,
  isTunnelUp,
  isServiceRunning,
  isTunnelUpAsync,
  isServiceRunningAsync,
  resetWireGuardState: () => {},
  forceStopWireGuard,
  stopWireGuardTunnel,
  recoverIdleWindowsTunnel,
  buildWgConfigFromApi,
  resolveWgMtu,
  WG_MTU_DEFAULT,
  WG_MTU_GAME,
  applyWireGuardConfig,
  probeTunnelGateway,
  probeTunnelHttp,
  addServerBypassRoutes,
  turnIpsFromLog,
  noteTurnEndpointFromLog,
  removeHostBypassRoutes,
  capturePhysicalGateway,
  normalizeWgConfText,
  tunnelKeysMatch,
  waitWgStopIdle,
  beginWgApply,
  currentWgApplyEpoch,
  ensureWgIpv6Address,
  buildAllowedIPsForWindows,
  disableWgAdapters,
  trySyncConf,
  copyStableConf,
  prepareRuntimeDir,
  normalizeDnsValue,
}

if (process.platform === 'linux') {
  module.exports = require('./wireguardLinux')
} else if (process.platform === 'darwin') {
  module.exports = require('./wireguardDarwin')
}
