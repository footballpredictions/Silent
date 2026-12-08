const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function load() {
  const source = fs.readFileSync(require.resolve('../src/renderer/launchHandoff.ts'), 'utf8')
  const context = { exports: {}, module: { exports: {} }, setTimeout, clearTimeout }
  context.exports = context.module.exports
  vm.runInNewContext(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText,
    context,
  )
  return context.module.exports.runLaunchHandoff
}

test('a logged-in launch pulls configs, then wipes the temporary tunnel before the main screen', async () => {
  const run = load()
  const events = []
  const screen = await run({
    loggedIn: true,
    startTemporary: async () => { events.push('start'); return true },
    pullConfigs: async (onProgress) => { events.push('pull'); onProgress(5, 5) },
    stopTunnel: async () => { events.push('stop') },
    waitDown: async () => { events.push('down') },
    onProgress() {},
  })
  assert.equal(screen, 'main')
  assert.deepEqual(events, ['start', 'pull', 'stop', 'down'])
})

test('a hung temporary vpn still opens the next screen', async () => {
  const run = load()
  const events = []
  const started = Date.now()
  const screen = await run({
    loggedIn: true,
    startTemporary: () => new Promise(() => {}),
    pullConfigs: async () => { events.push('pull') },
    stopTunnel: async () => { events.push('stop') },
    waitDown: async () => { events.push('down') },
    onProgress() {},
  }, { deadlineMs: 200 })
  assert.equal(screen, 'main')
  assert.deepEqual(events, ['stop', 'down'])
  assert.ok(Date.now() - started < 2000)
})

test('a logged-out launch keeps the temporary tunnel for the login screen', async () => {
  const run = load()
  const events = []
  const screen = await run({
    loggedIn: false,
    startTemporary: async () => { events.push('start'); return true },
    pullConfigs: async () => { events.push('pull') },
    stopTunnel: async () => { events.push('stop') },
    waitDown: async () => { events.push('down') },
    onProgress() {},
  })
  assert.equal(screen, 'login')
  assert.deepEqual(events, ['start'])
})
