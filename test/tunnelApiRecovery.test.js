const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

function harness(errors, settling = false) {
  const source = fs.readFileSync(require.resolve('../src/main/main'), 'utf8')
  const callback = source.match(/ipcMain.handle\('tunnel-api-request', (async \(_, payload\) => \{[\s\S]*?\n\})\)/)[1]
  const refused = source.match(/function isTunnelApiRefused\(err\) \{[\s\S]*?\n\}/)[0]
  const legacy = source.match(/function isOlcrtc2ApiPath\(path\) \{[\s\S]*?\n\}/)[0]
  const state = {
    clock: 100000,
    tunnelCalls: 0,
    publicCalls: 0,
    wgApplied: true, tunnelApiDown: false, tunnelApiRetryAfter: 0,
    vpnBootstrapMode: false, vpnConnectInFlight: false,
    captchaInProgress: false, apiQuietUntil: 0,
    wgRouteSettleUntil: settling ? 115000 : 0,
    wgFullTunnelUpgradeInFlight: false, wgCredPhase: false,
    shouldLogTunnelApiFallback: () => false,
    sendLog() {}, ensurePublicApiBypass: async () => {}, sleep: async () => {},
    async tunnelHttpRequest() {
      state.tunnelCalls++
      const error = errors.shift()
      if (error) throw Object.assign(new Error(error), { code: error })
      return { status: 200, data: { source: 'tunnel' } }
    },
    async publicDirectRequest() {
      state.publicCalls++
      return { status: 200, data: { source: 'public' } }
    },
  }
  state.Date = { now: () => state.clock }
  const handler = vm.runInNewContext(`${refused}\n${legacy}\n(${callback})`, state)
  return { state, request: (payload = {}) => handler({}, { path: '/api/users/me', ...payload }) }
}

test('legacy room requests cannot fall back to the public API when the tunnel fails', async () => {
  const { state, request } = harness(['ECONNREFUSED', 'ECONNREFUSED'])
  await assert.rejects(request({ path: '/api/vpn/olcrtc2-config' }), /ECONNREFUSED/)
  assert.equal(state.tunnelCalls, 2)
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelApiDown, false)
})

test('transient tunnel reset retries through VPN instead of latching public API', async () => {
  const { state, request } = harness(['ECONNRESET'], true)
  assert.equal((await request()).data.source, 'tunnel')
  assert.equal(state.tunnelCalls, 2)
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelApiDown, false)
})

test('a refused tunnel stays on the VPN and does not walk public bases', async () => {
  const { state, request } = harness(['ECONNREFUSED'])
  assert.equal((await request()).data.source, 'tunnel')
  assert.equal(state.publicCalls, 0)
  assert.ok(state.tunnelCalls >= 2)
})

test('startup refusal retries tunnel while WireGuard routes are settling', async () => {
  const { state, request } = harness(['ECONNREFUSED'], true)
  assert.equal((await request()).data.source, 'tunnel')
  assert.equal(state.tunnelCalls, 2)
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelApiDown, false)
})

test('GET started before VPN recovers over the newly ready tunnel when its public chain fails', async () => {
  const { state, request } = harness([])
  state.wgApplied = false
  state.publicDirectRequest = async () => {
    state.publicCalls++
    // ConfigSync was already awaiting public HTTP when VPN routes appeared.
    state.wgApplied = true
    throw new Error('All public API bases failed')
  }
  assert.equal((await request({ path: '/api/vpn/sync-state' })).data.source, 'tunnel')
  assert.equal(state.tunnelCalls, 1)
  assert.equal(state.publicCalls, 1)
})

test('a refused tunnel does not report the public outage', async () => {
  const { state, request } = harness(['ECONNREFUSED'])
  state.publicDirectRequest = async () => {
    state.publicCalls++
    throw new Error('All public API bases failed')
  }
  assert.equal((await request()).data.source, 'tunnel')
  assert.equal(state.publicCalls, 0)
  assert.ok(state.tunnelCalls >= 2)
})

test('login does not walk public servers while the temporary tunnel is still starting', async () => {
  const logs = []
  const { state, request } = harness([])
  state.wgApplied = false
  state.vpnBootstrapMode = true
  state.sendLog = line => logs.push(line)
  await assert.rejects(request({ method: 'POST', path: '/api/auth/login' }), /временный канал ещё не готов/)
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelCalls, 0)
  assert.equal(logs.filter(line => /не выполнен|public/.test(line)).length, 0)
})

test('disconnect reset while the tunnel is closing is not logged and does not go public', async () => {
  const logs = []
  const { state, request } = harness(['read ECONNRESET'])
  state.sendLog = line => logs.push(line)
  await assert.rejects(request({ method: 'POST', path: '/api/vpn/disconnect' }), /tunnel down/)
  assert.equal(state.tunnelCalls, 1)
  assert.equal(state.publicCalls, 0)
  assert.equal(logs.filter(line => /не выполнен/.test(line)).length, 0)
})

test('disconnect is not walked across public servers when the tunnel is already down', async () => {
  const logs = []
  const { state, request } = harness([])
  state.wgApplied = false
  state.sendLog = line => logs.push(line)
  await assert.rejects(request({ method: 'POST', path: '/api/vpn/disconnect' }), /tunnel down/)
  assert.equal(state.publicCalls, 0)
  assert.equal(logs.filter(line => /All public API bases failed|не выполнен/.test(line)).length, 0)
})

test('payment init waits for a ready tunnel without using the public API', async () => {
  const { state, request } = harness([])
  state.wgApplied = false
  await assert.rejects(request({ method: 'POST', path: '/api/payments/init' }), /VPN для оплаты не готов/)
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelCalls, 0)
})

test('payment init returns a server error without creating another invoice', async () => {
  const { state, request } = harness([])
  state.tunnelHttpRequest = async () => {
    state.tunnelCalls++
    return { status: 502, data: { detail: 'Checkout response was lost' } }
  }
  assert.equal((await request({ method: 'POST', path: '/api/payments/init' })).status, 502)
  assert.equal(state.tunnelCalls, 1)
  assert.equal(state.publicCalls, 0)
})
test('when the tunnel keeps refusing, the error stays the tunnel error', async () => {
  const { state, request } = harness([])
  state.tunnelHttpRequest = async () => {
    state.tunnelCalls++
    throw Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' })
  }
  state.publicDirectRequest = async () => {
    state.publicCalls++
    throw new Error('All public API bases failed')
  }
  await assert.rejects(request(), /ECONNREFUSED/)
  assert.equal(state.publicCalls, 0)
  assert.ok(state.tunnelCalls >= 2)
})

test('a lost mutation response inside an established tunnel is not replayed through tunnel or public', async () => {
  for (const quiet of [false, true]) {
    const { state, request } = harness([])
    if (quiet) state.apiQuietUntil = state.clock + 1000
    state.tunnelHttpRequest = async () => {
      state.tunnelCalls++
      throw Object.assign(new Error('ECONNRESET'), { requestDispatched: true })
    }
    await assert.rejects(request({ method: 'POST', path: '/api/payments/init' }), /ECONNRESET/)
    assert.equal(state.tunnelCalls, 1)
    assert.equal(state.publicCalls, 0)
  }
})

test('connect stays on the tunnel when the first socket is not opened', async () => {
  const { state, request } = harness([])
  state.tunnelHttpRequest = async () => {
    state.tunnelCalls++
    if (state.tunnelCalls === 1) {
      throw Object.assign(new Error('ECONNREFUSED'), { requestDispatched: false })
    }
    return { status: 200, data: { source: 'tunnel' } }
  }
  assert.equal((await request({ method: 'POST', path: '/api/vpn/connect' })).data.source, 'tunnel')
  assert.equal(state.publicCalls, 0)
  assert.equal(state.tunnelCalls, 2)
})

test('host unreachable while the tunnel route is settling is retried and not logged', async () => {
  const logs = []
  const misses = [
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
  ]
  const { state, request } = harness(misses, true)
  state.sendLog = line => logs.push(line)
  assert.equal((await request({ path: '/api/users/me' })).data.source, 'tunnel')
  assert.equal(state.publicCalls, 0)
  assert.equal(logs.filter(line => /не выполнен/.test(line)).length, 0)
})

test('connect POST waits out a missing tunnel route instead of failing once', async () => {
  const logs = []
  const misses = [
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
    'connect EHOSTUNREACH 10.66.66.1:8000',
  ]
  const { state, request } = harness(misses, true)
  state.sendLog = line => logs.push(line)
  assert.equal((await request({ method: 'POST', path: '/api/vpn/connect' })).data.source, 'tunnel')
  assert.equal(state.publicCalls, 0)
  assert.equal(logs.length, 0)
})

test('an actual API failure is logged once with a safe path after all recovery fails', async () => {
  const { state, request } = harness([])
  state.wgApplied = false
  state.publicDirectRequest = async () => { throw Error('All public API bases failed') }
  const logs = []
  state.sendLog = line => logs.push(line)
  await assert.rejects(request({ path: '/api/users/me?private=fixture' }), /All public API bases failed/)
  assert.equal(logs.length, 1, 'final API failure must stay visible')
  assert.match(logs[0], /\[API\].*GET.*\/api\/users\/me/)
  assert.ok(!logs[0].includes('private=fixture'), 'request parameters must not appear in diagnostics')
})
