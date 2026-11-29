import { useEffect, useState } from 'react'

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

const api = '/api/admin/hive/vpn-availability'
const statuses = {
  available: { label: 'Отвечает из РФ', tone: 'text-emerald-300' },
  failed: { label: 'Проверка из РФ не прошла', tone: 'text-rose-300' },
  unchecked: { label: 'Нет свежей проверки из РФ', tone: 'text-slate-400' },
}

export default function HiveAvailabilityPanel({ token }: { token: string }) {
  const [servers, setServers] = useState<Server[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const response = await fetch(api, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Failed to read server availability')
        const data = await response.json()
        if (!Array.isArray(data.servers)) throw new Error('Missing server availability')
        if (controller.signal.aborted) return
        setServers(data.servers)
        setLoadError(false)
      } catch {
        if (!controller.signal.aborted) setLoadError(true)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 20_000)
      }
    }
    void load()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [token, refresh])

  return (
    <div className="px-4 pb-4 md:px-5 md:pb-5">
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
