const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function fixture({ cached = null, denied = false } = {}) {
  const source = fs.readFileSync(require.resolve('../src/renderer/pages/MainScreen.tsx'), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('  const handleToggle = async () => {')
  const end = source.indexOf('\n  const runMainVpnConnect =', start)
  const config = { wg_private_key: 'test-key', server_public_key: 'test-peer', vk_hashes: ['test-hash'], selected_server: 'server2', server_ip: '87.58.213.193' }
  const state = { alerts: [], launches: [], events: [], active: false, held: false, cached }
  const context = { console, window: { electronAPI: { vpnIsReady: async () => ({ ready: false }) } },
    connected: false, connecting: false, disconnecting: false,
    getCachedProfile: () => null,
    fetchProfile: async () => null, notifyDisconnect: async () => {}, DEVICE_FINGERPRINT: () => 'test-fp',
    getCachedVpnConfig: () => state.cached, preferredSlotConfig: () => null,
    cachedConfigMatchesPreferred: () => true,
    getPreferredServer: () => 'server2', saveSessionDeviceId() {},
    cacheVpnConfig: c => { state.cached = c }, hydrateFromVpnConfig() {},
    prefetchServerSlotsViaTunnel: async () => {
      state.events.push(state.active ? 'tunnel-slots' : 'public-slots')
      if (denied) throw { response: { status: typeof denied === 'number' ? denied : 402, data: { detail: 'Access denied' } } }
      if (!state.active) throw Object.assign(new Error('connect EHOSTUNREACH 10.66.66.1:8000'), { code: 'EHOSTUNREACH' })
      return config
    },
    isBootstrapVpnActive: () => state.active,
    isConnectBootstrapActive: () => state.held,
    disconnectBootstrapVpn: async () => { state.active = false; state.held = false; state.events.push('stop-bootstrap') },
    waitUntilTunnelDown: async () => { state.events.push('tunnel-down') },
    ensureConnectBootstrapVpn: async () => { state.held = true; state.active = true; state.events.push('start-bootstrap'); return true },
    runMainVpnConnect: async c => { state.launches.push(c); state.events.push('main-connect') },

    alert: m => state.alerts.push(m), pushLog() {}, SessionTrace: { enter() {} },
  }
  for (const name of ['connectLockRef','connectInFlightRef','userWantsVpnRef','onlineMarkedRef','pendingConnectAfterSubscriptionRefreshRef','logoutBusyRef']) context[name] = { current: false }
  for (const name of ['connectGenRef','disconnectTokenRef','tunnelUpAtRef']) context[name] = { current: 0 }
  for (const name of ['setMainVpnSessionActive','setActiveWorkers','clearVpnLogs','clearLogs','startSnakeHold','clearSnakeHold','setVpnReady','setMenuOpen','setMenuPage','setConnected','setConnecting','setDisconnecting','resetVpnUi','setSlotPullProgress']) context[name] = () => {}
  vm.runInNewContext(ts.transpileModule(source.slice(start,end), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText+'\nglobalThis.toggle = handleToggle',context)
  return { state, context, toggle: () => context.toggle() }
}

test('PC connects on a whitelist-only network without first visiting unrestricted Wi-Fi', async () => {
  const f = fixture()
  await f.toggle()
  await new Promise(r => setImmediate(r))
  assert.deepEqual(f.state.alerts, [], 'must recover config instead of asking the user to log out and set hash')
  assert.equal(f.state.launches.length, 1, 'main VPN must start after fetching config over temporary VK tunnel')
  assert.deepEqual(f.state.events, ['start-bootstrap', 'tunnel-slots', 'stop-bootstrap', 'tunnel-down', 'main-connect'])
  assert.equal(f.state.events.includes('public-slots'), false)
})

test('a complete cached config starts offline without another bootstrap', async () => {
  const f = fixture({ cached: { wg_private_key: 'test-key', server_public_key: 'test-peer', vk_hashes: ['test-hash'] } })
  await f.toggle()
  assert.equal(f.state.launches.length, 1)
  assert.deepEqual(f.state.events, ['main-connect'])
})

test('upgrading with an obsolete transport preference still uses the selected WDTT server offline', async () => {
  const cached = { selected_server: 'server2', server_ip: '87.58.213.193',
    wg_private_key: 'test-key', server_public_key: 'test-peer', vk_hashes: ['test-hash'] }
  const f = fixture({ cached })
  const prefs = { preferred_server: 'server2', bypass_family: 'olcrtc2' }
  const store = {}
  const source = fs.readFileSync(require.resolve('../src/renderer/bypassStore.ts'), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  vm.runInNewContext(code, { exports: store, localStorage: { getItem: key => prefs[key] } })
  Object.assign(f.context, store)
  await f.toggle()
  assert.deepEqual(f.state.events, ['main-connect'])
  assert.equal(f.state.launches[0].selected_server, 'server2')
  assert.deepEqual(f.state.alerts, [])
})

test('stale connect payloads cannot replace the running WDTT session', async () => {
  const source = fs.readFileSync(require.resolve('../src/main/main'), 'utf8')
  const callback = source.match(/ipcMain.handle\('vpn-connect', (async \(_, config\) => \{[\s\S]*?\n\})\)/)[1]
  const session = { vpnSessionActive: true, vpnConnectSeq: 7, cleanupVpnAsync: assert.fail }
  const connect = vm.runInNewContext(`(${callback})`, session)
  for (const payload of [{ bypass_family: 'olcrtc' }, { bypassFamily: 'olcrtc2' }]) {
    assert.ok((await connect({}, payload)).error)
    assert.equal(session.vpnConnectSeq, 7)
    assert.equal(session.vpnSessionActive, true)
  }
})

test('subscription rejection cannot start recovery or bypass access checks', async () => {
  const f = fixture({ denied: true })
  await f.toggle()
  assert.equal(f.state.launches.length, 0)
  assert.deepEqual(f.state.events, ['start-bootstrap', 'tunnel-slots', 'stop-bootstrap'])
})


test('cancelling while the temporary tunnel starts prevents a late main VPN launch', async () => {
  const f = fixture()
  let release
  f.context.ensureConnectBootstrapVpn = async () => {
    f.state.held = true
    f.state.events.push('start-bootstrap')
    await new Promise(r => { release = r })
    return false
  }
  const first = f.toggle()
  while (!release) await new Promise(r => setImmediate(r))
  f.context.connecting = true
  await f.toggle()
  release()
  await first
  assert.equal(f.state.held, false)
  assert.equal(f.state.launches.length, 0)
  assert.equal(f.state.events.filter(e => e === 'stop-bootstrap').length, 1)
})

test('failed temporary tunnel is cleaned up and allows another attempt', async () => {
  const f = fixture()
  f.context.ensureConnectBootstrapVpn = async () => { f.state.held = true; return false }
  await f.toggle()
  assert.equal(f.state.held, false)
  assert.equal(f.context.connectLockRef.current, false)
  assert.equal(f.state.launches.length, 0)
  assert.equal(f.state.events.filter(e => e === 'stop-bootstrap').length, 1)
})

test('access denied through recovered tunnel stops it without launching main VPN', async () => {
  const f = fixture()
  const original = f.context.prefetchServerSlotsViaTunnel
  f.context.prefetchServerSlotsViaTunnel = async fp => {
    if (f.state.active) throw { response: { status: 403, data: { detail: 'Access denied' } } }
    return original(fp)
  }
  await f.toggle()
  assert.equal(f.state.active, false)
  assert.equal(f.state.held, false)
  assert.equal(f.state.launches.length, 0)
})

test('a later cancellation cannot stop the new connection after a stale config reply', async () => {
  const f = fixture()
  const original = f.context.prefetchServerSlotsViaTunnel
  let release
  f.context.prefetchServerSlotsViaTunnel = async fp => {
    if (f.state.active) await new Promise(r => { release = r })
    return original(fp)
  }
  const first = f.toggle()
  while (!release) await new Promise(r => setImmediate(r))
  f.context.connecting = true
  await f.toggle()
  // A new user-owned main connection has started while the old API request completes.
  f.context.connectGenRef.current++
  f.state.events.length = 0
  release()
  await first
  assert.equal(f.state.launches.length, 0)
  assert.equal(f.state.events.filter(e => e === 'stop-bootstrap').length, 0)
})


test('actual config loader preserves HTTP 403 and does not retry it as a network failure', async () => {
  const f = fixture({ denied: 403 })
  await f.toggle()
  assert.deepEqual(f.state.events, ['start-bootstrap', 'tunnel-slots', 'stop-bootstrap'])
  assert.equal(f.state.launches.length, 0)
  assert.equal(f.state.held, false)
})
