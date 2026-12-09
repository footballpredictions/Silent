const http = require('http')

/** Один GET /api/health. Молчание — сота не проксирует вход, без повторов и без публичного обхода. */
function probeTunnelHttp(timeoutMs = 6000, target = {}) {
  const host = target.host || '10.66.66.1'
  const port = target.port || 8000
  return new Promise((resolve) => {
    let done = false
    const finish = (ok) => {
      if (done) return
      done = true
      resolve(ok)
    }
    const req = http.get({
      host,
      port,
      path: '/api/health',
      timeout: timeoutMs,
    }, (res) => {
      res.resume()
      const status = res.statusCode || 0
      finish(status >= 200 && status < 500)
    })
    req.on('timeout', () => {
      req.destroy()
      finish(false)
    })
    req.on('error', () => finish(false))
  })
}

module.exports = { probeTunnelHttp }
