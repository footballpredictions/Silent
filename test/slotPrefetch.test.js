const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function loadPrefetch({ slots = {}, preferred = 'server4', fail = null } = {}) {
  const store = { ...slots }
  const calls = []
  const source = fs.readFileSync(require.resolve('../src/renderer/slotPrefetch.ts'), 'utf8')
  const context = {
    exports: {},
    module: { exports: {} },
    require(name) {
      if (name === './api') {
        return {
          default: {
            post: () => { throw new Error('public register') },
            get: async (_path, opts) => {
              const slot = opts.params.preferred_server
              calls.push(slot)
              if (fail && fail.slot === slot) throw fail.error
              return { data: { wg_private_key: 'k-' + slot, server_public_key: 'p', server_ip: '1.2.3.4', vk_hashes: ['h'], selected_server: slot } }
            },
          },
        }
      }
      if (name === './bypassStore') return { getPreferredServer: () => preferred }
      if (name === './debugLog') return { pushLog() {} }
      if (name === './slotConfigs') {
        return {
          VPN_SERVER_SLOTS: ['server1', 'server2', 'server3', 'server4', 'server5'],
          hasWgKeys: cfg => !!(cfg && cfg.wg_private_key && cfg.server_public_key),
          getCachedSlotConfig: slot => store[slot] || null,
          cacheSlotConfig: (slot, cfg) => { store[slot] = { ...cfg, selected_server: slot } },
        }
      }
      if (name === './vkConfig') return {}
      throw new Error('unexpected ' + name)
    },
  }
  context.exports = context.module.exports
  vm.runInNewContext(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText,
    context,
  )
  return { prefetch: context.module.exports.prefetchServerSlotsViaTunnel, calls, store }
}

test('login and connect pull every server through the tunnel and skip a saved slot', async () => {
  const loaded = loadPrefetch({
    slots: { server1: { wg_private_key: 'kept', server_public_key: 'peer', vk_hashes: ['h'] } },
  })
  const progress = []
  const cfg = await loaded.prefetch('fp', (done, total) => progress.push([done, total]))
  assert.deepEqual(loaded.calls, ['server2', 'server3', 'server4', 'server5'])
  assert.equal(cfg.selected_server, 'server4')
  assert.equal(loaded.store.server2.wg_private_key, 'k-server2')
  assert.equal(loaded.store.server1.wg_private_key, 'kept')
  assert.deepEqual(progress.at(-1), [5, 5])
})

test('access denied is not treated as a missing slot', async () => {
  const loaded = loadPrefetch({
    fail: { slot: 'server1', error: { response: { status: 403 } } },
  })
  await assert.rejects(() => loaded.prefetch('fp'), err => err.response.status === 403)
  assert.deepEqual(loaded.calls, ['server1'])
})
