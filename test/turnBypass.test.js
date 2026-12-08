const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')

// На Mac и Linux require('./wireguard') отдаёт другую реализацию туннеля.
// Разбор строки TURN живёт в общем Windows-файле и проверяется оттуда на всех ОС.
const source = fs.readFileSync(require.resolve('../src/main/vpn/wireguard.js'), 'utf8')
const start = source.indexOf('function isPublicTurnIp(')
const end = source.indexOf('function queueTurnIp(')
const parsed = vm.runInNewContext(`${source.slice(start, end)}\n(turnIpsFromLog)`)
const turnIpsFromLog = line => JSON.parse(JSON.stringify(parsed(line)))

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
