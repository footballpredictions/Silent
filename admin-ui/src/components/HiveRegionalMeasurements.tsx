import { useEffect, useMemo, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import mapData from '../assets/ruRegionalMap.json'
import { EXTERNAL_MISSING_LABELS, isControlChannel, isIncompleteMeasurement, type VantageNode } from './hiveAvailabilityMeasurements'
import HiveCityCheck, { useGlobalpingCities } from './HiveCityCheck'

type Target = {
  name: string
  host: string
  ru?: Record<string, { nodes?: VantageNode[] }>
}

type Measurement = { target: string; targetName: string; channel: string; node: VantageNode }
type City = { id: string; name: string; location?: [number, number]; measurements: Measurement[]; total: number; failed: number; providerCity?: string }
type MapView = keyof typeof mapData.maps
type Tone = 'success' | 'partial' | 'failed' | 'unknown'

const aliases: Record<string, number> = mapData.aliases
const cities = mapData.cities as [string, number, number][]
const plural = new Intl.PluralRules('ru')
const size = { width: 1000, height: 500 }
const toneClasses: Record<Tone, string> = {
  success: 'bg-teal-300',
  partial: 'bg-amber-300',
  failed: 'bg-rose-400',
  unknown: 'bg-slate-400',
}
const legend: [Tone, string][] = [
  ['success', 'Успешно'],
  ['partial', 'Часть с ошибкой'],
  ['failed', 'Все с ошибкой'],
  ['unknown', 'Нет результата'],
]
const controlClass = 'min-w-0 rounded-md border border-[#30343a] bg-[#171b21] px-2.5 py-2 text-sm text-[#e2e8f0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400'
const measurementLabels: Record<string, string> = {
  pending: 'Ожидание результата',
  probe_error: 'Сбой измерителя',
  not_accepted: 'Точка не назначена',
  timeout: 'Таймаут',
  refused: 'Соединение отклонено',
  reset: 'Сброс соединения',
  dns: 'Ошибка DNS',
  http: 'Ошибка HTTP',
  tls: 'Ошибка TLS',
  unreachable: 'Цель недоступна',
}

function cityKey(name: string) {
  return name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function cityIndex(name: string): number | undefined {
  const key = cityKey(name)
  return Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : undefined
}

function cityLabel(name: string) {
  const index = cityIndex(name)
  return index === undefined ? name : cities[index][0]
}

function groupCities(measurements: Measurement[]): City[] {
  const grouped = new Map<string, City>()
  for (const row of measurements) {
    const name = row.node.city?.trim() || ''
    const key = cityKey(name)
    const index = cityIndex(name)
    const place = index === undefined ? undefined : cities[index]
    const id = place ? String(index) : `city:${key}`
    let city = grouped.get(id)
    if (!city) {
      city = {
        id, name: place?.[0] ?? (name || 'Город не указан'),
        location: place ? [place[1], place[2]] : undefined,
        measurements: [], total: 0, failed: 0,
      }
      grouped.set(id, city)
    }
    city.measurements.push(row)
    if (row.node.ok || !isIncompleteMeasurement(row.node.error_kind)) {
      city.total += 1
      if (!row.node.ok) city.failed += 1
    }
  }
  return [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
}

function project([lon, lat]: [number, number], bounds: number[]): [number, number] {
  const [west, east, south, north] = bounds
  return [(lon - west) / (east - west) * 100, (north - lat) / (north - south) * 100]
}

function canPlace(location: City['location'], view: MapView): location is [number, number] {
  if (!location) return false
  const [x, y] = project(location, mapData.maps[view].bounds)
  return x > 2 && x < 98 && y > 4 && y < 96
}

function Basemap({ view }: { view: MapView }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const { bounds, land, borders } = mapData.maps[view]
    context.fillStyle = '#101820'
    context.fillRect(0, 0, size.width, size.height)
    const coast = new Path2D()
    for (const ring of land) {
      const [[x, y], ...rest] = ring
      coast.moveTo(x, y)
      for (const [px, py] of rest) coast.lineTo(px, py)
      coast.closePath()
    }
    context.fillStyle = '#263641'
    context.fill(coast, 'evenodd')
    context.strokeStyle = '#405665'
    context.lineWidth = 1.25
    context.stroke(coast)
    const boundaries = new Path2D()
    for (const line of borders) {
      const [[x, y], ...rest] = line
      boundaries.moveTo(x, y)
      for (const [px, py] of rest) boundaries.lineTo(px, py)
    }
    context.strokeStyle = '#607486'
    context.lineWidth = 1.2
    context.stroke(boundaries)
    const [west, east, south, north] = bounds
    const degrees = view === 'west' ? 5 : 10
    context.beginPath()
    for (let lon = Math.ceil(west / degrees) * degrees; lon < east; lon += degrees) {
      const [x] = project([lon, north], bounds)
      context.moveTo(x * 10, 0)
      context.lineTo(x * 10, size.height)
    }
    for (let lat = Math.ceil(south / degrees) * degrees; lat < north; lat += degrees) {
      const [, y] = project([west, lat], bounds)
      context.moveTo(0, y * 5)
      context.lineTo(size.width, y * 5)
    }
    context.strokeStyle = '#66829630'
    context.lineWidth = 1
    context.stroke()
  }, [view])
  return <canvas ref={canvas} width={size.width} height={size.height} className="absolute inset-0 h-full w-full" aria-hidden="true" />
}

function statusTone(city: City): Tone {
  if (!city.total) return 'unknown'
  if (city.failed === 0) return 'success'
  return city.failed === city.total ? 'failed' : 'partial'
}

function cityResult(city: City): string {
  if (!city.total) return 'Замеры не завершены'
  const errorForms = { one: 'ошибка', few: 'ошибки', other: 'ошибок', many: 'ошибок' }
  const errors = errorForms[plural.select(city.failed) as keyof typeof errorForms]
  return `${city.failed} ${errors} из ${city.total} ${city.total === 1 ? 'замера' : 'замеров'}`
}

export default function HiveRegionalMeasurements({ targets, channelLabel }: {
  targets: Target[]
  channelLabel: (channel: string) => string
}) {
  const [target, setTarget] = useState('')
  const [channel, setChannel] = useState('')
  const [activeCity, setActiveCity] = useState('')
  const [overview, setOverview] = useState(false)
  const [showCoverage, setShowCoverage] = useState(false)
  const [requestedCity, setRequestedCity] = useState<{ name: string } | null>(null)
  const catalog = useGlobalpingCities(cityLabel)
  const all = useMemo(() => targets.flatMap(item => Object.entries(item.ru ?? {}).flatMap(([key, probe]) =>
    isControlChannel(key) ? [] : (probe.nodes ?? []).filter(node => node.node).map(node => ({
      target: item.host, targetName: item.name, channel: key, node,
    })),
  )), [targets])
  const targetChoices = new Map(all.map(row => [row.target, row.targetName]))
  const activeTarget = targetChoices.has(target) ? target : ''
  const byTarget = all.filter(row => !activeTarget || row.target === activeTarget)
  const channels = new Set(byTarget.map(row => row.channel))
  const activeChannel = channels.has(channel) ? channel : ''
  const groups = showCoverage ? (catalog.cities ?? []).map(({ name: providerCity, position }): City => {
    const index = cityIndex(providerCity)
    const place = index === undefined ? undefined : cities[index]
    return {
      id: `globalping:${providerCity}`, name: place?.[0] ?? providerCity, providerCity,
      location: place ? [place[1], place[2]] : position, measurements: [], total: 0, failed: 0,
    }
  }) : groupCities(byTarget.filter(row => !activeChannel || row.channel === activeChannel))
  const selected = groups.find(city => city.id === activeCity) ?? groups.find(city => city.total) ?? groups[0]
  const western = !showCoverage && groups.some(city => canPlace(city.location, 'west'))
    && groups.every(city => !city.location || canPlace(city.location, 'west'))
  const view: MapView = western && !overview ? 'west' : 'all'
  const selectCity = (city: City) => {
    setActiveCity(city.id)
    if (city.providerCity) setRequestedCity({ name: city.providerCity })
  }

  const manual = <HiveCityCheck targets={targets} cityLabel={cityLabel} catalog={catalog} requestedCity={requestedCity} />
  const viewControl = `${controlClass} aria-pressed:border-sky-600 aria-pressed:bg-sky-950/60`
  const views = (
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className={viewControl} aria-pressed={!showCoverage} onClick={() => setShowCoverage(false)}>Замеры отчёта</button>
      <button type="button" className={viewControl} aria-pressed={showCoverage} onClick={() => setShowCoverage(true)}>
        Доступные города{catalog.cities && ` · ${catalog.cities.length}`}
      </button>
    </div>
  )
  if (!selected) return (
    <>
      {views}
      <p className="mt-3 text-sm text-[#aaa]">{showCoverage
        ? catalog.catalogError ? 'Каталог Globalping недоступен.' : catalog.cities ? 'Сейчас нет доступных городов.' : 'Загрузка каталога…'
        : 'В этом отчёте нет данных по российским точкам замера.'}</p>
      {manual}
    </>
  )

  return (
    <>
      {views}
      {!showCoverage && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2">
        <label className="grid min-w-0 gap-1 text-xs text-[#a8b4c0]">
          Цель
          <select aria-label="Цель на карте" className={controlClass} value={activeTarget}
            onChange={event => { setTarget(event.target.value); setChannel('') }}>
            <option value="">Все узлы</option>
            {[...targetChoices].map(([host, name]) => <option key={host} value={host}>{name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-xs text-[#a8b4c0]">
          Канал
          <select aria-label="Канал на карте" className={controlClass} value={activeChannel}
            onChange={event => setChannel(event.target.value)}>
            <option value="">Все каналы</option>
            {[...channels].map(key => <option key={key} value={key}>{channelLabel(key)}</option>)}
          </select>
        </label>
      </div>}
      <div className="mt-3 grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(230px,1fr)]">
        <div className="min-w-0">
          <div className="relative min-h-44 overflow-hidden rounded-lg border border-[#30404c] bg-[#101820]"
            style={{ aspectRatio: view === 'west' ? '1.55' : '2' }}>
            <Basemap view={view} />
            {groups.map(city => {
              if (!canPlace(city.location, view)) return null
              const [left, top] = project(city.location, mapData.maps[view].bounds)
              const current = city.id === selected.id
              return (
                <button key={city.id} type="button" aria-label={`${city.name} на карте`} aria-pressed={current}
                  onClick={() => selectCity(city)}
                  className={`absolute grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300 ${showCoverage ? 'h-6 w-6' : 'h-11 w-11'} ${current ? 'z-10' : ''}`}
                  style={{ left: `${left}%`, top: `${top}%` }}>
                  <span className={`h-3.5 w-3.5 rounded-full border-2 border-[#101820] ${showCoverage ? 'bg-sky-300' : toneClasses[statusTone(city)]} ${current ? 'ring-2 ring-white' : ''}`} />
                  {(current || (view === 'west' && groups.length <= 3)) && (
                    <span aria-hidden="true"
                      className={`pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-[#101820] px-1.5 py-0.5 text-xs text-slate-100 ${left > 64 ? 'right-8' : 'left-8'}`}>
                      {city.name}
                    </span>
                  )}
                </button>
              )
            })}
            {western && (
              <button type="button" onClick={() => setOverview(!overview)}
                className="absolute bottom-2 right-2 z-20 rounded-md border border-[#405665] bg-[#16232d] px-2.5 py-1.5 text-xs text-slate-200 hover:bg-[#253846] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300">
                {overview ? 'Приблизить точки' : 'Вся Россия'}
              </button>
            )}
            <span className="pointer-events-none absolute bottom-2 left-2 bg-[#101820] px-1 text-[10px] text-slate-300">Natural Earth</span>
          </div>
          {!showCoverage && <ul aria-label="Легенда карты" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[#b6c1cc]">
            {legend.map(([tone, label]) => (
              <li key={tone} className="inline-flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${toneClasses[tone]}`} aria-hidden="true" />
                {label}
              </li>
            ))}
          </ul>}
          <p className="mt-2 text-xs leading-relaxed text-[#a8b4c0]">{showCoverage
            ? 'Города с доступными точками Globalping. Нажмите город для запуска проверки.'
            : 'Данные Check-Host по сетям, указанным для каждой точки.'}</p>
        </div>
        <div className="min-w-0">
          <ul className="flex max-h-32 flex-col gap-1 overflow-y-auto border-b border-[#2c323a] pb-2">
            {groups.map(city => (
              <li key={city.id}>
                <button type="button" aria-pressed={city.id === selected.id} onClick={() => selectCity(city)}
                  className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-[#e2e8f0] hover:bg-[#1c242c] aria-pressed:bg-[#1c242c] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-300">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${showCoverage ? 'bg-sky-300' : toneClasses[statusTone(city)]}`} />
                  <span className="min-w-0 flex-1 break-words">{city.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-[#b6c1cc]">
                    {showCoverage ? 'Можно проверить' : city.total ? `Ошибки ${city.failed}/${city.total}` : 'Без замера'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {!showCoverage && <div aria-live="polite" className="mt-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <MapPin className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
              <h4 className="font-medium text-white">{selected.name}</h4>
              <span className="text-xs text-[#b6c1cc]">{cityResult(selected)}</span>
            </div>
            <p className="mt-1 text-xs text-[#a8b4c0]">
              Точек: {new Set(selected.measurements.map(row => row.node.node)).size}
              {' · '}Без результата: {selected.measurements.length - selected.total}
            </p>
            <ul className="mt-2 max-h-44 divide-y divide-[#2c323a] overflow-y-auto">
              {selected.measurements.map(({ target, targetName, channel, node }) => {
                const incomplete = !node.ok && isIncompleteMeasurement(node.error_kind)
                const result = node.ok ? 'Успешно' : measurementLabels[node.error_kind] ?? (EXTERNAL_MISSING_LABELS[node.error_kind] || 'Ошибка')
                return (
                  <li key={`${target}:${channel}:${node.node}`} className="py-2 text-xs">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="text-[#e2e8f0]">{targetName} · {channelLabel(channel)}</span>
                      <span title={node.detail} className={node.ok ? 'text-teal-300' : incomplete ? 'text-[#b6c1cc]' : 'text-rose-300'}>{result}</span>
                    </div>
                    <p className="mt-1 break-words text-[#a8b4c0]" title={node.node}>
                      {node.node.replace(/\.node\.check-host\.net$/, '')}
                      {node.asn && ` · ${node.asn}`}
                      {node.carrier && ` · ${node.carrier}`}
                      {node.ok && node.latency_ms != null && ` · ${Math.round(node.latency_ms)} мс`}
                    </p>
                  </li>
                )
              })}
            </ul>
          </div>}
        </div>
      </div>
      {manual}
    </>
  )
}
