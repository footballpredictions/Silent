import { useEffect, useState, type FormEvent } from 'react'

type Result = 'available' | 'failed'
type Server = {
  id: string
  name: string
  slot_label?: string | null
  endpoint: string
  status: Result | 'unchecked'
  checked_at: string | null
}

const api = '/api/admin/hive/vpn-availability'
const statuses = {
  available: { label: 'Доступен из РФ', tone: 'text-emerald-300' },
  failed: { label: 'Проверка из РФ не прошла', tone: 'text-rose-300' },
  unchecked: { label: 'Нет свежей проверки из РФ', tone: 'text-slate-400' },
}
const selectClass = 'min-h-10 w-full rounded-md border border-[#343434] bg-[#181818] px-2.5 text-sm text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400'

export default function HiveAvailabilityPanel({ token }: { token: string }) {
  const [servers, setServers] = useState<Server[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [target, setTarget] = useState<{ id: string; endpoint: string } | null>(null)
  const [result, setResult] = useState<Result | ''>('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (saving) return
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
  }, [token, refresh, saving])

  const server = servers?.find(item => item.id === target?.id && item.endpoint === target.endpoint)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || loadError || !server || !result) return
    setSaving(true)
    setSaveError('')
    setSaved(false)
    try {
      const response = await fetch(api, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ server_id: server.id, endpoint: server.endpoint, result }),
        signal: AbortSignal.timeout(8000),
      })
      if (response.status === 409 || response.status === 404) {
        setResult('')
        setSaveError('Сервер изменился. Повторите проверку на устройстве.')
        return
      }
      if (!response.ok) throw new Error('Failed to save server availability')
      const { server: updated } = await response.json() as { server: Server }
      setServers(items => items?.map(item => item.id === updated.id ? updated : item) ?? null)
      setResult('')
      setSaved(true)
    } catch {
      setSaveError('Не удалось сохранить результат. Попробуйте ещё раз.')
    } finally {
      setSaving(false)
    }
  }

  const clearNotice = () => { setSaved(false); setSaveError('') }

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
          <p className="mb-2 text-xs text-slate-400">Результаты ручных проверок за последние 30 минут.</p>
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

          <details className="mt-2">
            <summary className="cursor-pointer rounded py-2 text-sm text-slate-300 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
              Записать результат проверки
            </summary>
            <p className="mt-1 max-w-prose text-sm text-slate-400">Подключитесь к выбранному серверу из сети РФ и откройте сайт, трафик которого идёт через VPN. Запишите результат сразу после проверки.</p>
            <form onSubmit={save} className="mt-3">
              <fieldset disabled={saving} className="grid min-w-0 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                <label className="grid min-w-0 gap-1 text-xs text-slate-300">Сервер
                  <select className={selectClass} value={server?.id ?? ''} onChange={event => {
                    setTarget(servers.find(item => item.id === event.target.value) ?? null)
                    setResult('')
                    clearNotice()
                  }} required>
                    <option value="" disabled>Выберите сервер</option>
                    {servers.map(item => <option key={item.id} value={item.id}>{item.slot_label || item.name}</option>)}
                  </select>
                </label>
                <label className="grid min-w-0 gap-1 text-xs text-slate-300">Результат
                  <select className={selectClass} value={result} onChange={event => {
                    setResult(event.target.value as Result | '')
                    clearNotice()
                  }} required>
                    <option value="" disabled>Выберите результат</option>
                    <option value="available">VPN подключился, сайт открылся</option>
                    <option value="failed">Подключение или загрузка не прошли</option>
                  </select>
                </label>
                <button type="submit" disabled={!server || !result}
                  className="min-h-10 w-fit rounded-md border border-sky-800 bg-sky-950/60 px-3 text-sm text-sky-100 hover:bg-sky-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50">
                  {saving ? 'Сохраняю…' : 'Сохранить результат'}
                </button>
              </fieldset>
              {saveError && <p role="status" className="mt-2 text-sm text-amber-300">{saveError}</p>}
              {saved && <p role="status" className="mt-2 text-sm text-emerald-300">Результат сохранён.</p>}
            </form>
          </details>
        </>
      )}
    </div>
  )
}
