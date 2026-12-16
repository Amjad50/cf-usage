import raw from '../../pricing.json'

export type Price = {
  label: string
  included: number | null
  price: number | null
  per: number
  storage?: boolean
  per_day?: boolean
  needs?: string
}

export const PRICING: Record<string, Price> = raw.metrics
export const PRICING_VERIFIED = raw._verified

// order matches --series-1 to --series-8
export const PRODUCTS = [
  { id: 'workers', label: 'Workers', prefixes: ['workers_', 'wfp_'] },
  { id: 'do', label: 'Durable Objects', prefixes: ['do_'] },
  { id: 'containers', label: 'Containers', prefixes: ['containers_'] },
  { id: 'ai', label: 'Workers AI', prefixes: ['ai_'] },
  { id: 'r2', label: 'R2', prefixes: ['r2_'] },
  { id: 'd1', label: 'D1', prefixes: ['d1_'] },
  { id: 'kv', label: 'KV', prefixes: ['kv_'] },
  { id: 'other', label: 'Other', prefixes: [] },
] as const
export type ProductId = (typeof PRODUCTS)[number]['id']

export const productOf = (metric: string): ProductId =>
  PRODUCTS.find((p) => p.prefixes.some((x) => metric.startsWith(x)))?.id ?? 'other'

const DAYS_PER_MONTH = 30.44

export function listPrice(metric: string, value: number) {
  const p = PRICING[metric]
  if (!p?.price) return 0
  const usd = (value / p.per) * p.price
  return p.storage ? usd / DAYS_PER_MONTH : usd
}

const DIAGNOSTICS: Record<string, string> = {
  errors: 'Errors',
  subrequests: 'Subrequests',
  cron_runs: 'Cron runs',
  cron_cpu_ms: 'Cron CPU ms',
  log_events: 'Log events',
  do_invocations: 'Invocations',
  do_errors: 'Errors',
  do_alarms: 'Alarms',
  do_http: 'HTTP requests',
  do_http_wall_s: 'HTTP time open (s)',
  do_ws_in: 'WebSocket messages in',
  do_active_s: 'Time awake (s)',
  do_cpu_ms: 'CPU ms',
  d1_queries: 'Queries',
  r2_objects: 'Objects stored',
  ctr_alloc_vcpu_s: 'Provisioned vCPU-s',
  ctr_uptime_h: 'Uptime (h)',
}

export const metricLabel = (m: string) => PRICING[m]?.label ?? DIAGNOSTICS[m] ?? m

export const productColor = (id: ProductId) => `var(--series-${PRODUCTS.findIndex((p) => p.id === id) + 1})`
const KIND_PRODUCT: Record<string, ProductId> = {
  worker: 'workers',
  pages: 'workers',
  do: 'do',
  container: 'containers',
  ai: 'ai',
  r2: 'r2',
  d1: 'd1',
  kv: 'kv',
}
export const kindColor = (kind: string) => productColor(KIND_PRODUCT[kind] ?? 'other')
export const metricColor = (metric: string) => productColor(productOf(metric))
