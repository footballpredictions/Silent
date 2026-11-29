import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import {
  ShieldAlert, ShieldCheck, Play, Loader2, ChevronDown, ChevronRight,
  Copy, Check, Activity,
} from 'lucide-react'
import { EXTERNAL_MISSING_LABELS, isControlChannel, isIncompleteMeasurement, type VantageNode } from './hiveAvailabilityMeasurements'
import { cityLabel } from './hiveCityNames'

const CityCheck = lazy(() => import('./HiveCityCheck'))

type Probe = {
  channel: string
  ok: boolean
  latency_ms: number | null
  error_kind: string
  detail: string
  inconclusive: boolean
}

type Vantage = {
  channel: string
  source: string
  total: number
  ok: number
  failed: number
  ok_ratio: number
  median_latency_ms: number | null
  error_kinds: Record<string, number>
  nodes: VantageNode[]
}

type ClientAgg = {
  window_minutes: number
  reports: number
  failures: number
  by_stage: Record<string, number>
  by_network: Record<string, number>
  by_carrier: Record<string, number>
  by_transport: Record<string, number>
  short_lived_tunnels: number
}

type Target = {
  name: string
  host: string
  role: string
  api_port: number
  wdtt_port: number
  wg_port: number
  domain: string
  ai_exit?: boolean
  status: string
  online_count: number
  note?: string
  local: Record<string, Probe>
  ru: Record<string, Vantage>
  world: Record<string, Vantage>
  peer: Record<string, Probe>
  clients: ClientAgg | null
}

type Verdict = {
  target: string
  host: string
  kind: string
  title: string
  severity: string
  confidence: number
  summary: string
  evidence: string[]
  fixes: string[]
  commands: string[]
  channel: string
}

type PortPlan = {
  action: string
  title: string
  port: number | null
  suggested_port: number | null
  close_port: number | null
  keep_open: number[]
  reason: string
  explain: string
  dead_windows: number
  autoswitch: boolean
  executed: boolean
  candidates: { port: number; ru: string }[]
}

type RelayHop = {
  name: string
  host: string
  ai_exit: boolean
  action: string
  entry: string | null
  exit: string
  reason: string
  explain: string
  ru_udp_status?: 'reachable' | 'unreachable' | 'unverified'
}

type RelayPlan = {
  action: string
  title: string
  explain: string
  executed: boolean
  hops: RelayHop[]
  ru_udp_status?: 'reachable' | 'unreachable' | 'unverified'
}

type Report = {
  ts: string
  status: string
  summary: string
  duration_sec: number
  worst_severity: string
  warnings: string[]
  vantage: { ru_nodes?: string[]; world_nodes?: string[]; requested_ru_nodes?: number; checks?: number }
  verdicts: Verdict[]
  targets: Target[]
  port_plan?: PortPlan | null
  relay_plan?: RelayPlan | null
}

type AgentSettings = {
  enabled: boolean
  external_enabled: boolean
  interval_sec: number
  ru_nodes: number
  world_nodes: number
  last_run: string | null
  last_status: string | null
}

type AvailabilityRun = {
  id: string
  state: 'running' | 'completed' | 'failed' | 'interrupted'
  source: 'manual' | 'scheduled' | 'provision'
  started_at?: string
  report_ts?: string
}

type AvailabilitySnapshot = {
  run?: AvailabilityRun
  last_manual_run?: AvailabilityRun
  queued_request_id?: string
  running?: boolean
  report?: Report
  settings?: AgentSettings
}

const STATUS_META: Record<string, { label: string; cls: string }> = {
  ok: { label: 'Есть успешные замеры из РФ', cls: 'text-emerald-400 border-emerald-800 bg-emerald-950/40' },
  degraded: { label: 'Деградация', cls: 'text-amber-300 border-amber-800 bg-amber-950/40' },
  blocked: { label: 'Есть блокировка', cls: 'text-red-400 border-red-800 bg-red-950/40' },
  down: { label: 'Сервис не отвечает', cls: 'text-red-400 border-red-800 bg-red-950/40' },
  unknown: { label: 'Данных мало', cls: 'text-[#aaa] border-[#333] bg-[#151515]' },
}

const SLOW_CHECK_MS = 240_000

const SEVERITY_CLS: Record<string, string> = {
  critical: 'text-red-400',
  error: 'text-red-300',
  warning: 'text-amber-300',
  info: 'text-[#aaa]',
}

const CHANNEL_LABEL: Record<string, string> = {
  api_tcp: 'API TCP',
  api_tls: 'HTTPS с доменом',
  api_http: 'HTTP-ответ',
  tls_no_sni: 'HTTPS по IP (контроль)',
  wdtt_udp: 'wdtt UDP',
  wg_udp: 'WireGuard UDP',
  agent_tcp: 'cell-agent TCP',
  socks_tcp: 'SOCKS TCP',
  ping: 'ICMP ping',
  dns: 'DNS',
  queen_api: 'API Улья (TCP)',
  queen_wdtt: 'wdtt Улья (UDP)',
}

function channelLabel(c: string): string {
  return CHANNEL_LABEL[c] || c
}

function fmtInterval(sec: number): string {
  if (sec % 3600 === 0) return `${sec / 3600} ч`
  if (sec % 60 === 0) return `${sec / 60} мин`
  return `${sec} с`
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
      title="Скопировать"
      className="shrink-0 text-[#888] hover:text-white transition"
    >
      {done ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  )
}

function VerdictCard({ verdict }: { verdict: Verdict }) {
  const servicePortOnly = verdict.kind === 'port_block' && verdict.channel === 'agent_tcp'
  const [open, setOpen] = useState(verdict.severity === 'critical' || verdict.severity === 'error')
  return (
    <div className="bg-[#0a0a0a] border border-[#242424] rounded-lg px-3 py-2.5">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-start gap-2 text-left"
      >
        {open ? (
          <ChevronDown className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        ) : (
          <ChevronRight className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`uppercase ${SEVERITY_CLS[verdict.severity] || 'text-[#aaa]'}`}>
              {verdict.severity}
            </span>
            <span className="text-[#ddd] font-medium">{verdict.target}</span>
            <span className="text-[#888] font-mono">{verdict.host}</span>
            {verdict.channel && (
              <span className="text-violet-300">{channelLabel(verdict.channel)}</span>
            )}
            <span className="text-[#888]">оценка доказательств {verdict.confidence.toFixed(2)}</span>
          </div>
          <p className="text-sm text-[#eee] mt-1">{servicePortOnly ? 'Недоступность служебного порта' : verdict.title}</p>
          <p className="text-xs text-[#999] mt-0.5">{servicePortOnly ? 'Внешние проверяющие ноды не подключились к служебному API. Причина таймаутов не установлена.' : verdict.summary}</p>
        </div>
      </button>

      {open && (
        <div className="mt-3 pl-6 space-y-3">
          {verdict.evidence.length > 0 && (
            <div>
              <p className="text-[10px] uppercase text-[#888] mb-1">Почему так решили</p>
              <ul className="space-y-0.5">
                {verdict.evidence.map((e, i) => (
                  <li key={i} className="text-xs text-[#aaa]">· {e}</li>
                ))}
              </ul>
            </div>
          )}
          {verdict.fixes.length > 0 && (
            <div>
              <p className="text-[10px] uppercase text-emerald-500/80 mb-1">Решение</p>
              <ol className="space-y-1">
                {verdict.fixes.map((f, i) => (
                  <li key={i} className="text-xs text-[#ddd] flex gap-2">
                    <span className="text-[#888] shrink-0">{i + 1}.</span>
                    <span>{f}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {verdict.commands.length > 0 && (
            <div>
              <p className="text-[10px] uppercase text-[#888] mb-1">Команды</p>
              <div className="space-y-1">
                {verdict.commands.map((c, i) => (
                  <div
                    key={i}
                    className="flex items-start gap-2 bg-[#050505] border border-[#1e1e1e] rounded px-2 py-1"
                  >
                    <code className="text-[11px] text-[#9ecbff] font-mono break-all flex-1">{c}</code>
                    <CopyButton text={c} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const CANDIDATE_RU_LABEL: Record<string, string> = {
  open: 'отвечает',
  refused: 'пакеты доходят',
  timeout: 'режется',
}

function PortPlanCard({ plan }: { plan: PortPlan }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-3 bg-[#0a0a0a] border border-[#242424] rounded-lg px-3 py-2.5">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex items-start gap-2 text-left">
        {open ? (
          <ChevronDown className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        ) : (
          <ChevronRight className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        )}
        <span className="flex-1">
          <span className="text-sm text-[#ddd]">Запасной порт API: {plan.title}</span>
          <span className="block text-[11px] text-[#888] mt-0.5">
            {plan.autoswitch ? 'автосмена включена' : 'автосмена выключена'} ·{' '}
            {plan.executed
              ? plan.port
                ? `опубликован :${plan.port}`
                : plan.suggested_port
                  ? `в теме :${plan.suggested_port}`
                  : 'порт опубликован'
              : 'порт не менялся'}{' '}
            · мёртвых окон подряд: {plan.dead_windows}
          </span>
        </span>
      </button>
      {open && (
        <div className="mt-2 pl-6 space-y-1.5">
          <p className="text-xs text-[#aaa]">{plan.explain}</p>
          <p className="text-[11px] text-[#888]">
            Никогда не закрываем: {plan.keep_open.join(', ')}
          </p>
          {plan.candidates.length > 0 && (
            <div className="text-[11px] text-[#888]">
              Кандидаты с российских нод:{' '}
              {plan.candidates
                .map(c => `${c.port} — ${CANDIDATE_RU_LABEL[c.ru] || c.ru}`)
                .join(' · ')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const RELAY_ACTION_RU: Record<string, string> = {
  direct: 'прямой маршрут',
  relay: 'вход через другую соту',
  hold: 'нет живого входа',
}

function RelayPlanCard({ plan }: { plan: RelayPlan }) {
  const [open, setOpen] = useState(false)
  const unverifiedDirect = plan.action === 'direct' && plan.ru_udp_status !== 'reachable'
  const title = unverifiedDirect ? 'Прямой маршрут по умолчанию: UDP из РФ не подтверждён' : plan.title
  const explain = unverifiedDirect
    ? 'Прямой маршрут оставлен без изменения. Отсутствие UDP-проб не подтверждает ни доступность VPN, ни блокировку.'
    : plan.explain
  return (
    <div className="mt-3 bg-[#0a0a0a] border border-[#242424] rounded-lg px-3 py-2.5">
      <button type="button" onClick={() => setOpen(o => !o)} className="w-full flex items-start gap-2 text-left">
        {open ? (
          <ChevronDown className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        ) : (
          <ChevronRight className="w-4 h-4 mt-0.5 text-[#888] shrink-0" />
        )}
        <span className="flex-1">
          <span className="text-sm text-[#ddd]">План маршрута: {title}</span>
          <span className="block text-[11px] text-[#888] mt-0.5">
            туннеля между сотами нет · маршрут не применялся
          </span>
        </span>
      </button>
      {open && (
        <div className="mt-2 pl-6 space-y-1.5">
          <p className="text-xs text-[#aaa]">{explain}</p>
          {plan.hops.map(h => (
            <p key={`${h.name}-${h.action}`} className="text-[11px] text-[#888]">
              {h.ai_exit ? 'Сервер 4 · ' : ''}{h.name}: {RELAY_ACTION_RU[h.action] || h.action}
              {h.action === 'direct' && h.ru_udp_status !== 'reachable' ? ' · UDP из РФ не подтверждён' : ''}
              {h.action === 'relay' && h.entry ? ` ← ${h.entry}` : ''}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

function ProbeTime({ ms, median = false }: { ms?: number | null; median?: boolean }) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null
  return (
    <span className="block text-[#888] whitespace-nowrap" title={median ? 'Медиана времени успешных ответов' : undefined}>
      {Math.round(ms)} мс
    </span>
  )
}

const MEASUREMENT_SOURCES = [
  ['local', 'Со стороны Улья'],
  ['ru', 'Из РФ'],
  ['world', 'Вне РФ'],
  ['peer', 'С сот'],
] as const

function isProbeFailure(probe?: Probe): boolean {
  return Boolean(probe && !probe.ok && !probe.inconclusive)
}

function countMeasurementFailures(targets: Target[], source: typeof MEASUREMENT_SOURCES[number][0]): number {
  let failed = 0
  for (const target of targets) {
    for (const [channel, probe] of Object.entries(target[source] ?? {})) {
      if (!probe || isControlChannel(channel)) continue
      failed += 'failed' in probe ? probe.failed : Number(isProbeFailure(probe))
    }
  }
  return failed
}

function LocalProbe({ probe, channel }: { probe?: Probe; channel: string }) {
  if (!probe) return <span className="text-[#888]">Нет проб</span>
  const cls = probe.inconclusive || isControlChannel(channel) ? 'text-[#888]'
    : isProbeFailure(probe) ? 'text-red-400' : 'text-emerald-400'
  const label = probe.inconclusive ? 'Не подтверждено'
    : probe.ok ? (channel === 'api_tls' || channel === 'tls_no_sni' ? 'TLS ok' : 'ok')
      : probe.error_kind || 'Ошибка'
  return (
    <span title={probe.detail} className={cls}>
      {label}
      {probe.ok && !probe.inconclusive && <ProbeTime ms={probe.latency_ms} />}
    </span>
  )
}

const POINT_ERRORS: Record<string, string> = {
  timeout: 'Таймаут',
  refused: 'Соединение отклонено',
  reset: 'Сброс соединения',
  dns: 'Ошибка DNS',
  http: 'Ошибка HTTP',
  tls: 'Ошибка TLS',
  unreachable: 'Цель недоступна',
}

function ExternalProbe({ probe, control, missing = 'Нет проб', showPoints = false }: {
  probe?: Vantage; control: boolean; missing?: string; showPoints?: boolean
}) {
  if (!probe) return <span className="text-[#888]">{missing}</span>
  const nodes = Array.isArray(probe.nodes) ? probe.nodes : []
  const points = showPoints ? nodes.filter(node => node.node) : []
  const cls = !probe.total || control ? 'text-[#888]'
    : !probe.failed ? 'text-emerald-400' : !probe.ok ? 'text-red-400' : 'text-amber-300'
  return (
    <>
      <span className={cls} title={probe.total ? 'Успешные / завершённые замеры' : undefined}>
        {probe.total ? `${probe.ok}/${probe.total}` : 'Нет результата'}
      </span>
      {!!probe.ok && <ProbeTime ms={probe.median_latency_ms} median />}
      {nodes.length > probe.total && (
        <span className="block text-[#888]">{probe.total} из {nodes.length} точек с результатом</span>
      )}
      {Object.entries(EXTERNAL_MISSING_LABELS).map(([kind, label]) => {
        const affected = nodes.filter(n => !n.ok && n.error_kind === kind)
        return affected.length > 0 && (
          <span key={kind} title={affected.map(n => n.node).filter(Boolean).join(', ')} className="block text-[#888] whitespace-nowrap">
            {label} ×{affected.length}
          </span>
        )
      })}
      {points.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer whitespace-nowrap text-slate-300 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
            По точкам
          </summary>
          <ul className="mt-1 space-y-2 border-l border-[#30343a] pl-2">
            {points.map(node => {
              const label = cityLabel(node.city?.trim() || '') || node.node.replace(/\.node\.check-host\.net$/, '')
              const incomplete = !node.ok && isIncompleteMeasurement(node.error_kind)
              const result = node.ok ? 'Успешно' : EXTERNAL_MISSING_LABELS[node.error_kind] || POINT_ERRORS[node.error_kind] || 'Ошибка'
              const tone = control || incomplete ? 'text-slate-300' : node.ok ? 'text-emerald-400' : 'text-red-300'
              return (
                <li key={node.node}>
                  <p className="break-words text-slate-200" title={node.node}>{label}{node.asn ? ` · ${node.asn}` : ''}</p>
                  {node.carrier && <p className="break-words text-slate-400">{node.carrier}</p>}
                  <span className={tone} title={node.detail}>{result}</span>
                  {node.ok && <ProbeTime ms={node.latency_ms} />}
                </li>
              )
            })}
          </ul>
        </details>
      )}
    </>
  )
}

function externalErrors(probe: Vantage | undefined, source: string): string | null {
  const kinds = Object.entries(probe?.error_kinds ?? {})
    .filter(([kind, count]) => count > 0 && !isIncompleteMeasurement(kind))
  return kinds.length ? `${source}: ${kinds.map(([kind, count]) => `${kind}×${count}`).join(', ')}` : null
}

function TargetRow({ target }: { target: Target }) {
  const local = target.local ?? {}
  const ru = target.ru ?? {}
  const world = target.world ?? {}
  const peers = Object.entries(target.peer ?? {}).filter(([, probe]) => probe)
  const channels = [...new Set([...Object.keys(local), ...Object.keys(ru), ...Object.keys(world)])]
  const statusLabels: Record<string, string> = { active: 'активен', draining: 'выводится из работы' }

  return (
    <div className="bg-[#0a0a0a] border border-[#222] rounded-lg px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-[#ddd] font-medium">{target.name}</span>
        <span className="text-[#888] font-mono">{target.host}</span>
        {target.domain && <span className="text-[#888]">{target.domain}</span>}
        {target.ai_exit && (
          <span className="text-sky-400/90">Для ИИ · 9100 только Улью</span>
        )}
        <span className="text-[#888]">Режим узла: {statusLabels[target.status] || target.status || '—'}</span>
        <span className="text-[#888]">Онлайн на момент проверки: {target.online_count ?? '—'}</span>
      </div>
      {channels.length > 0 && <div className="mt-2 overflow-x-auto">
        <table role="table" className="w-full text-[11px] max-sm:block">
          <thead className="max-sm:sr-only">
            <tr className="text-[#888] text-left">
              <th className="font-normal py-1 pr-3">Канал</th>
              <th className="font-normal py-1 pr-3">Со стороны Улья</th>
              <th className="font-normal py-1 pr-3">Из РФ</th>
              <th className="font-normal py-1 pr-3">Вне РФ</th>
              <th className="font-normal py-1">Причина</th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="max-sm:block">
            {channels.map(ch => {
              const probe = local[ch]
              const control = isControlChannel(ch)
              const missing = target.ai_exit && ch === 'agent_tcp' ? 'Только с Улья' : undefined
              const errors = [
                probe && isProbeFailure(probe)
                  ? `Локально: ${probe.detail || probe.error_kind || 'причина не указана'}` : null,
                externalErrors(ru[ch], 'Из РФ'),
                externalErrors(world[ch], 'Вне РФ'),
              ].filter(Boolean)
              return (
                <tr key={ch} role="row" className="border-t border-[#1a1a1a] align-top max-sm:grid max-sm:grid-cols-3 max-sm:gap-x-2 max-sm:py-2">
                  <td role="cell" className="py-1 text-[#bbb] sm:pr-3 max-sm:col-span-3 max-sm:text-xs max-sm:font-medium">{channelLabel(ch)}</td>
                  <td role="cell" className="py-1 sm:pr-3">
                    <span className="mb-1 block text-slate-400 sm:hidden" aria-hidden="true">С Улья</span>
                    <LocalProbe probe={probe} channel={ch} />
                  </td>
                  <td role="cell" className="py-1 sm:pr-3">
                    <span className="mb-1 block text-slate-400 sm:hidden" aria-hidden="true">Из РФ</span>
                    <ExternalProbe probe={ru[ch]} control={control} missing={missing} showPoints />
                  </td>
                  <td role="cell" className="py-1 sm:pr-3">
                    <span className="mb-1 block text-slate-400 sm:hidden" aria-hidden="true">Вне РФ</span>
                    <ExternalProbe probe={world[ch]} control={control} missing={missing} />
                  </td>
                  <td role="cell" className={`break-words py-1 text-[#999] max-sm:col-span-3 ${errors.length ? '' : 'max-sm:hidden'}`}>
                    {errors.length ? errors.map(error => <span className="block" key={error}>{error}</span>) : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>}
      {!channels.length && !peers.length && (
        <p className="text-[11px] text-[#888] mt-2">В отчёте нет измерений для этого узла.</p>
      )}
      {peers.length > 0 && (
        <div className="mt-2 border-t border-[#222] pt-2 text-[11px]">
          <p className="font-medium text-[#bbb]">С этой соты до Улья</p>
          <ul className="mt-1 space-y-1">
            {peers.map(([ch, probe]) => (
              <li key={ch} className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-[#bbb]">{channelLabel(ch)}</span>
                <LocalProbe probe={probe} channel={ch} />
                {isProbeFailure(probe) && probe.detail && <span className="text-[#888]">{probe.detail}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(ru.tls_no_sni || world.tls_no_sni) && (
        <p className="text-[11px] text-[#888] mt-2">
          Со стороны Улья проверяется TLS-рукопожатие, с внешних точек — HTTPS-ответ /api/health по IP.
          Остальные запросы по IP закрыты; отказ контроля сам по себе не доказывает блокировку TLS.
        </p>
      )}
      {target.clients && (
        <p className="text-[11px] text-[#888] mt-2">
          Клиентские отчёты: {target.clients.failures} отказов за {target.clients.window_minutes} мин ·
          стадии {Object.entries(target.clients.by_stage).map(([k, v]) => `${k}×${v}`).join(', ') || '—'} ·
          сети {Object.entries(target.clients.by_network).map(([k, v]) => `${k}×${v}`).join(', ') || '—'}
        </p>
      )}
    </div>
  )
}

export default function HiveAvailabilityPanel({ token, servers }: {
  token: string
  servers: { name: string; public_ip: string }[]
}) {
  const authHeaders = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token])
  const jsonHeaders = useMemo(
    () => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    [token],
  )

  const [report, setReport] = useState<Report | null>(null)
  const [settings, setSettings] = useState<AgentSettings | null>(null)
  const [showTargets, setShowTargets] = useState(false)
  const [cityCheckOpened, setCityCheckOpened] = useState(false)
  const [runState, setRunState] = useState<AvailabilitySnapshot | null>(null)
  const [requestId, setRequestId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null)
  const [pollRevision, setPollRevision] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [pollError, setPollError] = useState(false)
  const [slowCheck, setSlowCheck] = useState(false)

  const load = useCallback(async (statusOnly: boolean, signal: AbortSignal): Promise<AvailabilitySnapshot> => {
    const res = await fetch(`/api/admin/hive/availability${statusOnly ? '?status_only=true' : ''}`, {
      headers: authHeaders, signal, cache: 'no-store',
    })
    if (!res.ok) throw new Error(String(res.status))
    return res.json()
  }, [authHeaders])

  useEffect(() => {
    const lifecycle = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let first = true
    let reportTs = ''
    let lastFull = 0
    let fast = Boolean(requestId)
    const started = Date.now()
    const tick = async () => {
      const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(10_000)])
      try {
        const full = first || Date.now() - lastFull > 180_000
        let snap = await load(!full, signal)
        const terminal = requestId === snap.last_manual_run?.id ? snap.last_manual_run : undefined
        const nextReport = snap.run?.report_ts || terminal?.report_ts
        if (!full && nextReport && nextReport !== reportTs) snap = await load(false, signal)
        if (lifecycle.signal.aborted) return
        setRunState(snap)
        const runStarted = Date.parse(snap.run?.started_at ?? '')
        const now = Date.now()
        setSlowCheck(snap.run?.state === 'running' && now - (Number.isFinite(runStarted) ? runStarted : started) > SLOW_CHECK_MS)
        if (snap.report) {
          setReport(snap.report)
          reportTs = snap.report.ts
        }
        if (snap.settings) setSettings(snap.settings)
        if (full || snap.settings) lastFull = Date.now()
        first = false
        setPollError(false)
        fast = Boolean(requestId || snap.running || snap.run?.state === 'running')
        if (terminal?.state === 'failed' || terminal?.state === 'completed') {
          setRequestId(null)
          return
        }
        if (requestId && !snap.running && snap.run?.state !== 'running' && !snap.queued_request_id && now - started > SLOW_CHECK_MS) {
          setError('Сервер ещё не сообщил итог этой проверки.')
          setRequestId(null)
          return
        }
      } catch {
        if (lifecycle.signal.aborted) return
        setPollError(true)
      }
      timer = setTimeout(tick, fast ? 2_500 : 20_000)
    }
    void tick()
    return () => { lifecycle.abort(); clearTimeout(timer) }
  }, [load, requestId, pollRevision])

  const runNow = async () => {
    setSubmitting(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/hive/availability/run', {
        method: 'POST', headers: authHeaders, signal: AbortSignal.timeout(10_000),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(typeof data.detail === 'string' ? data.detail : 'Не удалось запустить проверку')
        return
      }
      if (typeof data.request_id !== 'string') {
        setError('Сервер принял запрос. Статус появится при следующем обновлении.')
        return
      }
      setRequestId(data.request_id)
    } catch {
      setError('Не удалось получить подтверждение запуска проверки.')
    } finally {
      setSubmitting(false)
    }
  }

  const patchSettings = async (patch: Partial<AgentSettings>) => {
    setSavingSettings(true)
    setSettingsNotice(null)
    setError(null)
    try {
      const res = await fetch('/api/admin/hive/availability/settings', {
        method: 'PUT', headers: jsonHeaders, body: JSON.stringify(patch), signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(String(res.status))
      const data = await res.json()
      if (data.settings) {
        setSettings(data.settings)
        setSettingsNotice(
          patch.ru_nodes !== undefined && (!data.settings.enabled || !data.settings.external_enabled)
            ? 'Лимит сохранён. Для автопроверки включите агент и внешние пробы.'
            : 'Настройки сохранены.',
        )
      }
      if (data.refresh_queued) {
        setRunState(state => ({ ...state, running: true }))
        setPollRevision(revision => revision + 1)
      }
    } catch {
      setError('Не удалось сохранить настройки агента')
    } finally {
      setSavingSettings(false)
    }
  }

  const problems = (report?.verdicts || []).filter(v => v.kind !== 'ok')
  const failures = MEASUREMENT_SOURCES.map(([source, label]) => ({
    label, count: countMeasurementFailures(report?.targets ?? [], source),
  }))
  const failureCount = failures.reduce((sum, entry) => sum + entry.count, 0)
  const servicePortOnly = problems.length > 0 && problems.every(v => v.kind === 'port_block' && v.channel === 'agent_tcp')
  const status = servicePortOnly ? 'degraded' : report?.status || 'unknown'
  const ruNodes = report?.vantage?.ru_nodes || []
  const ruProbes = (report?.targets ?? []).flatMap(target => Object.entries(target.ru ?? {})
    .filter(([channel]) => !isControlChannel(channel)).map(([, probe]) => probe))
  const returnedRuNodes = new Set(ruProbes.flatMap(probe => (probe.nodes ?? [])
    .filter(node => node.ok || !isIncompleteMeasurement(node.error_kind)).map(node => node.node)))
  const resultCount = ruNodes.filter(node => returnedRuNodes.has(node)).length
  const showCoverage = ruNodes.length > 0 && !ruProbes.some(probe => probe.total > 0 && !probe.nodes?.length)
  const partialCoverage = status === 'ok' && (!ruProbes.some(probe => probe.ok > 0)
    || (showCoverage && resultCount < ruNodes.length)
    || problems.some(v => ['unknown', 'no_vantage', 'probe_unconfirmed'].includes(v.kind)))
  const meta = servicePortOnly
    ? { ...STATUS_META.degraded, label: 'Ограничен доступ к служебному API' }
    : partialCoverage ? { ...STATUS_META.unknown, label: 'Часть проверок не подтверждена' }
    : STATUS_META[status] || STATUS_META.unknown
  const requestedRuNodes = report?.vantage?.requested_ru_nodes
  const running = runState?.run?.state === 'running'
  const waiting = submitting || running || Boolean(requestId || runState?.running)
  const failed = !waiting && runState?.run?.state === 'failed'
  const interrupted = !waiting && runState?.run?.state === 'interrupted'
  const runLabel = running ? (runState?.run?.source === 'scheduled' ? 'Плановая проверка…' : 'Проверяю…')
    : waiting ? 'В очереди…' : 'Проверить сейчас'
  const stale = report && settings && Date.now() - Date.parse(report.ts) > (settings.interval_sec * 2 + 120) * 1000
  const cityTargets = report?.targets.length ? report.targets : servers.map(server => ({ name: server.name, host: server.public_ip }))

  return (
    <div className="px-4 pb-4 md:px-5 md:pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`text-xs px-2.5 py-1 rounded-lg border ${stale ? STATUS_META.unknown.cls : meta.cls}`}>
            {status === 'ok' && !partialCoverage && !stale ? (
              <ShieldCheck className="w-3.5 h-3.5 inline mr-1 -mt-0.5" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5 inline mr-1 -mt-0.5" />
            )}
            {stale ? 'Отчёт устарел' : meta.label}
          </span>
          <button
            type="button"
            onClick={runNow}
            disabled={waiting || runState == null}
            className="text-xs px-3 py-1.5 rounded-lg border border-[#333] bg-[#1a1a1a] text-[#ddd] cursor-pointer transition duration-100 hover:text-white hover:border-[#555] hover:bg-[#222] active:scale-[0.96] disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {waiting ? (
              <><Loader2 className="w-3.5 h-3.5 inline mr-1 animate-spin" /> {runLabel}</>
            ) : (
              <><Play className="w-3.5 h-3.5 inline mr-1 -mt-0.5" /> {runLabel}</>
            )}
          </button>
      </div>

      <p className="text-xs text-[#aaa] mt-3">Внешние пробы проверяют IP и API. Доступность VPN по UDP требует отдельного измерения из РФ.</p>
      {(waiting || failed || interrupted) && report && <p className="text-xs text-[#888] mt-2" role="status">Показан предыдущий отчёт.</p>}
      {running && runState?.queued_request_id && <p className="text-xs text-[#aaa] mt-2" role="status">Ручная проверка ждёт окончания текущей.</p>}
      {slowCheck && running && <p className="text-xs text-[#aaa] mt-2" role="status">Проверка идёт уже больше 4 минут.</p>}
      {failed && <p className="text-xs text-amber-300 mt-2" role="status">Последняя проверка завершилась с ошибкой.</p>}
      {interrupted && <p className="text-xs text-amber-300 mt-2" role="status">Последняя проверка прервалась.</p>}

      {settings && (
        <details className="mt-3 text-xs text-[#888]">
          <summary className="cursor-pointer py-2 hover:text-white">Настройки проверки</summary>
          <fieldset disabled={savingSettings} className="mt-2 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={e => void patchSettings({ enabled: e.target.checked })}
              className="accent-blue-500"
            />
            Агент включён
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={settings.external_enabled}
              onChange={e => void patchSettings({ external_enabled: e.target.checked })}
              className="accent-blue-500"
            />
            Пробы с российских нод
          </label>
          <span>
            Интервал:{' '}
            <select
              value={settings.interval_sec}
              onChange={e => void patchSettings({ interval_sec: Number(e.target.value) })}
              className="bg-[#0a0a0a] border border-[#333] rounded px-1.5 py-0.5 text-[#ddd]"
            >
              {[300, 600, 900, 1800, 3600, 10800].map(s => (
                <option key={s} value={s}>{fmtInterval(s)}</option>
              ))}
            </select>
          </span>
          <label>
            Лимит точек РФ{' '}
            <select
              value={settings.ru_nodes}
              onChange={e => void patchSettings({ ru_nodes: Number(e.target.value) })}
              className="bg-[#0a0a0a] border border-[#333] rounded px-1.5 py-0.5 text-[#ddd]"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          </fieldset>
          {settingsNotice && <p className="mt-2" role="status">{settingsNotice}</p>}
        </details>
      )}

      {error && (
        <div className="mt-3 bg-red-950/40 border border-red-800 text-red-300 text-xs rounded-lg px-3 py-2">
          {error}
        </div>
      )}
      {pollError && <p className="text-xs text-amber-300 mt-2" role="status">Не удалось обновить статус проверки.</p>}

      {report ? (
        <>
          <div className="mt-3 bg-[#0d0d0d] border border-[#242424] rounded-lg px-3 py-2.5">
            <p className="text-sm text-[#ddd]">{servicePortOnly ? 'Есть таймауты служебного API из проверяющих сетей. Доступность VPN-транспорта оценивается отдельно.' : report.summary}</p>
            <p className="text-[11px] text-[#888] mt-1">
              {new Date(report.ts).toLocaleString('ru-RU')} · проверка {report.duration_sec} с ·
              точки РФ: {requestedRuNodes === undefined ? `выбрано ${ruNodes.length}` : `${ruNodes.length} из ${requestedRuNodes} запрошенных`} ·
              запросов к Check-Host: {report.vantage?.checks ?? 0}
            </p>
            {showCoverage && <p className="text-[11px] text-[#888] mt-1">Точек РФ с результатом: {resultCount} из {ruNodes.length} выбранных</p>}
            {report.targets.length > 0 && (
              <div className="mt-2 text-xs">
                <p className={failureCount > 0 ? 'text-amber-300' : 'text-[#aaa]'}>
                  Замеров с ошибкой: {failureCount}
                </p>
                {failureCount > 0 && (
                  <p className="text-[11px] text-[#888] mt-1">
                    {failures.filter(entry => entry.count > 0).map(entry => `${entry.label}: ${entry.count}`).join(' · ')}
                  </p>
                )}
              </div>
            )}
            {report.warnings.map((w, i) => (
              <p key={i} className="text-[11px] text-amber-300/90 mt-1">{w}</p>
            ))}
          </div>

          {report.targets.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowTargets(s => !s)}
                aria-expanded={showTargets}
                aria-controls="availability-node-details"
                className="mt-2 inline-flex min-h-10 items-center gap-2 rounded text-sm text-slate-200 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              >
                <Activity className="h-4 w-4 shrink-0" aria-hidden="true" />
                {showTargets ? 'Скрыть' : 'Показать'} детали по узлам и каналам
              </button>
              {showTargets && (
                <div id="availability-node-details" className="mt-1 space-y-2">
                  <p className="text-[11px] text-[#aaa]">Дробь показывает число успешных замеров из завершённых по этому каналу.</p>
                  {report.targets.map(t => <TargetRow key={`${t.name}-${t.host}`} target={t} />)}
                </div>
              )}
            </>
          )}

          {report.port_plan?.title && <PortPlanCard plan={report.port_plan} />}
          {report.relay_plan?.title && <RelayPlanCard plan={report.relay_plan} />}

          {problems.length > 0 && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-[#888]">Выводы по доступности: {problems.length}</p>
              {problems.map((v, i) => <VerdictCard key={`${v.target}-${v.kind}-${i}`} verdict={v} />)}
            </div>
          )}
        </>
      ) : (
        <p className="mt-3 text-xs text-[#888]">
          {runState && !pollError ? 'Отчёта пока нет.' : !pollError ? 'Загрузка отчёта…' : ''}
        </p>
      )}
      {cityTargets.length > 0 && (
        <details className="mt-4 border-t border-[#2c323a]"
          onToggle={event => { if (event.currentTarget.open) setCityCheckOpened(true) }}>
          <summary className="cursor-pointer rounded py-3 text-sm font-medium text-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
            Проверить из города
          </summary>
          {cityCheckOpened && (
            <section aria-label="Проверить из города">
              <Suspense fallback={<p className="text-xs text-slate-300" role="status">Загрузка проверки…</p>}>
                <CityCheck targets={cityTargets} />
              </Suspense>
            </section>
          )}
        </details>
      )}
    </div>
  )
}
