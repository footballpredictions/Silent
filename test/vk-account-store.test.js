const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { saveVkAccount, loadVkAccount, applySavedVkAccount, forgetVkAccount } = require('../src/main/vk/accountStore')

const hashes = ['boot123456', 'main123456', 'main223456', 'main323456', 'main423456', 'main523456']

describe('saved VK account', () => {
  it('restores the token and six calls when the profile cache has one server hash', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-account-'))
    assert.equal(saveVkAccount(dir, { token: 'account-token', hashes }), true)
    const saved = loadVkAccount(dir)
    const applied = applySavedVkAccount({
      vk_hashes: ['serveronly1'],
      stream_count: 9,
      vkAuthMode: 'teams',
    }, saved)
    assert.equal(applied.restored, true)
    assert.equal(applied.config.vk_access_token, 'account-token')
    assert.deepEqual(applied.config.vk_hashes, hashes)
    assert.equal(applied.config.stream_count, 63)
    assert.equal(applied.config.vkAuthMode, 'vk-account')
  })

  it('keeps a connect that already has the account token and six calls', () => {
    const applied = applySavedVkAccount({
      vk_access_token: 'fresh',
      vk_hashes: hashes,
      stream_count: 63,
      vkAuthMode: 'vk-account',
    }, { token: 'stored', main: ['other123456'] })
    assert.equal(applied.restored, false)
    assert.equal(applied.config.vk_access_token, 'fresh')
    assert.deepEqual(applied.config.vk_hashes, hashes)
  })

  it('forgets the saved account so the next connect stays on Teams', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-account-'))
    assert.equal(saveVkAccount(dir, { token: 'account-token', hashes }), true)
    forgetVkAccount(dir)
    assert.equal(loadVkAccount(dir), null)
  })
})
