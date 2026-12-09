const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const { probeTunnelHttp } = require('../src/main/vpn/wireguard')
const linux = require('../src/main/vpn/wireguardLinux')
const darwin = require('../src/main/vpn/wireguardDarwin')

function listen(handler) {
  const server = http.createServer(handler)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

test('a health answer means the temporary tunnel can take the login', async () => {
  const server = await listen((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"status":"ok"}')
  })
  try {
    const port = server.address().port
    assert.equal(await probeTunnelHttp(1000, { host: '127.0.0.1', port }), true)
  } finally {
    server.close()
  }
})

test('a silent API is not a ready temporary tunnel', async () => {
  const server = await listen(() => {})
  try {
    const port = server.address().port
    const started = Date.now()
    assert.equal(await probeTunnelHttp(300, { host: '127.0.0.1', port }), false)
    assert.ok(Date.now() - started < 1500)
  } finally {
    server.close()
  }
})

test('a closed API port is not a ready temporary tunnel', async () => {
  assert.equal(await probeTunnelHttp(300, { host: '127.0.0.1', port: 1 }), false)
})

test('linux and mac ask the same health check before login', async () => {
  assert.equal(linux.probeTunnelHttp, probeTunnelHttp)
  assert.equal(darwin.probeTunnelHttp, probeTunnelHttp)
  assert.equal(await linux.probeTunnelHttp(300, { host: '127.0.0.1', port: 1 }), false)
  assert.equal(await darwin.probeTunnelHttp(300, { host: '127.0.0.1', port: 1 }), false)
})

test('bootstrap login keeps the 25s the screen asked for', () => {
  const source = fs.readFileSync(require.resolve('../src/main/main'), 'utf8')
  assert.match(source, /vpnBootstrapMode \? 25_000 : 8000/)
})
