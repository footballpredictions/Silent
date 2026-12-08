const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

function loadHelper(initial) {
  const data = { ...initial }
  const localStorage = {
    getItem: key => (Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value) },
    removeItem: key => { delete data[key] },
  }
  const source = fs.readFileSync(require.resolve('../src/renderer/hashChannelHelper.ts'), 'utf8')
  const context = {
    exports: {},
    module: { exports: {} },
    localStorage,
    require(name) {
      if (name === './hashItemsStore') {
        return { getSavedHashItems: () => [], activeServerHashCount: () => 0 }
      }
      if (name === './vkCredStore') {
        return {
          getEffectiveVkCredStrategy: () => 'vkcalls',
          isLegacyCaptchaStrategy: () => false,
        }
      }
      throw new Error('unexpected ' + name)
    },
  }
  context.exports = context.module.exports
  vm.runInNewContext(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText,
    context,
  )
  return { api: context.module.exports, data }
}

const slots = ['vkteams-2', 'vkteams-3', 'vkteams-4', 'vkteams-5', 'vkteams-6', 'vkteams-7']

test('a short server-hash list does not overwrite the saved 63', () => {
  const { api, data } = loadHelper({
    silent_hash_total_workers: '63',
    silent_hash_workers_default_rev: '5',
  })
  assert.equal(api.getTotalWorkers(1), 27)
  assert.equal(data.silent_hash_total_workers, '63')
  assert.equal(api.resolveWorkerCount({ vk_hashes: slots }), 63)
})

test('the clamp that stored 27 is lifted back to 63 for Teams', () => {
  const { api, data } = loadHelper({
    silent_hash_total_workers: '27',
    silent_hash_workers_default_rev: '4',
  })
  assert.equal(api.resolveWorkerCount({ vk_hashes: slots }), 63)
  assert.equal(data.silent_hash_total_workers, '63')
})
