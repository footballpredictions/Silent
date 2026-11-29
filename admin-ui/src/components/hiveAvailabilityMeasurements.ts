export type VantageNode = {
  node: string
  country: string
  city: string
  asn: string
  carrier: string
  ok: boolean
  latency_ms: number | null
  error_kind: string
  detail: string
}

export const EXTERNAL_MISSING_LABELS: Record<string, string> = {
  pending: 'ожидание',
  probe_error: 'сбой измерителя',
  not_accepted: 'не назначено',
}

export function isIncompleteMeasurement(kind: string): boolean {
  return Object.prototype.hasOwnProperty.call(EXTERNAL_MISSING_LABELS, kind)
}

export function isControlChannel(channel: string): boolean {
  return channel === 'tls_no_sni'
}
