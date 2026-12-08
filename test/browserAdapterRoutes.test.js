const { test } = require('node:test')
const assert = require('node:assert/strict')
const { adapterScript, adapterRoutes } = require('../src/main/vpn/browserRouter')

test('the temporary tunnel routes only the API subnet', () => {
  assert.deepEqual(adapterRoutes(false), ['10.66.66.0/24'])
  const script = adapterScript('10.66.66.2', 1200, { full: false })
  assert.match(script, /10\.66\.66\.0\/24/)
  assert.match(script, /Remove-NetRoute/)
  assert.match(script, /Get-NetAdapter -Name 'wg-turn' -ErrorAction SilentlyContinue/)
  assert.doesNotMatch(script, /Get-NetAdapter -Name 'wg-turn' -ErrorAction Stop/)
  assert.doesNotMatch(script, /New-NetRoute[\s\S]*0\.0\.0\.0\/1/)
})

test('the main tunnel still captures both halves of the internet', () => {
  assert.deepEqual(adapterRoutes(true), ['0.0.0.0/1', '128.0.0.0/1'])
  const script = adapterScript('10.66.66.2', 1200)
  assert.match(script, /0\.0\.0\.0\/1/)
  assert.match(script, /128\.0\.0\.0\/1/)
})
