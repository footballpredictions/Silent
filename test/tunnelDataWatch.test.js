const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  TunnelDataWatch,
  parseByteCount,
  tunnelNameFromIfconfig,
  parseDarwinNetstatBytes,
} = require('../src/main/vpn/tunnelDataWatch')
const { isVpnInterface } = require('../src/main/vpn/networkRecovery')

test('idle tunnel does not ask for a probe', () => {
  const watch = new TunnelDataWatch()
  for (let time = 1; time <= 3_600_001; time += 2_000) {
    assert.equal(watch.observe({ sent: 10, received: 10 }, time), false)
  }
})

test('packets leaving with no replies ask for a probe', () => {
  const watch = new TunnelDataWatch()
  assert.equal(watch.observe({ sent: 10, received: 10 }, 1), false)
  assert.equal(watch.observe({ sent: 11, received: 10 }, 2_001), false)
  assert.equal(watch.observe({ sent: 14, received: 10 }, 14_001), true)
})

test('a reply or a counter reset clears the suspicion', () => {
  const watch = new TunnelDataWatch()
  watch.observe({ sent: 10, received: 10 }, 1)
  watch.observe({ sent: 11, received: 10 }, 2_001)
  assert.equal(watch.observe({ sent: 12, received: 11 }, 14_001), false)
  assert.equal(watch.observe({ sent: 0, received: 0 }, 40_001), false)
  assert.equal(watch.observe({ sent: 0, received: 0 }, 100_001), false)
})

test('a probe is not repeated until new packets leave', () => {
  const watch = new TunnelDataWatch()
  watch.observe({ sent: 10, received: 10 }, 1)
  watch.observe({ sent: 11, received: 10 }, 2_001)
  assert.equal(watch.observe({ sent: 12, received: 10 }, 14_001), true)
  watch.attempted(14_001)
  assert.equal(watch.observe({ sent: 13, received: 10 }, 20_001), false)
  assert.equal(watch.observe({ sent: 14, received: 10 }, 40_001), false)
  assert.equal(watch.observe({ sent: 15, received: 10 }, 74_001), true)
  watch.attempted(74_001)
  assert.equal(watch.observe({ sent: 15, received: 10 }, 150_001), false)
})

test('linux counter text is a pair of byte counts', () => {
  assert.equal(parseByteCount('1200\n'), 1200)
  assert.equal(parseByteCount('нет'), null)
})

test('mac finds the utun that carries the tunnel address', () => {
  const listing = [
    'utun0: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1380',
    '\tinet 10.0.0.1 --> 10.0.0.1 netmask 0xffffffff',
    'utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1420',
    '\tinet 10.66.1.8 --> 10.66.1.8 netmask 0xffffffff',
    'en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500',
    '\tinet 192.168.1.20 netmask 0xffffff00 broadcast 192.168.1.255',
  ].join('\n')
  assert.equal(tunnelNameFromIfconfig(listing), 'utun4')
  assert.equal(tunnelNameFromIfconfig('en0: flags=8863\n\tinet 192.168.1.20'), null)
})

test('mac netstat bytes are sent and received on the tunnel link', () => {
  const linked = [
    'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
    'utun4      1500  <Link#20>                        15     0       4000       20     0       9000     0',
  ].join('\n')
  assert.deepEqual(parseDarwinNetstatBytes(linked), { sent: 9000, received: 4000 })
  const table = [
    '            input          (utun4)           output',
    '   packets  errs      bytes    packets  errs      bytes colls',
    '        15     0       4000         20     0       9000     0',
  ].join('\n')
  assert.deepEqual(parseDarwinNetstatBytes(table), { sent: 9000, received: 4000 })
  assert.equal(parseDarwinNetstatBytes(''), null)
})

test('the mac tunnel interface is not treated as the physical network', () => {
  assert.equal(isVpnInterface('utun4'), true)
  assert.equal(isVpnInterface('wg-turn'), true)
  assert.equal(isVpnInterface('en0'), false)
  assert.equal(isVpnInterface('wlan0'), false)
})
