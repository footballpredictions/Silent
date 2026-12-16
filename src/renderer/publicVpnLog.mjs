/** Journal messages are reconstructed from fixed vocabulary, never from raw details. */
const reasons = new Set([
  'TURN квота', 'TURN 403', 'TURN 437', 'TURN 438', 'TURN 401', 'сокет/STUN',
  'DTLS таймаут', 'TURN Allocate', 'TURN неполный ответ', 'GETCONF',
  'передача данных', 'сеть', 'соединение закрыто',
])
const entry = (key, message, isError = false) => ({ key, message, isError })

function progress(text) {
  const head = text.match(/^\[Workers\]\s*Готово=(\d{1,3})\/(\d{1,3})(?:;|$)/i)
  if (!head) return null
  const parts = [`Готово=${head[1]}/${head[2]}`]
  for (const name of ['соединений', 'TURN', 'DTLS', 'GETCONF', 'повторы', 'остановлены', 'ещё не стартовали']) {
    const m = text.match(new RegExp(`(?:^|;\\s*)${name}=(\\d{1,3})(?=;|$)`, 'i'))
    if (m) parts.push(`${name}=${m[1]}`)
  }
  const tail = text.match(/;\s*причины:\s*([^;]*)/i)
  if (tail) {
    const found = tail[1].split(',').map(s => s.trim()).map(s => {
      const m = s.match(/^(.*?)=(\d{1,3})$/)
      return m && reasons.has(m[1]) ? `${m[1]}=${m[2]}` : ''
    }).filter(Boolean)
    if (found.length) parts.push(`причины: ${found.join(', ')}`)
  }
  return entry('progress', `[Workers] ${parts.join('; ')}`)
}

export function publicVpnLog(raw, isError = false, isWarning = false) {
  const s = String(raw ?? '').replace(/^\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+/, '').trim()
  if (!s) return null
  if (!isError && /^\[VPN\] DNS режим: Как на сервере$/i.test(s)) return entry('dns_mode', 'DNS: Как на сервере')
  if (!isError && /^\[VPN\] DNS режим: Свой DNS$/i.test(s)) return entry('dns_mode', 'DNS: Свой DNS')
  if (!isError && /^\[DTLS\] Рукопожатие…$/i.test(s)) return entry('dtls_start', '[DTLS] Рукопожатие…')
  if (!isError && /^\[DTLS\] Соединение установлено ✓$/i.test(s)) return entry('dtls_connected', '[DTLS] Соединение установлено ✓')
  const p = progress(s)
  if (p && !isError) return p

  // These are actual checks, unlike worker readiness, which only describes transport.
  if (!isError && /^\[WG\] Проверка шлюза: ответил(?:\s|$)/i.test(s)) return entry('gateway_ok', '[СЕТЬ] Проверка шлюза: ответил')
  if (/^\[WG\] Проверка шлюза: (?:не ответил|нет ответа)(?:\s|$)/i.test(s)) return entry('gateway_fail', '[СЕТЬ] Проверка шлюза: не ответил', true)
  if (!isError && /^\[WG\] tunnel API\b.*\bok\b/i.test(s)) return entry('tunnel_api_ok', '[API] Канала: ответил')
  if (/^\[WG\] tunnel API\b.*\bFAIL\b/i.test(s)) return entry('tunnel_api_fail', '[API] Канала: не ответил', true)
  if (/^\[VPN\] туннель молчит при живой сети — перезапуск канала/i.test(s)) return entry('stall_restart', '[КАНАЛ] Нет ответа при живой сети — перезапуск транспорта', true)
  if (/^\[WG\].*(?:full tunnel upgrade failed|Bypass .*не применён)/i.test(s)) return entry('route_failed', '[СЕТЬ] Маршрут: не применён', true)
  if (/^\[WG\].*Bypass .*chunk \d+: повтор/i.test(s)) return entry('route_retry', '[СЕТЬ] Маршрут: повтор применения')
  if (/^\[WG\].*(?:install\/probe не OK|syncconf:.*мёртв|syncconf не удался)/i.test(s)) return entry('adapter_probe_failed', '[СЕТЬ] Адаптер: проверка не пройдена, восстановление', true)
  if (!isError && /^\[WG\] Туннель\/служба активны после таймаута — считаем успехом/i.test(s)) return entry('adapter_ready', '[СЕТЬ] Адаптер активен')
  if (/^\[Sites\].*Failed to set foreign adapter name.*Code 0x00000490/i.test(s) && !isError) return null

  const systemCode = s.match(/\b(ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EACCES)\b/i)?.[1]?.toUpperCase()
  const http = s.match(/\bHTTP(?:\s+(?:status|код))?[\s:=]+([45]\d\d)\b/i)?.[1]
  const nonFatal = /operation not permitted|unreachable network|Failed to send packet|prefetch 498|soft-miss|exit/i.test(s)
  const failure = isError || (!nonFatal && (!!systemCode || /\b(?:error|fail(?:ed|ure)?|fatal|timeout|timed out|refused|unreachable)\b|ошибк[аиуеой]*|тайм.?аут|не удалось|не выполнен[оа]?|не удался|не найден|сбой/i.test(s)))
  const api = /^\[API\]|^(?:Main: )?.*\bAPI\b/i.test(s)
  if (api && !failure && !http && /\b(?:ok|success)\b/i.test(s)) {
    const path = /\btunnel\b|канал/i.test(s) ? 'канала' : /\bpublic\b|публичн/i.test(s) ? 'публичный' : 'запрос'
    return entry(`api_${path}_ok`, `[API] ${path}: ответил`)
  }
  if (api && (failure || isWarning || http)) {
    const path = /\btunnel\b|канал/i.test(s) ? 'канала' : /\bpublic\b|публичн/i.test(s) ? 'публичный' : 'запрос'
    const detail = [http ? `HTTP ${http}` : '', systemCode || ''].filter(Boolean).join(', ')
    return entry(`api_${path}_${http || ''}_${systemCode || ''}`, `[API] ${path}: ${failure || http ? 'ошибка' : 'предупреждение'}${detail ? ` (${detail})` : ''}`, failure || !!http)
  }
  if (failure || isWarning) {
    const stage = /\[(?:WG|WireGuard)\]|адаптер|interface/i.test(s) ? 'адаптер'
      : /\[(?:Sites|Apps)\]/i.test(s) ? 'правила приложений'
        : /\bDNS\b/i.test(s) ? 'DNS'
          : /\b(?:DTLS|handshake)\b|рукопожат/i.test(s) ? 'соединение'
            : /\b(?:TURN|relay)\b|реле/i.test(s) ? 'релей'
              : /конфиг|GETCONF/i.test(s) ? 'конфигурация'
                : /captcha|капч/i.test(s) ? 'проверка'
                  : /\[Update\]|^Update:/i.test(s) ? 'обновление' : 'канал'
    const why = /timeout|timed out|тайм.?аут/i.test(s) ? 'тайм-аут' : 'ошибка'
    return entry(`diagnostic_${stage}_${why}_${systemCode || ''}`, `[${failure ? 'Ошибка' : 'Предупреждение'}] ${stage}: ${failure ? why : 'проверка'}${systemCode ? ` (${systemCode})` : ''}`, failure)
  }
  const stats = s.match(/Активных:\s*(\d{1,3})\s*\|\s*Трафик:\s*(\d{1,9}(?:[.,]\d{1,3})?)\s*(КБ|МБ|ГБ|KB|MB|GB)(?=\s|$)/i)
  if (stats) return entry('stats', `[СТАТИСТИКА] Активных: ${stats[1]} | Трафик: ${stats[2]} ${stats[3]}`)
  const ready = s.match(/^\[VPN\].*ready.*?(\d{1,3})\s*\/\s*(\d{1,3})/i)
  if (ready) return entry('ready', `[TURN] Набор · готово при запуске ${ready[1]}/${ready[2]}`)
  if (/^\[READY\]/.test(s)) return entry('ready', '[READY] Поток готов ✓')
  if (/Конфиг получен/i.test(s)) return entry('config_received', '[КОНФИГ] Конфиг получен')
  if (/\[КОНФИГ\].*Сохран/i.test(s)) return entry('config_saved', '[КОНФИГ] Сохранён в wg-turn.conf')
  if (/\[ВК\].*Учётные данные проверены/i.test(s)) return entry('credentials', '[ВК] Учётные данные проверены ✓')
  if (/\[WRAP\].*Ключ выведен/i.test(s)) return entry('frame', '[WRAP] Ключ выведен из пароля, режим RTP AEAD активен')
  if (/\[КАПЧА\].*(?:решена|решено)/i.test(s)) return entry('captcha_done', '[КАПЧА] Решена ✓')
  if (/\[КАПЧА\].*(?:Решение|окно браузера)/i.test(s)) return entry('captcha_start', '[КАПЧА] Проверка…')
  const setup = s.match(/^(?:Main:\s*)?vpnConnect\s+n=(\d{1,3})\s+hashes=(\d{1,3})\s+vk=teams(?:\s|$)/i)
  if (setup) return entry('setup', `[Основной] VK Teams: слотов=${setup[2]}, Потоков=${setup[1]}`)
  if (/^(?:Main: )?(?:vpnConnect start|connect start)$/i.test(s) || /^\[VPN\].*connect\b/i.test(s)) return entry('connect_start', '[КЛИЕНТ] Подключение…')
  if (/\[WG\].*(?:активен|поднят|UP\b)/i.test(s) && !/IPv6|bypass|обход/i.test(s)) return entry('adapter_ready', 'WireGuard UP ✓')
  return null
}
