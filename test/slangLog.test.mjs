import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { maskLog, unmaskLog } from '../src/renderer/slangLog.mjs'

describe('slang log', () => {
  it('hides the stack and reads the engine lines back', () => {
    const lines = [
      '[Основной] VK Teams: слотов=6, Потоков=63',
      'Main: vpnConnect n=63 hashes=6 vk=teams',
      'CALL IN: звонков 6',
      'Нет VK-хеша для bootstrap',
      'cloak ready, turn conf wg-turn.conf',
      'register: no tunnel key',
      'vpnConnect n=9 hashes=1 vk=vk-account',
      '[olcrtc] sing-box up',
      'без снятия туннеля',
    ]
    for (const line of lines) {
      const masked = maskLog(line)
      for (const word of ['WireGuard', 'TURN', 'VK', 'vkteams', 'хеш', 'воркер', 'cloak', 'tunnel', 'sing-box', 'olcrtc']) {
        assert.equal(masked.toLowerCase().includes(word.toLowerCase()), false, `${word} still in ${masked}`)
      }
      assert.equal(unmaskLog(masked), line)
    }
    assert.equal(maskLog('[Основной] VK Teams: слотов=6, Потоков=63'), '[Основной] магистраль: слотов=6, Потоков=63')
    assert.equal(maskLog('основной канал workers=63 hashes=6'), 'основной канал нитей=63 линков=6')
    assert.equal(maskLog('временный канал включён n=9'), 'временный канал включён потоков=9')
    assert.equal(unmaskLog(maskLog('wg show')), 'WG show')
    assert.equal(unmaskLog(maskLog('[dtls] ok')), '[DTLS] ok')
  })
})
