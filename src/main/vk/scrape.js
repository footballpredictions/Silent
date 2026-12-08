const { authorizeUrl, nextUrl, readGrant, tokenTargetFromHtml } = require('./policy')

const MAX_HOPS = 15

async function scrapeAccountToken(cookieHeader, userAgent) {
  let endpoint = authorizeUrl().replace('display=page', 'display=mobile')
  for (let hop = 0; hop < MAX_HOPS; hop += 1) {
    const response = await fetch(endpoint, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Cookie: cookieHeader,
        'User-Agent': userAgent,
        Accept: 'text/html,application/xhtml+xml',
      },
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error('редирект без Location')
      endpoint = nextUrl(endpoint, location)
      const grant = readGrant(endpoint)
      if (grant.step === 'accept') return grant
      continue
    }
    if (response.status !== 200) throw new Error(`OAuth HTTP ${response.status}`)
    const html = await response.text()
    const target = tokenTargetFromHtml(html)
    if (!target) throw new Error('не удалось перехватить access_token')
    endpoint = nextUrl(endpoint, target)
    const grant = readGrant(endpoint)
    if (grant.step === 'accept') return grant
  }
  throw new Error('не удалось перехватить access_token')
}

module.exports = { scrapeAccountToken }
