const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function load() {
  const source = fs.readFileSync(require.resolve('../src/renderer/connectRetry.ts'), 'utf8')
  const context = { exports: {}, module: { exports: {} } }
  context.exports = context.module.exports
  vm.runInNewContext(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText,
    context,
  )
  return context.module.exports.afterCancelledConnect
}

test('the first cancelled connect is retried while the toggle stays on', () => {
  const decide = load()
  assert.equal(decide(0, true), 'retry')
  assert.equal(decide(1, true), 'reset')
  assert.equal(decide(0, false), 'reset')
})
