const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  effectiveConnectWorkers,
  accountBootWorkers,
  WORKERS_PER_GROUP,
  LEGACY_CAPTCHA_TARGET_WORKERS,
} = require('../src/main/workerLimits')

describe('effectiveConnectWorkers', () => {
  it('CALL IN starts all 63 workers without a ramp', () => {
    assert.equal(accountBootWorkers({
      isBootstrap: false,
      vkAuthMode: 'vk-account',
      hasVkToken: true,
      hashCount: 6,
      workers: 63,
    }), 63)
  })

  it('Teams starts all 63 workers without a ramp', () => {
    assert.equal(accountBootWorkers({
      isBootstrap: false,
      vkAuthMode: 'teams',
      hasVkToken: false,
      hashCount: 6,
      workers: 63,
    }), 63)
  })

  it('VK Calls keeps full stream_count (63)', () => {
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: false, vkAuthMode: 'vkcalls', streamCount: 63 }),
      63,
    )
  })

  it('legacy auto/manual captcha targets 27 (boot 9 separately)', () => {
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: false, vkAuthMode: 'legacy', streamCount: 63 }),
      LEGACY_CAPTCHA_TARGET_WORKERS,
    )
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: false, vkAuthMode: 'legacy', streamCount: 108 }),
      LEGACY_CAPTCHA_TARGET_WORKERS,
    )
    assert.equal(LEGACY_CAPTCHA_TARGET_WORKERS, 27)
    assert.equal(WORKERS_PER_GROUP, 9)
  })

  it('legacy does not exceed stream_count when lower', () => {
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: false, vkAuthMode: 'legacy', streamCount: 18 }),
      18,
    )
  })

  it('bootstrap is not capped by legacy rule', () => {
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: true, vkAuthMode: 'legacy', streamCount: 3 }),
      9,
    )
  })

  it('bootstrap is nine workers for teams and for a call', () => {
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: true, vkAuthMode: 'teams', streamCount: 3 }),
      9,
    )
    assert.equal(
      effectiveConnectWorkers({ isBootstrap: true, vkAuthMode: 'vk-account', streamCount: 9 }),
      9,
    )
    assert.equal(accountBootWorkers({
      isBootstrap: true,
      vkAuthMode: 'teams',
      hasVkToken: false,
      hashCount: 1,
      workers: 3,
    }), 9)
    assert.equal(accountBootWorkers({
      isBootstrap: true,
      vkAuthMode: 'vk-account',
      hasVkToken: true,
      hashCount: 1,
      workers: 3,
    }), 9)
  })
})
