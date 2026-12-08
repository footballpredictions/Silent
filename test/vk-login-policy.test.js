const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  authorizeUrl,
  isAuthChallenge,
  parseTokenFromUrl,
  extractCallHash,
  blockedExternalScheme,
  startUrl,
  isNavigationAbort,
  navigationDecision,
  nextUrl,
  tokenTargetFromHtml,
  replacedHashes,
  shouldRefreshRejectedVkToken,
} = require('../src/main/vk/policy')
const { currentCallIds } = require('../src/main/vk/calls')

describe('PC VK login policy', () => {
  it('opens the calls client after the site session', () => {
    const url = authorizeUrl()
    assert.match(url, /client_id=7793118/)
    assert.match(url, /scope=1073737727/)
    assert.match(url, /display=page/)
    assert.match(url, /oauth\.vk\.com\/authorize/)
  })

  it('keeps the password and confirmation pages open', () => {
    assert.equal(isAuthChallenge('https://m.vk.ru/login'), true)
    assert.equal(isAuthChallenge('about:blank'), false)
    assert.equal(isAuthChallenge('https://id.vk.ru/auth'), true)
    assert.equal(isAuthChallenge('https://id.vk.ru/'), false)
    assert.equal(isAuthChallenge('https://m.vk.ru/feed'), false)
  })

  it('does not close the window when VK replaces the login navigation', () => {
    const err = new Error("ERR_ABORTED (-3) loading 'https://m.vk.ru/login'")
    assert.equal(isNavigationAbort(err), true)
    assert.equal(isNavigationAbort(new Error('net::ERR_NAME_NOT_RESOLVED')), false)
    assert.equal(
      navigationDecision('https://m.vk.ru/login', { phase: 'login', cookieHeader: '' }).action,
      'show',
    )
  })

  it('opens the calls login directly, without the VK site', () => {
    for (const cookies of ['', 'remixsid6=abc; remixstid=1']) {
      const url = startUrl(cookies)
      assert.match(url, /oauth\.vk\.com\/authorize/)
      assert.match(url, /client_id=7793118/)
      assert.match(url, /display=page/)
      assert.doesNotMatch(url, /m\.vk\.ru\/login/)
    }
  })

  it('leaves the VK site for the calls grant and closes only on a permanent token', () => {
    const feed = navigationDecision('https://m.vk.ru/feed', { phase: 'login', cookieHeader: 'remixsid=abc' })
    assert.equal(feed.action, 'grant')
    const siteAfterGrant = navigationDecision('https://vk.com/feed', { phase: 'grant', cookieHeader: 'remixsid=abc' })
    assert.equal(siteAfterGrant.action, 'grant')
    const phone = navigationDecision('https://m.vk.ru/login', { phase: 'grant', cookieHeader: '' })
    assert.equal(phone.action, 'show')
    const blank = navigationDecision('https://oauth.vk.ru/blank.html', { phase: 'grant', cookieHeader: 'remixsid=abc' })
    assert.equal(blank.action, 'show')
    const done = navigationDecision(
      'https://oauth.vk.ru/blank.html#access_token=abcdef123456&expires_in=0&user_id=7',
      { phase: 'grant', cookieHeader: 'remixsid=abc' },
    )
    assert.equal(done.action, 'close')
    assert.equal(done.accessToken, 'abcdef123456')
  })

  it('follows the grant redirect and replaces the previous hashes', () => {
    assert.equal(
      nextUrl('https://oauth.vk.com/authorize?client_id=1', '/?act=grant_access&amp;hash=abc'),
      'https://oauth.vk.com/?act=grant_access&hash=abc',
    )
    assert.match(
      tokenTargetFromHtml('<script>location.href="https://oauth.vk.ru/blank.html#access_token=abcdef123456&expires_in=0"</script>'),
      /access_token=abcdef123456/,
    )
    const replaced = replacedHashes(['old-boot', 'old-1', 'old-2'], ['boot', 'a', 'b', 'c', 'd', 'e'])
    assert.deepEqual(replaced.main, ['boot', 'a', 'b', 'c', 'd', 'e'])
    assert.equal(replaced.bootstrap, 'boot')
    assert.deepEqual(replaced.dropped, ['old-boot', 'old-1', 'old-2'])
  })

  it('accepts only a permanent token from the blank redirect', () => {
    const ok = parseTokenFromUrl('https://oauth.vk.ru/blank.html#access_token=abcdef123456&expires_in=0&user_id=42')
    assert.equal(ok.accessToken, 'abcdef123456')
    assert.equal(ok.userId, 42)
    assert.equal(parseTokenFromUrl('https://oauth.vk.ru/blank.html#access_token=abcdef123456&expires_in=3600'), null)
    assert.equal(parseTokenFromUrl('https://m.vk.ru/feed#access_token=abcdef123456&expires_in=0'), null)
  })

  it('reads a join hash and blocks external app schemes', () => {
    assert.equal(extractCallHash('https://vk.ru/call/join/hash-one/'), 'hash-one')
    assert.equal(blockedExternalScheme('vkontakte://call'), true)
    assert.equal(blockedExternalScheme('https://m.vk.ru/login'), false)
  })

  it('refreshes a rejected VK token once while workers are still at zero', () => {
    const line = '[ГРУППА #1] Ошибка кредов: VK_USER_TOKEN_REJECTED (error_code=5)'
    assert.equal(shouldRefreshRejectedVkToken(line, false, 0), true)
    assert.equal(shouldRefreshRejectedVkToken(line, true, 0), false)
    assert.equal(shouldRefreshRejectedVkToken(line, false, 44), false)
    assert.equal(shouldRefreshRejectedVkToken('[ГРУППА #1] Ошибка кредов: timeout', false, 0), false)
  })

  it('lists open calls before creating a new set', () => {
    const ids = currentCallIds({
      response: { items: [{ active_call: { call_id: 'old-1' } }, { call_id: 'old-2' }] },
    })
    assert.deepEqual(ids, ['old-1', 'old-2'])
  })
})
