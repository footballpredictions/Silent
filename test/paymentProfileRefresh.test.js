const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

function checkoutFixture({ cached = false, main = false, confirm = true, mixed = true } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/MainScreen.tsx'), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('  async function payForPlan(')
  const end = source.indexOf('\n\n  useEffect', start)
  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText
  const state = { events: [], active: false, choice: null, alert: null, starts: 0, stops: 0 }
  const request = async (url, data) => {
    assert.ok(main || state.active, 'All public API bases failed')
    state.events.push(url)
    if (url.endsWith('/preview')) return { data: { message: 'Расчёт продления' } }
    if (url.endsWith('/provider')) return { data: mixed ? { provider: 'rollypay', providers: ['yumoney', 'rollypay'] } : { provider: 'yumoney' } }
    if (url.endsWith('/init')) {
      state.provider = data.provider
      return { data: { url: 'https://example.test/checkout', label: 'fixture' } }
    }
    assert.fail(`Unexpected checkout request ${url}`)
  }
  const context = {
    Date,
    window: {
      confirm: () => { state.events.push('confirm'); return confirm },
      electronAPI: {
        vpnIsReady: async () => ({ ready: main || state.active, bootstrap: state.active }),
        openExternal: async () => { state.events.push('browser'); return true },
      },
    },
    paymentBusyPlan: null,
    setPaymentBusyPlan(value) { context.paymentBusyPlan = value },
    setPaymentChoicePlan(value) { state.choice = value },
    profile: { subscription: { is_active: true }, payment_previews: cached ? {
      monthly: { message: 'Расчёт продления', calculated_at: new Date().toISOString() },
    } : {} },
    api: { get: request, post: request },
    isPaymentBootstrapActive: () => state.active,
    ensurePaymentBootstrapVpn: async () => {
      if (!state.active) { state.active = true; state.starts++; state.events.push('temporary VPN') }
      return true
    },
    stopPaymentBootstrapVpn: async () => { state.active = false; state.stops++; state.events.push('stop VPN') },
    startPaymentPoll: () => { state.events.push('poll') },
    alert: message => { state.alert = message },
  }
  vm.runInNewContext(code, context)
  return { state, pay: (provider) => context.payForPlan('monthly', provider) }
}

test('uncached prepaid renewal establishes the temporary VPN before the preview and reuses it for checkout', async () => {
  const { state, pay } = checkoutFixture()
  await pay()
  assert.equal(state.alert, null)
  assert.equal(state.choice, 'monthly')
  assert.deepEqual(state.events, ['temporary VPN', '/api/payments/preview', 'confirm', '/api/payments/provider'])
  await pay('yumoney')
  assert.equal(state.alert, null)
  assert.equal(state.provider, 'yumoney')
  assert.equal(state.starts, 1)
  assert.deepEqual(state.events.slice(-3), ['/api/payments/init', 'browser', 'poll'])
})

test('cancelling a preview loaded through a temporary VPN releases it', async () => {
  const { state, pay } = checkoutFixture({ confirm: false })
  await pay()
  assert.equal(state.alert, null)
  assert.deepEqual(state.events, ['temporary VPN', '/api/payments/preview', 'confirm', 'stop VPN'])
  assert.equal(state.active, false)
})

test('a fresh cached preview cancelled before payment does not start a temporary VPN', async () => {
  const { state, pay } = checkoutFixture({ cached: true, confirm: false })
  await pay()
  assert.deepEqual(state.events, ['confirm'])
  assert.equal(state.starts, 0)
})

test('a single-provider checkout on the main VPN never starts or stops a temporary VPN', async () => {
  const { state, pay } = checkoutFixture({ main: true, mixed: false })
  await pay()
  assert.equal(state.alert, null)
  assert.equal(state.choice, null)
  assert.equal(state.starts, 0)
  assert.equal(state.stops, 0)
  assert.deepEqual(state.events, ['/api/payments/preview', 'confirm', '/api/payments/provider', '/api/payments/init', 'browser', 'poll'])
})

function paymentFixture(payment = { status: 'completed', subscription_applied: true, plan_type: 'monthly_5' }) {
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/pages/MainScreen.tsx'), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('  const startPaymentPoll =')
  const end = source.indexOf('\n\n  useEffect', start)
  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText
  let tick, status, stopCount = 0, profile = null
  let response = { subscription: { is_active: true, plan_type: 'monthly_5' }, max_devices: 5 }
  let resolveProfile, rejectProfile
  const pending = new Promise((resolve, reject) => { resolveProfile = resolve; rejectProfile = reject })
  const context = {
    useCallback: fn => fn,
    stopPaymentPoll() { context.paymentPollVersionRef.current++ }, setPaymentStatus(value) { status = value },
    paymentPollDeadlineRef: { current: 0 }, paymentPollRef: { current: null },
    setInterval(fn) { tick = fn; return 1 }, Date,
    document: { hidden: false },
    api: { get: async url => url.includes('/payments/status/')
      ? { data: payment }
      : { data: await pending } },
    applyServerProfile(value) { profile = value }, saveVkUserId() {},
    isPaymentBootstrapActive: () => true,
    stopPaymentBootstrapVpn: async () => { stopCount++ },
    paymentPollVersionRef: { current: 0 },
  }
  vm.runInNewContext(`${code}\nstartPaymentPoll('paid-label')`, context)
  return {
    tick: () => tick(), resolve: value => resolveProfile(value === undefined ? response : value),
    reject: () => rejectProfile(Error('network loss')),
    get status() { return status }, get stopCount() { return stopCount }, get profile() { return profile },
    context,
  }
}

test('payment success waits for the live profile before publishing success and stopping its VPN', async () => {
  const f = paymentFixture()
  const polling = f.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.status, 'waiting', 'the success effect must not tear down the VPN during profile loading')
  assert.equal(f.stopCount, 0)
  f.resolve()
  await polling
  assert.equal(f.status, 'completed')
  assert.equal(f.profile.subscription.is_active, true)
  assert.equal(f.profile.max_devices, 5)
  assert.equal(f.stopCount, 1)
})

test('stale or failed profile refresh keeps payment polling and its working VPN', async () => {
  const f = paymentFixture()
  const polling = f.tick()
  f.resolve({ subscription: { is_active: false, plan_type: null }, max_devices: 3 })
  await polling
  assert.equal(f.status, 'waiting')
  assert.equal(f.stopCount, 0)
})

test('network failure during profile loading retries without cached success', async () => {
  const f = paymentFixture()
  const polling = f.tick()
  await new Promise(resolve => setImmediate(resolve))
  f.reject()
  await polling
  assert.equal(f.status, 'waiting')
  assert.equal(f.profile, null)
  assert.equal(f.stopCount, 0)
})

test('cancellation while profile loads cannot publish late success or stop a new payment VPN', async () => {
  const f = paymentFixture()
  const polling = f.tick()
  await new Promise(resolve => setImmediate(resolve))
  f.context.stopPaymentPoll()
  f.resolve()
  await polling
  assert.equal(f.status, 'waiting')
  assert.equal(f.profile, null)
  assert.equal(f.stopCount, 0)
})

test('overlapping timer ticks do not duplicate completion or VPN teardown', async () => {
  const f = paymentFixture()
  const polling = f.tick()
  await f.tick()
  f.resolve()
  await polling
  assert.equal(f.stopCount, 1)
})

test('old trial or a different paid tier cannot complete a newly purchased plan', async () => {
  for (const plan of ['trial', 'monthly']) {
    const f = paymentFixture()
    const polling = f.tick()
    f.resolve({ subscription: { is_active: true, plan_type: plan }, max_devices: 3 })
    await polling
    assert.equal(f.status, 'waiting')
    assert.equal(f.stopCount, 0)
  }
})

test('successful payment in the background updates profile but keeps browser internet', async () => {
  const f = paymentFixture()
  f.context.document.hidden = true
  const polling = f.tick()
  f.resolve()
  await polling
  assert.equal(f.profile.max_devices, 5)
  assert.equal(f.status, 'completed')
  assert.equal(f.stopCount, 0)
})

test('webhook activation pending keeps waiting without fetching a profile', async () => {
  const f = paymentFixture({ status: 'completed', subscription_applied: false })
  await f.tick()
  assert.equal(f.status, 'waiting')
  assert.equal(f.profile, null)
  assert.equal(f.stopCount, 0)
})
