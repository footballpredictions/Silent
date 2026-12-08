const { test } = require('node:test')
const assert = require('node:assert/strict')
const { turnIpsFromLog } = require('../src/main/vpn/wireguard')

test('a Teams credential line lists every TURN relay', () => {
  const ips = turnIpsFromLog(
    '[STREAM 700] [VK Teams] Креды получены из кэша (слот 1): TURN 91.231.135.154:19302, 95.163.34.139:19302',
  )
  assert.deepEqual(ips, ['91.231.135.154', '95.163.34.139'])
})

test('a quota note without an address is not a relay', () => {
  assert.deepEqual(turnIpsFromLog('[TURN] Квота, следующий сервер'), [])
})

test('the tunnel and LAN addresses are not treated as relays', () => {
  assert.deepEqual(
    turnIpsFromLog('TURN 10.66.66.1:8000, 192.168.1.1:19302, 91.231.135.154:19302'),
    ['91.231.135.154'],
  )
})
