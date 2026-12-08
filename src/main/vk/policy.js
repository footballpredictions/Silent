const CLIENT_ID = '7793118'
const SCOPE = '1073737727'
const API_VERSION = '5.199'
const REDIRECT = 'https://oauth.vk.ru/blank.html'
const SITE_LOGIN = 'https://m.vk.ru/login'

function isAuthChallenge(url) {
  const raw = String(url || '').trim().toLowerCase()
  if (!raw) return false
  if (raw.includes('not_robot') || raw.includes('captcha')) return true
  if (raw.includes('/login') || raw.includes('act=auth')) return true
  const idHost = raw.includes('id.vk.ru') || raw.includes('id.vk.com')
  return idHost && (raw.includes('auth') || raw.includes('login'))
}

function isNavigationAbort(err) {
  if (!err) return false
  if (err.code === 'ERR_ABORTED' || err.errno === -3) return true
  const text = String(err.message || err)
  return text.includes('ERR_ABORTED') || text.includes('(-3)')
}

function cookieHasSession(cookieHeader) {
  return String(cookieHeader || '').includes('remixsid')
}

function startUrl(_cookieHeader) {
  return authorizeUrl()
}

function readGrant(url) {
  const raw = String(url || '').trim()
  if (!raw) return { step: 'ignore' }
  const payload = raw.includes('#') ? raw.slice(raw.indexOf('#') + 1)
    : raw.includes('?') ? raw.slice(raw.indexOf('?') + 1)
      : raw
  if (!payload || payload === raw.split('#')[0].split('?')[0]) {
    if (!payload.includes('=')) return { step: 'ignore' }
  }
  const params = new Map()
  for (const part of payload.split('&')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    params.set(part.slice(0, idx), decodeURIComponent(part.slice(idx + 1)))
  }
  const token = (params.get('access_token') || '').trim()
  if (!token && (params.has('error') || payload.includes('error='))) {
    return { step: 'reject', message: params.get('error_description') || params.get('error') || 'Ошибка входа VK' }
  }
  if (!token && payload.includes('silent_token')) return { step: 'hold' }
  if (!token) return { step: 'ignore' }
  const expires = params.get('expires_in')
  if (expires != null && expires !== '' && expires !== '0') return { step: 'retry' }
  return { step: 'accept', accessToken: token, userId: parseInt(params.get('user_id') || '0', 10) || 0 }
}

function isAuthorizePage(url) {
  const raw = String(url || '')
  return raw.includes('oauth.vk.com/authorize') || raw.includes('oauth.vk.ru/authorize')
}

function isVkFeed(url) {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'vk.com' || host === 'vk.ru' || host === 'm.vk.com' || host === 'm.vk.ru'
  } catch {
    return false
  }
}

function navigationDecision(url, { phase, cookieHeader }) {
  const grant = readGrant(url)
  if (grant.step === 'accept') return { action: 'close', accessToken: grant.accessToken, userId: grant.userId }
  if (grant.step === 'reject') return { action: 'fail', message: grant.message }
  if (grant.step === 'hold' || grant.step === 'retry') return { action: 'grant' }
  if (isAuthorizePage(url)) return { action: 'show' }
  if (phase === 'login' && cookieHasSession(cookieHeader) && !isAuthChallenge(url)) return { action: 'grant' }
  if (phase === 'grant' && isVkFeed(url) && !isAuthChallenge(url)) return { action: 'grant' }
  return { action: 'show' }
}

function nextUrl(base, location) {
  const cleaned = String(location || '').trim().replace(/&amp;/g, '&')
  if (cleaned.startsWith('https://') || cleaned.startsWith('http://')) return cleaned
  return new URL(cleaned, base).toString()
}

function tokenTargetFromHtml(html) {
  const source = String(html || '')
  const js = source.match(/location\.href\s*=\s*["']([^"']+)["']/)
  if (js) return js[1].replace(/&amp;/g, '&')
  const grant = source.match(/https:\/\/login\.vk\.(?:com|ru)\/\?act=grant_access[^"'\\\s<]+/)
  if (grant) return grant[0].replace(/&amp;/g, '&')
  return null
}

function replacedHashes(previous, incoming) {
  const next = [...new Set((incoming || []).map(hash => String(hash || '').trim()).filter(Boolean))]
  if (next.length < 6) throw new Error('Не удалось заменить старые хеши VK')
  const stale = (previous || []).filter(hash => hash && !next.includes(hash))
  return { bootstrap: next[0], main: next.slice(0, 6), dropped: stale }
}

function isBlankRedirect(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.pathname === '/blank.html' &&
      (parsed.hostname === 'oauth.vk.ru' || parsed.hostname === 'oauth.vk.com')
  } catch {
    return false
  }
}

function authorizeUrl() {
  const redirect = encodeURIComponent(REDIRECT)
  return 'https://oauth.vk.com/authorize' +
    `?client_id=${CLIENT_ID}` +
    '&display=page' +
    `&redirect_uri=${redirect}` +
    '&response_type=token' +
    `&scope=${SCOPE}` +
    `&v=${API_VERSION}` +
    '&revoke=1'
}

function parseTokenFromUrl(url) {
  if (!isBlankRedirect(url)) return null
  const parsed = new URL(url)
  const params = new URLSearchParams((parsed.hash || '').replace(/^#/, ''))
  const accessToken = params.get('access_token') || ''
  if (accessToken.length < 8) return null
  const expires = params.get('expires_in')
  if (expires != null && expires !== '' && expires !== '0') return null
  const userId = parseInt(params.get('user_id') || '0', 10)
  return { accessToken, userId: Number.isFinite(userId) ? userId : 0 }
}

function extractCallHash(raw) {
  let value = String(raw || '').trim()
  if (!value) return null
  value = value.split('?')[0].split('#')[0].replace(/\/+$/, '')
  const join = value.match(/\/join(?:call)?\/([A-Za-z0-9_-]+)/i)
  if (join) return join[1]
  const last = value.slice(value.lastIndexOf('/') + 1)
  if (last.length >= 6 && last.length <= 128 && /^[A-Za-z0-9_-]+$/.test(last) && value.includes('/')) {
    return last
  }
  if (value.length >= 6 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value)) return value
  return null
}

function shouldRefreshRejectedVkToken(line, alreadyTried, workers) {
  if (alreadyTried || Number(workers) > 0) return false
  return String(line || '').includes('VK_USER_TOKEN_REJECTED')
}

function blockedExternalScheme(url) {
  const raw = String(url || '').trim().toLowerCase()
  return raw.startsWith('vkontakte:') || raw.startsWith('intent:') || raw.startsWith('market:')
}

module.exports = {
  CLIENT_ID,
  SCOPE,
  SITE_LOGIN,
  authorizeUrl,
  isAuthChallenge,
  isBlankRedirect,
  parseTokenFromUrl,
  extractCallHash,
  blockedExternalScheme,
  cookieHasSession,
  isNavigationAbort,
  startUrl,
  readGrant,
  navigationDecision,
  nextUrl,
  tokenTargetFromHtml,
  replacedHashes,
  shouldRefreshRejectedVkToken,
}
