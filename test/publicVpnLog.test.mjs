import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { publicVpnLog } from '../src/renderer/publicVpnLog.mjs'
import { maskLog } from '../src/renderer/slangLog.mjs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { parseLibclientLine } = require('../src/main/libclientLogParser.js')

describe('visible VPN journal', () => {
  it('keeps transport progress and all known retry counts without claiming internet works', () => {
    const raw = '[Workers] Готово=46/63; соединений=46; TURN=3; DTLS=1; GETCONF=2; повторы=6; остановлены=1; ещё не стартовали=4; причины: TURN 403=2, DTLS таймаут=3, передача данных=1'
    const msg = publicVpnLog(raw).message
    for (const fragment of ['Готово=46/63', 'соединений=46', 'TURN=3', 'DTLS=1', 'GETCONF=2', 'повторы=6', 'остановлены=1', 'ещё не стартовали=4', 'TURN 403=2', 'DTLS таймаут=3']) assert.ok(msg.includes(fragment), fragment)
    assert.match(maskLog(publicVpnLog('[VPN] tunnel ready (WG + 57/63 workers)').message), /\[релей\] Набор · готово при запуске 57\/63/)
    assert.match(publicVpnLog('[READY] Канал готов ✓').message, /Поток готов/)
    assert.equal(publicVpnLog('[СТАТИСТИКА] Активных: 63 | Трафик: 0.63 МБ').message, '[СТАТИСТИКА] Активных: 63 | Трафик: 0.63 МБ')
  })

  it('shows the DNS mode and actual session events without exposing addresses', () => {
    assert.equal(publicVpnLog('[VPN] DNS режим: Как на сервере').message, 'DNS: Как на сервере')
    assert.equal(publicVpnLog('[VPN] DNS режим: Свой DNS').message, 'DNS: Свой DNS')
    assert.equal(publicVpnLog('[WG] DNS из меню: 1.1.1.1'), null)
    for (const [raw, expected] of [
      ['[ВОРКЕР #3] [DTLS] Рукопожатие (Handshake)...', '[хендшейк] установка сессии…'],
      ['[ВОРКЕР #3] [DTLS] Соединение установлено ✓', '[хендшейк] Соединение установлено ✓'],
    ]) {
      const parsed = parseLibclientLine(raw)
      assert.equal(maskLog(publicVpnLog(parsed.message).message), expected)
    }
    assert.equal(maskLog(publicVpnLog('[КОНФИГ] Сохранён в wg-turn.conf').message), '[КОНФИГ] Сохранён в оверлей.conf')
  })

  it('preserves actual gateway, API, route, stall and probe outcomes', () => {
    const cases = [
      ['[WG] Проверка шлюза: ответил', /шлюза: ответил/],
      ['[wg] ПРОВЕРКА ШЛЮЗА: НЕТ ОТВЕТА', /шлюза: не ответил/],
      ['[WG] tunnel API 10.66.66.1:8000 FAIL', /Канала: не ответил/],
      ['[WG] tunnel API 10.66.66.1:8000 ok', /Канала: ответил/],
      ['[API] tunnel read ECONNRESET — публичный API', /канала: ошибка \(ECONNRESET\)/],
      ['[API] public HTTP 503 https://example.test?token=secret', /публичный: ошибка \(HTTP 503\)/],
      ['[VPN] туннель молчит при живой сети — перезапуск канала', /Нет ответа при живой сети/],
      ['[WG] Bypass API не применён', /Маршрут: не применён/],
      ['[WG] Bypass TURN chunk 1: повтор…', /Маршрут: повтор/],
      ['[WG] utun/служба живы, но install/probe не OK — НЕ считаем успехом', /проверка не пройдена/],
      ['[WG] syncconf: 10.66.66.1:8000 мёртв — полная переустановка', /проверка не пройдена/],
    ]
    for (const [raw, want] of cases) assert.match(publicVpnLog(raw).message, want, raw)
    assert.equal(publicVpnLog('[WG] Проверка шлюза: ответил', true).isError, true)
    assert.equal(publicVpnLog('[VPN] tunnel ready (WG + 57/63 workers)', true).isError, true)
    assert.equal(publicVpnLog('[ол] soft-miss: timeout'), null)
    assert.equal(publicVpnLog('[ол] soft-miss: timeout', true).isError, true)
  })

  it('never copies supplied paths, addresses, tokens, UUIDs or unknown reason text', () => {
    const secret = '192.177.26.38 https://example.test/?token=secret C:\\secret\\wireguard.exe 473d26f4-43a1-4459-a289-f5be819b2351'
    for (const raw of [
      `[WG] Проверка шлюза: ответил ${secret}`,
      `[API] public HTTP 503 ${secret}`,
      `[WG] Bypass API не применён ${secret}`,
      `[Workers] Готово=46/63; повторы=6; причины: TURN 403=2, ${secret}=1`,
      `unknown error ${secret}`,
    ]) {
      const message = maskLog(publicVpnLog(raw, raw.startsWith('unknown'))?.message || '')
      for (const piece of ['192.177', 'https:', 'secret', '473d26f4', 'wireguard.exe']) assert.equal(message.includes(piece), false, raw)
    }
    assert.equal(publicVpnLog(`Main: connect from cache slot=server4 device=${secret}`), null)
    assert.equal(publicVpnLog(`[WG] MTU = 1200 ${secret}`), null)
  })
})
