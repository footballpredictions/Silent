import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'

type Target = { name: string; host: string; domain?: string }
type Protocol = 'ping' | 'http'
type Location = { country: string; city: string; asn?: number; network?: string; latitude?: number; longitude?: number }
type Probe = { location?: Location }
type CatalogCity = { name: string; position?: [number, number] }
type Result = {
  probe: Location
  result: { status: string; statusCode?: number; stats?: { rcv?: number; total?: number; avg?: number } }
}
type CompletedCheck = { city: string; protocol: Protocol; results: Result[] }

const api = 'https://api.globalping.io/v1'
const selectClass = 'min-w-0 rounded-md border border-[#30343a] bg-[#171b21] px-2.5 py-2 text-sm text-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400'
const actionClass = 'rounded-md border border-sky-700 bg-sky-950/60 px-3 py-2 text-sm text-sky-100 hover:bg-sky-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-50'

function publicDestination(value?: string): string {
  const name = value?.trim() || ''
  // Адреса берём только из серверов отчёта. API ожидает имя или IP без URL и порта.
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

export function useGlobalpingCities(cityLabel: (city: string) => string) {
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [cities, setCities] = useState<CatalogCity[] | null>(null)
  const [catalogError, setCatalogError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setCatalogError(false)
    setCities(null)
    void globalping<Probe[]>('probes', AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
      .then(probes => {
        if (controller.signal.aborted) return
        const available = new Map<string, CatalogCity>()
        for (const { location } of probes) {
          if (location?.country !== 'RU' || !location.city) continue
          const { city, longitude, latitude } = location
          const place = available.get(city) ?? { name: city }
          if (!place.position && longitude != null && latitude != null
              && Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90) {
            place.position = [longitude < -150 ? longitude + 360 : longitude, latitude]
          }
          available.set(city, place)
        }
        setCities([...available.values()].sort((a, b) => cityLabel(a.name).localeCompare(cityLabel(b.name), 'ru')))
      })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true) })
    return () => controller.abort()
  }, [catalogRevision, cityLabel])
  return { cities, catalogError, refresh: () => setCatalogRevision(revision => revision + 1) }
}

export default function HiveCityCheck({ targets, cityLabel, catalog, requestedCity }: {
  targets: Target[]
  cityLabel: (city: string) => string
  catalog: ReturnType<typeof useGlobalpingCities>
  requestedCity: { name: string } | null
}) {
  const [opened, setOpened] = useState(false)
  const [city, setCity] = useState('')
  const [host, setHost] = useState('')
  const [protocol, setProtocol] = useState<Protocol>('ping')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [completed, setCompleted] = useState<CompletedCheck | null>(null)
  const active = useRef<AbortController | null>(null)
  const details = useRef<HTMLDetailsElement>(null)
  const { cities, catalogError, refresh } = catalog

  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (!requestedCity) return
    setCity(requestedCity.name)
    setCompleted(null)
    setError('')
    if (details.current) details.current.open = true
    setOpened(true)
  }, [requestedCity])

  const targetOptions = targets.filter(item => publicDestination(item.host))
  const target = targetOptions.find(item => item.host === host) ?? targetOptions[0]
  const selectedCity = cities?.some(item => item.name === city) ? city : cities?.[0]?.name ?? ''
  const selectedProtocol = protocol === 'http' && publicDestination(target?.domain) ? 'http' : 'ping'
  const destination = publicDestination(selectedProtocol === 'http' ? target?.domain : target?.host)
  const cheburcheckTarget = publicDestination(target?.domain) || publicDestination(target?.host)
  const clear = () => { setCompleted(null); setError('') }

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
        const matches = state.results.filter(row => row.probe.country === 'RU'
          && row.probe.city.toLowerCase() === selectedCity.toLowerCase())
        if (!controller.signal.aborted) setCompleted({ city: selectedCity, protocol: selectedProtocol, results: matches })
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

  return (
    <details className="mt-3 border-t border-[#2c323a] pt-3" ref={details}
      onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
      <summary className="cursor-pointer text-sm font-medium text-slate-200">Проверить из города</summary>
      {opened && (
        <div className="mt-3">
          <p className="text-xs text-slate-300">Globalping запускает замер на доступных точках выбранного города.</p>
          <fieldset disabled={busy} className="mt-2 flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 gap-1 text-xs text-slate-300">Сервер
              <select className={selectClass} value={target?.host ?? ''}
                onChange={event => { setHost(event.target.value); clear() }}>
                {targetOptions.map(value => <option key={value.host} value={value.host}>{value.name}</option>)}
              </select>
            </label>
            {catalogError ? (
              <p className="py-2 text-xs text-slate-300">
                Список городов недоступен. <button className="text-sky-300 underline" type="button"
                  onClick={refresh}>Повторить</button>
              </p>
            ) : cities === null ? <p className="py-2 text-xs text-slate-300" role="status">Загрузка городов…</p>
              : cities.length === 0 ? <p className="py-2 text-xs text-slate-300">Сейчас нет доступных российских точек.</p>
                : (
                  <>
                    <label className="grid min-w-0 gap-1 text-xs text-slate-300">Город
                      <select aria-label="Город запуска" className={selectClass} value={selectedCity}
                        onChange={event => { setCity(event.target.value); clear() }}>
                        {cities.map(({ name }) => <option key={name} value={name}>{cityLabel(name)}</option>)}
                      </select>
                    </label>
                    <label className="grid min-w-0 gap-1 text-xs text-slate-300">Тип проверки
                      <select aria-label="Тип ручной проверки" className={selectClass} value={selectedProtocol}
                        onChange={event => { setProtocol(event.target.value as Protocol); clear() }}>
                        <option value="ping">ICMP ping</option>
                        {publicDestination(target?.domain) && <option value="http">HTTPS health</option>}
                      </select>
                    </label>
                    <button className={actionClass} type="button" disabled={!destination}
                      onClick={() => void check()}>{busy ? 'Проверяю…' : 'Запустить проверку'}</button>
                    <button className="px-2 py-2 text-xs text-sky-300 underline" type="button"
                      onClick={() => { clear(); refresh() }}>Обновить города</button>
                  </>
                )}
          </fieldset>
          {cheburcheckTarget && (
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <a href={`https://cheburcheck.ru/check?target=${encodeURIComponent(cheburcheckTarget)}`}
                target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md py-1 text-xs font-medium text-sky-300 hover:text-sky-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
                Проверить в Cheburcheck
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
              <span className="text-xs text-slate-400">Сканеры запускаются на сайте Cheburcheck.</span>
            </div>
          )}
          {error && <p className="mt-2 text-xs text-amber-300" role="status">{error}</p>}
          {completed && (
            <div className="mt-3 text-xs text-slate-300" aria-live="polite">
              {completed.results.length ? (
                <>
                  <p className="font-medium text-slate-200">{cityLabel(completed.city)}</p>
                  <ul className="divide-y divide-[#2c323a]">
                  {completed.results.map(({ probe, result }, index) => {
                    const outcome = readResult(result, completed.protocol)
                    return (
                      <li key={index} className="flex flex-wrap justify-between gap-x-3 py-2">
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
      )}
    </details>
  )
}
