const { BrowserWindow, session } = require('electron')
const {
  authorizeUrl,
  blockedExternalScheme,
  isNavigationAbort,
  navigationDecision,
} = require('./policy')
const { scrapeAccountToken } = require('./scrape')

const PARTITION = 'persist:vk-calls'
const UA = 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const COOKIE_URLS = [
  'https://vk.com/', 'https://vk.ru/', 'https://id.vk.ru/', 'https://id.vk.com/',
  'https://login.vk.com/', 'https://login.vk.ru/', 'https://m.vk.com/', 'https://m.vk.ru/',
  'https://oauth.vk.ru/', 'https://oauth.vk.com/',
]

async function cookieHeader(vkSession) {
  const seen = new Map()
  for (const url of COOKIE_URLS) {
    const cookies = await vkSession.cookies.get({ url })
    for (const cookie of cookies) {
      if (!seen.has(cookie.name)) seen.set(cookie.name, cookie.value)
    }
  }
  return [...seen.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

function runVkAccountLogin() {
  return new Promise((resolve, reject) => {
    const vkSession = session.fromPartition(PARTITION)
    const win = new BrowserWindow({
      width: 420,
      height: 740,
      show: true,
      autoHideMenuBar: true,
      title: 'VK Звонки',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        partition: PARTITION,
      },
    })
    win.webContents.setUserAgent(UA)

    let settled = false
    let phase = 'login'
    let cookies = ''
    let scrapeAttempts = 0
    let scrapeRunning = false
    let grantLoading = false
    let poll = null
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (poll) clearInterval(poll)
      try { if (!win.isDestroyed()) win.close() } catch { /* already closed */ }
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('Время входа в VK истекло')), 180000)

    const load = (url) => {
      if (settled || win.isDestroyed()) return Promise.resolve()
      return win.loadURL(url).catch(err => {
        if (!isNavigationAbort(err)) finish(err)
      })
    }

    const openGrant = () => {
      if (settled || win.isDestroyed()) return
      phase = 'grant'
      const current = win.webContents.getURL()
      const onGrant = current.includes('oauth.vk.com/authorize') || current.includes('oauth.vk.ru/authorize')
      if (!onGrant && !grantLoading) {
        grantLoading = true
        load(authorizeUrl()).finally(() => { grantLoading = false })
      }
      void scrape()
    }

    const scrape = async () => {
      if (settled || scrapeRunning || scrapeAttempts >= 4) return
      scrapeRunning = true
      scrapeAttempts += 1
      try {
        cookies = await cookieHeader(vkSession)
        const grant = await scrapeAccountToken(cookies, UA)
        if (grant.step === 'accept') {
          finish(null, { accessToken: grant.accessToken, userId: grant.userId })
          return
        }
      } catch {
        /* the calls page stays open until the account confirmation returns a token */
      } finally {
        scrapeRunning = false
      }
      if (!settled && scrapeAttempts < 4) setTimeout(() => { void scrape() }, 1600)
    }

    const apply = (url) => {
      if (settled) return
      const decision = navigationDecision(url, { phase, cookieHeader: cookies })
      if (decision.action === 'close') finish(null, { accessToken: decision.accessToken, userId: decision.userId })
      else if (decision.action === 'fail') finish(new Error(decision.message))
      else if (decision.action === 'grant') openGrant()
    }

    const refreshCookies = async () => {
      cookies = await cookieHeader(vkSession)
      if (!win.isDestroyed()) apply(win.webContents.getURL())
    }

    const watch = (event, url) => {
      if (blockedExternalScheme(url)) {
        if (event && event.preventDefault) event.preventDefault()
        if (phase === 'grant') openGrant()
        return
      }
      const decision = navigationDecision(url, { phase, cookieHeader: cookies })
      if (decision.action === 'close') {
        if (event && event.preventDefault) event.preventDefault()
        finish(null, { accessToken: decision.accessToken, userId: decision.userId })
        return
      }
      if (decision.action === 'fail') {
        if (event && event.preventDefault) event.preventDefault()
        finish(new Error(decision.message))
        return
      }
      if (decision.action === 'grant') {
        if (event && event.preventDefault) event.preventDefault()
        openGrant()
      }
    }

    win.webContents.on('will-redirect', watch)
    win.webContents.on('will-navigate', watch)
    win.webContents.on('did-navigate', (_event, url) => apply(url))
    win.webContents.on('did-navigate-in-page', (_event, url) => apply(url))
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (blockedExternalScheme(url)) return { action: 'deny' }
      void load(url)
      return { action: 'deny' }
    })
    poll = setInterval(() => { void refreshCookies() }, 500)
    win.on('closed', () => {
      if (!settled) finish(new Error('Вход в VK закрыт'))
    })

    cookieHeader(vkSession).then(header => {
      cookies = header
      phase = 'grant'
      return load(authorizeUrl())
    }).then(() => {
      void scrape()
    }).catch(err => {
      if (!isNavigationAbort(err)) finish(err)
    })
  })
}

async function refreshStoredAccessToken() {
  const vkSession = session.fromPartition(PARTITION)
  const cookies = await cookieHeader(vkSession)
  if (!cookies.includes('remixsid')) {
    throw new Error('нет сессии VK')
  }
  const grant = await scrapeAccountToken(cookies, UA)
  if (grant.step !== 'accept' || !grant.accessToken) {
    throw new Error('токен не выдан')
  }
  return { accessToken: grant.accessToken, userId: grant.userId || 0 }
}

async function signOutVkAccount() {
  const vkSession = session.fromPartition(PARTITION)
  await vkSession.clearStorageData()
  await vkSession.clearCache().catch(() => {})
}

module.exports = { runVkAccountLogin, refreshStoredAccessToken, signOutVkAccount }
