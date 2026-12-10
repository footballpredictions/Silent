const { execFile } = require('child_process')
const fs = require('fs')

function execFileText(command, args, timeout) {
  return new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, timeout, encoding: 'utf8' }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''))
    })
  })
}

function parseByteCount(text) {
  const value = Number(String(text).trim())
  return Number.isFinite(value) ? value : null
}

/** utun, на котором висит адрес туннеля 10.66. */
function tunnelNameFromIfconfig(text) {
  let current = ''
  for (const line of String(text).split(/\r?\n/)) {
    const head = line.match(/^([a-z]+\d+):/)
    if (head) {
      current = head[1]
      continue
    }
    if (current.startsWith('utun') && /^\s+inet 10\.66\./.test(line)) return current
  }
  return null
}

/** netstat -I utunN -b: отправлено и получено. Чужой формат — null. */
function parseDarwinNetstatBytes(text) {
  const lines = String(text).split(/\r?\n/)
  for (const line of lines) {
    const parts = line.trim().split(/\s+/).filter(Boolean)
    const link = parts.findIndex((part) => part.startsWith('<Link'))
    if (link < 0) continue
    let index = link + 1
    if (parts[index] && parts[index].includes(':')) index += 1
    const nums = parts.slice(index).map(Number)
    if (nums.length >= 6 && nums.every(Number.isFinite)) {
      return { sent: nums[5], received: nums[2] }
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const parts = lines[i].trim().split(/\s+/)
    if (parts.length >= 6 && parts.every((part) => /^\d+$/.test(part))) {
      const nums = parts.map(Number)
      return { sent: nums[5], received: nums[2] }
    }
  }
  return null
}

/** Счётчики адаптера туннеля. Нет интерфейса — null, это не обрыв. */
async function readTunnelCounters() {
  if (process.platform === 'win32') {
    const out = await execFileText('powershell.exe', [
      '-NoProfile',
      '-Command',
      "(Get-NetAdapterStatistics -Name 'wg-turn' -ErrorAction SilentlyContinue | Select-Object SentBytes,ReceivedBytes | ConvertTo-Json -Compress)",
    ], 8000)
    try {
      const row = JSON.parse(String(out).trim())
      const sent = Number(row?.SentBytes)
      const received = Number(row?.ReceivedBytes)
      if (Number.isFinite(sent) && Number.isFinite(received)) return { sent, received }
    } catch { /* интерфейс ещё не виден */ }
    return null
  }
  if (process.platform === 'linux') {
    try {
      const sent = parseByteCount(fs.readFileSync('/sys/class/net/wg-turn/statistics/tx_bytes', 'utf8'))
      const received = parseByteCount(fs.readFileSync('/sys/class/net/wg-turn/statistics/rx_bytes', 'utf8'))
      if (sent != null && received != null) return { sent, received }
    } catch { /* нет интерфейса */ }
    return null
  }
  if (process.platform === 'darwin') {
    const listing = await execFileText('ifconfig', [], 4000)
    const name = tunnelNameFromIfconfig(listing)
    if (!name) return null
    const stats = await execFileText('netstat', ['-I', name, '-b'], 4000)
    return parseDarwinNetstatBytes(stats)
  }
  return null
}

/** Как Android TunnelDataWatch: простой туннель не считается обрывом, молчание при росте отправки — да. */
class TunnelDataWatch {
  constructor() {
    this.previous = null
    this.waitingSince = 0
    this.attemptedSent = -1
    this.lastAttempt = 0
  }

  observe(sample, now) {
    const old = this.previous
    this.previous = sample
    if (old == null || sample.sent < old.sent || sample.received < old.received) {
      this.waitingSince = 0
      this.attemptedSent = -1
      return false
    }
    if (sample.received > old.received) {
      this.waitingSince = 0
      return false
    }
    if (sample.sent > old.sent && this.waitingSince === 0) this.waitingSince = now
    return this.waitingSince > 0
      && now - this.waitingSince >= 12_000
      && sample.sent > this.attemptedSent
      && (this.lastAttempt === 0 || now - this.lastAttempt >= 60_000)
  }

  attempted(now) {
    this.attemptedSent = this.previous ? this.previous.sent : -1
    this.lastAttempt = now
    this.waitingSince = 0
  }

  reset() {
    this.previous = null
    this.waitingSince = 0
    this.attemptedSent = -1
    this.lastAttempt = 0
  }
}

module.exports = {
  TunnelDataWatch,
  readTunnelCounters,
  parseByteCount,
  tunnelNameFromIfconfig,
  parseDarwinNetstatBytes,
}
