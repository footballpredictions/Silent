import { useCallback, useEffect, useRef, useState } from 'react'

type Server = {
  id: string
  name: string
  slot_label?: string | null
  status: 'available' | 'failed' | 'unchecked'
  channel: string | null
  passed: number
  completed: number
  checked_at: string | null
}

type Run = { id: string; source: string; state: string }
type RunStatus = { running?: boolean; run?: Run; last_manual_run?: Run }

const api = '/api/admin/hive'
const statuses = {
  available: { label: 'Отвечает из РФ', tone: 'text-emerald-300' },
  failed: { label: 'Проверка из РФ не прошла', tone: 'text-rose-300' },
  unchecked: { label: 'Нет свежей проверки из РФ', tone: 'text-slate-400' },
}

export default function HiveAvailabilityPanel({ token, refreshRequest }: { token: string; refreshRequest: number }) {
  const [servers, setServers] = useState<Server[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [check, setCheck] = useState<{ id?: string } | null>(null)
  const [progress, setProgress] = useState('')
  const [notice, setNotice] = useState('')
  const starting = useRef(false)
  const lastRefreshRequest = useRef(refreshRequest)

  const fetchJson = useCallback(async (path: string, signal: AbortSignal) => {
    const response = await fetch(api + path, {
      headers: { Authorization: `Bearer ${token}` }, signal, cache: 'no-store',
    })
    if (!response.ok) throw new Error(`Request failed: ${response.status}`)
    return response.json()
  }, [token])

  const startCheck = useCallback(async () => {
    if (starting.current || check) return
    starting.current = true
    setProgress('Отправляю запрос…')
    setNotice('')
    try {
      const response = await fetch(`${api}/availability/run`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
      })
      if (!response.ok && response.status !== 409) throw new Error(`Request failed: ${response.status}`)
      const data = await response.json()
      setCheck({ id: typeof data.request_id === 'string' ? data.request_id : undefined })
      setProgress('Проверка в очереди…')
    } catch {
      setProgress('')
      setNotice('Не удалось запустить проверку. Попробуйте ещё раз.')
    } finally {
      starting.current = false
    }
  }, [check, token])

  useEffect(() => {
    if (refreshRequest === lastRefreshRequest.current) return
    lastRefreshRequest.current = refreshRequest
    void startCheck()
  }, [refreshRequest, startCheck])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      try {
        let completed = false
        if (check) {
          const state: RunStatus = await fetchJson('/availability?status_only=true', signal)
          if (controller.signal.aborted) return
          const last = state.last_manual_run
          const result = check.id ? (last?.id === check.id ? last : undefined) : (!state.running ? last : undefined)
          if (result?.state === 'failed') {
            setNotice('Проверка завершилась с ошибкой. Показаны предыдущие замеры.')
            setProgress('')
            setCheck(null)
            return
          }
          completed = result?.state === 'completed'
          if (!completed && state.running) {
            const running = state.run?.state === 'running' && state.run.source === 'manual'
            setProgress(running ? 'Идёт проверка из РФ…' : 'Проверка в очереди…')
            return
          }
        }
        const data = await fetchJson('/vpn-availability', signal)
        if (!Array.isArray(data.servers)) throw new Error('Missing server availability')
        if (controller.signal.aborted) return
        setServers(data.servers)
        setLoadError(false)
        if (check) {
          setNotice(completed ? 'Замеры обновлены.' : 'Сервер не подтвердил итог проверки.')
          setProgress('')
          setCheck(null)
        }
      } catch {
        if (controller.signal.aborted) return
        if (check) setProgress('Не удалось получить статус проверки. Повторяю…')
        else setLoadError(true)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, check ? 2_500 : 20_000)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [fetchJson, refresh, check])

  return (
    <div className="px-4 pb-4 md:px-5 md:pb-5">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={Boolean(progress)} onClick={() => void startCheck()}
          className="rounded-lg border border-[#333] bg-[#1a1a1a] px-3 py-2 text-xs text-slate-200 hover:bg-[#222] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50">
          Проверить сейчас
        </button>
        {(progress || notice) && <p role="status" className="text-xs text-slate-300">{progress || notice}</p>}
      </div>
      {loadError ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p role="status" className="text-amber-300">Не удалось загрузить статусы серверов.</p>
          <button type="button" onClick={() => setRefresh(value => value + 1)}
            className="rounded px-2 py-1 text-sky-300 hover:text-sky-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Повторить</button>
        </div>
      ) : servers === null ? (
        <p role="status" className="text-sm text-slate-400">Загружаю статусы серверов…</p>
      ) : servers.length === 0 ? (
        <p className="text-sm text-slate-400">Серверов для проверки пока нет.</p>
      ) : (
        <>
          <p className="mb-2 text-xs text-slate-400">
            Автоматические сетевые замеры с российских точек Check-Host. Для проверки VPN нужен ответ через туннель.
          </p>
          <ul aria-label="Подключение из РФ" className="divide-y divide-[#272727] border-y border-[#272727]">
            {servers.map(item => {
              const status = statuses[item.status] ?? statuses.unchecked
              return (
                <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
                  <span className="min-w-0 font-medium text-slate-100 [overflow-wrap:anywhere]">
                    {item.slot_label || item.name}
                    {item.slot_label && <span className="ml-2 text-xs font-normal text-slate-400">{item.name}</span>}
                  </span>
                  <div className="min-w-0 text-left sm:text-right">
                    <span className={status.tone}>{status.label}</span>
                    {item.channel && <span className="ml-2 text-xs text-slate-400" title="Успешные замеры из завершённых">{item.channel} · {item.passed}/{item.completed}</span>}
                    {item.checked_at && (
                      <time dateTime={item.checked_at} className="ml-2 text-xs tabular-nums text-slate-400" title={new Date(item.checked_at).toLocaleString('ru-RU')}>
                        {new Date(item.checked_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                      </time>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
