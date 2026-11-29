import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { cityLabel } from './hiveCityNames'

type Target = { name: string; host: string; domain?: string }
type Protocol = 'ping' | 'http'
type Location = { country: string; city: string; asn?: number; network?: string }
type Probe = { location?: Location }
type Result = {
  probe: Location
  result: { status: string; statusCode?: number; stats?: { rcv?: number; total?: number; avg?: number } }
}
type CompletedCheck = { city: string; destination: string; protocol: Protocol; results: Result[] }

const api = 'https://api.globalping.io/v1'
const selectClass = 'min-h-10 w-full min-w-0 rounded-md border border-[#30343a] bg-[#171b21] px-2.5 py-2 text-sm text-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400'
const actionClass = 'min-h-10 w-fit rounded-md border border-sky-700 bg-sky-950/60 px-3 py-2 text-sm text-sky-100 hover:bg-sky-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50'

function publicDestination(value?: string): string {
  const name = value?.trim() || ''
  // API ожидает имя или IP сервера без URL и порта.
  return /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(name) ? name : ''
}

async function globalping<T>(path: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(`${api}/${path}`, {
    signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (response.status === 429) throw new Error('Globalping исчерпал лимит проверок. Повторите позже.')
  if (response.status === 400 && body) throw new Error('Globalping не запустил замер. Обновите список доступных городов.')
  if (!response.ok) throw new Error('Globalping временно недоступен.')
  return response.json() as Promise<T>
}

function readResult(result: Result['result'], protocol: Protocol): { text: string; className: string } {
  if (result.status !== 'finished') return { text: 'Нет результата', className: 'text-slate-300' }
  if (protocol === 'http') {
    if (result.statusCode == null) return { text: 'Нет ответа HTTP', className: 'text-rose-300' }
    return { text: `HTTP ${result.statusCode}`, className: result.statusCode === 200 ? 'text-teal-300' : 'text-rose-300' }
  }
  const { rcv, total, avg } = result.stats ?? {}
  if (rcv == null || total == null || total <= 0) return { text: 'Нет результата', className: 'text-slate-300' }
  const latency = avg != null && rcv > 0 ? ` · ${Math.round(avg)} мс` : ''
  return { text: `Ответы ${rcv}/${total}${latency}`, className: rcv === 0 ? 'text-rose-300' : rcv < total ? 'text-amber-300' : 'text-teal-300' }
}

export default function HiveCityCheck({ targets }: { targets: Target[] }) {
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [cities, setCities] = useState<string[] | null>(null)
  const [catalogError, setCatalogError] = useState(false)
  const [city, setCity] = useState('')
  const [host, setHost] = useState('')
  const [protocol, setProtocol] = useState<Protocol>('ping')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [completed, setCompleted] = useState<CompletedCheck | null>(null)
  const active = useRef<AbortController | null>(null)

  const targetOptions = targets.filter(item => publicDestination(item.host))
  const target = targetOptions.find(item => item.host === host) ?? targetOptions[0]
  const hasTargets = targetOptions.length > 0
  const selectedCity = cities?.includes(city) ? city : cities?.[0] ?? ''
  const selectedProtocol = protocol === 'http' && publicDestination(target?.domain) ? 'http' : 'ping'
  const destination = publicDestination(selectedProtocol === 'http' ? target?.domain : target?.host)
  const cheburcheckTarget = publicDestination(target?.domain) || publicDestination(target?.host)
  const clear = () => { setCompleted(null); setError('') }
  const refresh = () => { clear(); setCatalogRevision(revision => revision + 1) }

  useEffect(() => {
    if (!hasTargets) return
    const controller = new AbortController()
    setCatalogError(false)
    setCities(null)
    void globalping<Probe[]>('probes', AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
      .then(probes => {
        if (controller.signal.aborted) return
        const available = new Map<string, string>()
        for (const { location } of probes) {
          const name = location?.city?.trim()
          if (location?.country !== 'RU' || !name) continue
          const label = cityLabel(name)
          if (!available.has(label)) available.set(label, name)
        }
        setCities([...available].sort(([a], [b]) => a.localeCompare(b, 'ru')).map(([, name]) => name))
      })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true) })
    return () => controller.abort()
  }, [catalogRevision, hasTargets])
  useEffect(() => () => active.current?.abort(), [])

  async function check() {
    if (!selectedCity || !destination || active.current) return
    const controller = new AbortController()
    active.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)])
    clear()
    setBusy(true)
    try {
      const started = await globalping<{ id: string }>('measurements', signal, {
        type: selectedProtocol, target: destination, limit: 3,
        locations: [{ country: 'RU', city: selectedCity }],
        measurementOptions: selectedProtocol === 'http'
          ? { protocol: 'HTTPS', request: { method: 'GET', path: '/api/health' } }
          : { protocol: 'ICMP', packets: 3 },
      })
      if (!started.id) throw new Error('Globalping не вернул номер проверки.')
      for (let attempt = 0; attempt < 16; attempt += 1) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 1250))
        const state = await globalping<{ status: string; results: Result[] }>(
          `measurements/${encodeURIComponent(started.id)}`, signal,
        )
        if (state.status !== 'finished') continue
        const matches = state.results.filter(row => row.probe?.country === 'RU'
          && row.probe.city?.trim().toLowerCase() === selectedCity.toLowerCase())
        if (!controller.signal.aborted) {
          setCompleted({ city: selectedCity, destination, protocol: selectedProtocol, results: matches })
        }
        return
      }
      throw new Error('Globalping ещё не вернул результат.')
    } catch (cause) {
      if (!controller.signal.aborted) setError(signal.aborted
        ? 'Истекло время ожидания результата Globalping.'
        : cause instanceof Error && !(cause instanceof TypeError) ? cause.message : 'Не удалось связаться с Globalping.')
    } finally {
      if (active.current === controller) active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (!hasTargets) return <p className="mt-3 text-sm text-slate-300">Нет серверов для проверки.</p>

  return (
    <div className="mt-3 space-y-3">
      <fieldset disabled={busy} className="grid min-w-0 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,12rem)_auto]">
        <label className="grid min-w-0 gap-1 text-xs text-slate-300">Сервер
          <select className={selectClass} value={target?.host ?? ''}
            onChange={event => { setHost(event.target.value); clear() }}>
            {targetOptions.map(value => <option key={value.host} value={value.host}>{value.name}</option>)}
          </select>
        </label>
        {cities && cities.length > 0 && (
          <>
            <label className="grid min-w-0 gap-1 text-xs text-slate-300">Город
              <select aria-label="Город запуска" className={selectClass} value={selectedCity}
                onChange={event => { setCity(event.target.value); clear() }}>
                {cities.map(name => <option key={name} value={name}>{cityLabel(name)}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-xs text-slate-300">Тип проверки
              <select aria-label="Тип ручной проверки" className={selectClass} value={selectedProtocol}
                onChange={event => { setProtocol(event.target.value as Protocol); clear() }}>
                <option value="ping">ICMP ping</option>
                {publicDestination(target?.domain) && <option value="http">HTTPS /api/health</option>}
              </select>
            </label>
            <button className={actionClass} type="button" disabled={!destination}
              onClick={() => void check()}>{busy ? 'Проверяю…' : 'Запустить проверку'}</button>
          </>
        )}
      </fieldset>
      {catalogError ? <p className="text-sm text-slate-300" role="status">Список городов недоступен.</p>
        : cities === null ? <p className="text-sm text-slate-300" role="status">Загрузка городов…</p>
          : cities.length === 0 ? <p className="text-sm text-slate-300" role="status">Сейчас нет доступных российских точек.</p>
            : <p className="text-xs text-slate-300">Города с доступными точками Globalping.</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {(catalogError || cities !== null) && (
          <button type="button" disabled={busy} onClick={refresh}
            className="rounded py-2 text-xs text-slate-300 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50">
            {catalogError ? 'Повторить' : 'Обновить города'}
          </button>
        )}
        {cheburcheckTarget && (
          <a href={`https://cheburcheck.ru/check?target=${encodeURIComponent(cheburcheckTarget)}`}
            target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded py-2 text-xs text-sky-300 hover:text-sky-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
            Проверить в Cheburcheck
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        )}
      </div>
      {error && <p className="text-sm text-amber-300" role="status">{error}</p>}
      {completed && completed.destination === destination && completed.protocol === selectedProtocol && (
        <div className="text-sm text-slate-300" aria-live="polite">
          {completed.results.length ? (
            <>
              <p className="font-medium text-slate-200">{cityLabel(completed.city)}</p>
              <ul className="divide-y divide-[#2c323a]">
                {completed.results.map(({ probe, result }, index) => {
                  const outcome = readResult(result, completed.protocol)
                  return (
                    <li key={index} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2 [overflow-wrap:anywhere]">
                      <span>{probe.network || cityLabel(probe.city)}{probe.asn != null && ` · AS${probe.asn}`}</span>
                      <span className={outcome.className}>{outcome.text}</span>
                    </li>
                  )
                })}
              </ul>
            </>
          ) : `Нет результата из города ${cityLabel(completed.city)}.`}
        </div>
      )}
    </div>
  )
}
