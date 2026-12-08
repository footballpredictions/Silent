const fs = require('fs')
const path = require('path')

function accountPath(userData) {
  return path.join(userData, 'vk-account.json')
}

function uniqueHashes(hashes) {
  return [...new Set((hashes || []).map(hash => String(hash || '').trim()).filter(hash => hash.length >= 6))].slice(0, 6)
}

function saveVkAccount(userData, account) {
  const token = String(account?.token || '').trim()
  const hashes = uniqueHashes(account?.hashes)
  if (!token || hashes.length < 6) return false
  fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(accountPath(userData), JSON.stringify({ token, hashes }))
  try { fs.chmodSync(accountPath(userData), 0o600) } catch { /* Windows */ }
  return true
}

function loadVkAccount(userData) {
  try {
    const raw = JSON.parse(fs.readFileSync(accountPath(userData), 'utf8'))
    const token = String(raw.token || '').trim()
    const hashes = uniqueHashes(raw.hashes)
    if (!token || hashes.length < 6) return null
    return { token, hashes, bootstrap: hashes[0], main: hashes.slice() }
  } catch {
    return null
  }
}

function applySavedVkAccount(config, saved) {
  const source = config || {}
  if (!saved) return { config: source, restored: false }
  const mode = String(source.vkAuthMode || source.vk_auth_mode || 'teams').trim().toLowerCase()
  if (source.is_bootstrap || mode === 'legacy') return { config: source, restored: false }
  const token = String(source.vk_access_token || source.vkAccessToken || '').trim()
  const hashes = (source.vk_hashes || []).map(hash => String(hash || '').trim()).filter(Boolean)
  const next = { ...source }
  let restored = false
  if (!token) {
    next.vk_access_token = saved.token
    restored = true
  }
  if (hashes.length < 6) {
    next.vk_hashes = saved.main
    restored = true
  }
  if (restored) {
    next.stream_count = 63
    next.vkAuthMode = 'vk-account'
    next.vk_auth_mode = 'vk-account'
  }
  return { config: next, restored }
}

function forgetVkAccount(userData) {
  try { fs.unlinkSync(accountPath(userData)) } catch { /* уже нет */ }
  return true
}

module.exports = { saveVkAccount, loadVkAccount, applySavedVkAccount, forgetVkAccount }
