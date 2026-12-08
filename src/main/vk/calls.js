const crypto = require('crypto')
const { extractCallHash } = require('./policy')

const API = 'https://api.vk.ru/method'
const TOTAL = 6

async function vkPost(method, token, fields = {}) {
  const body = new URLSearchParams({ v: '5.199', ...fields })
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`VK HTTP ${res.status}`)
  if (data.error) {
    const code = data.error.error_code
    const msg = data.error.error_msg || method
    throw new Error(code ? `[${code}] ${msg}` : msg)
  }
  return data
}

function currentCallIds(data) {
  const items = data?.response?.items || []
  const ids = []
  for (const item of items) {
    const call = item?.active_call || item
    const id = String(call?.call_id || call?.id || item?.call_id || '').trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

async function closeOpenCalls(token) {
  let data
  try {
    data = await vkPost('messages.getCurrentCalls', token)
  } catch {
    return
  }
  for (const id of currentCallIds(data)) {
    try {
      await vkPost('calls.forceFinish', token, { call_id: id })
    } catch {
      /* leftover room can stay; new calls still proceed */
    }
  }
}

async function createCall(token) {
  const data = await vkPost('calls.start', token)
  const response = data.response || {}
  const hash = extractCallHash(response.ok_join_link) || extractCallHash(response.join_link)
  if (!hash || !response.call_id) throw new Error('calls.start без хеша')
  return { callId: String(response.call_id), hash, joinLink: String(response.join_link || '') }
}

async function leaveCall(token, call) {
  try {
    const issued = await vkPost('messages.getCallToken', token, { env: 'production' })
    const callToken = issued.response?.token
    if (!callToken) return
    const deviceId = crypto.randomUUID()
    const sessionBody = new URLSearchParams({
      method: 'auth.anonymLogin',
      format: 'JSON',
      application_key: 'CGMMEJLGDIHBABABA',
      session_data: JSON.stringify({
        version: 3,
        device_id: deviceId,
        client_version: '1.0.1',
        auth_token: callToken,
      }),
    })
    const login = await fetch('https://calls.okcdn.ru/fb.do', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: sessionBody,
    })
    const session = await login.json()
    const sessionKey = session.session_key
    if (!sessionKey) return
    const hangup = new URLSearchParams({
      method: 'vchat.hangupConversation',
      format: 'JSON',
      application_key: 'CGMMEJLGDIHBABABA',
      session_key: sessionKey,
      conversationId: call.callId,
      reason: 'HUNGUP',
    })
    await fetch('https://calls.okcdn.ru/fb.do', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: hangup,
    })
  } catch {
    /* the join link stays usable even if the owner leave request fails */
  }
}

async function createAccountCallSet(token) {
  await closeOpenCalls(token)
  const hashes = []
  let attempts = 0
  while (hashes.length < TOTAL && attempts < TOTAL + 4) {
    if (attempts > 0) await new Promise(resolve => setTimeout(resolve, 380))
    attempts += 1
    try {
      const call = await createCall(token)
      await leaveCall(token, call)
      if (!hashes.includes(call.hash)) hashes.push(call.hash)
    } catch (error) {
      if (hashes.length === 0 && attempts >= 3) throw error
    }
  }
  if (hashes.length < TOTAL) throw new Error('Не удалось создать звонки VK')
  return { bootstrap: hashes[0], main: hashes.slice(), hashes }
}

async function resolveUserId(token) {
  const data = await vkPost('users.get', token)
  const id = data.response?.[0]?.id
  if (!id) throw new Error('users.get пустой')
  return id
}

module.exports = { createAccountCallSet, resolveUserId, extractCallHash, currentCallIds }
