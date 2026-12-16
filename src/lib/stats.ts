export type Point = { day: string; metric: string; value: number }
export type Unit = 'count' | 'ms' | 's' | 'pct' | 'gb' | 'gbs' | 'h'
export type Stat = { label: string; d30: number | null; d3: number | null; unit: Unit }
export type Ratio = {
  key: string
  label: string
  unit: Unit
  // over the whole window, not an average of daily ratios
  d30: number | null
  points: { day: string; value: number }[]
}

const DAY = 86_400_000
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10)

type Get = (metric: string) => number
type Def = {
  label: string
  unit: Unit
  value: (g: Get, days: number) => number | null
  level?: boolean
  window?: number
}

const div = (a: number, b: number) => (b > 0 ? a / b : null)
const req = (g: Get) => g('workers_requests') + g('wfp_requests')
const cpu = (g: Get) => g('workers_cpu_ms') + g('wfp_cpu_ms')

const DEFS: Record<string, Def[]> = {
  worker: [
    { label: 'CPU per request', unit: 'ms', value: (g) => div(cpu(g), req(g)) },
    { label: 'Requests a day', unit: 'count', value: (g, n) => req(g) / n },
    { label: 'CPU a day', unit: 'ms', value: (g, n) => cpu(g) / n },
    { label: 'Errors', unit: 'pct', value: (g) => div(g('errors'), req(g)) },
    { label: 'Subrequests per request', unit: 'count', value: (g) => div(g('subrequests'), req(g)) },
    { label: 'Cron runs a day', unit: 'count', value: (g, n) => g('cron_runs') / n },
    { label: 'Log events a day', unit: 'count', value: (g, n) => g('log_events') / n, window: 7 },
  ],
  do: [
    { label: 'Awake per request', unit: 's', value: (g) => div(g('do_active_s'), g('do_requests')) },
    { label: 'Requests a day', unit: 'count', value: (g, n) => g('do_requests') / n },
    { label: 'Duration a day', unit: 'gbs', value: (g, n) => g('do_gbs') / n },
    { label: 'Rows read per request', unit: 'count', value: (g) => div(g('do_rows_read'), g('do_requests')) },
    { label: 'Rows written per request', unit: 'count', value: (g) => div(g('do_rows_written'), g('do_requests')) },
    { label: 'Alarms a day', unit: 'count', value: (g, n) => g('do_alarms') / n },
    { label: 'HTTP request open for', unit: 's', value: (g) => div(g('do_http_wall_s'), g('do_http')) },
  ],
  container: [
    {
      label: 'CPU used of provisioned',
      unit: 'pct',
      value: (g) => div(g('containers_vcpu_min') * 60, g('ctr_alloc_vcpu_s')),
    },
    { label: 'Memory a day', unit: 'h', value: (g, n) => g('containers_mem_gib_h') / n },
    { label: 'Uptime a day', unit: 'h', value: (g, n) => g('ctr_uptime_h') / n },
  ],
  d1: [
    { label: 'Rows read per query', unit: 'count', value: (g) => div(g('d1_rows_read'), g('d1_queries')) },
    { label: 'Queries a day', unit: 'count', value: (g, n) => g('d1_queries') / n },
    { label: 'Rows written a day', unit: 'count', value: (g, n) => g('d1_rows_written') / n },
    { label: 'Size', unit: 'gb', value: (g, n) => g('d1_storage_gb') / n, level: true },
  ],
  r2: [
    { label: 'Writes and lists a day', unit: 'count', value: (g, n) => g('r2_class_a') / n },
    { label: 'Reads a day', unit: 'count', value: (g, n) => g('r2_class_b') / n },
    { label: 'Stored', unit: 'gb', value: (g, n) => (g('r2_storage_gb') + g('r2_ia_storage_gb')) / n, level: true },
  ],
  kv: [
    { label: 'Reads a day', unit: 'count', value: (g, n) => g('kv_reads') / n },
    { label: 'Writes a day', unit: 'count', value: (g, n) => g('kv_writes') / n },
  ],
  ai: [{ label: 'Neurons a day (10K free)', unit: 'count', value: (g, n) => g('ai_neurons') / n }],
  email: [{ label: 'Emails a day', unit: 'count', value: (g, n) => g('email_sent') / n }],
  queue: [{ label: 'Operations a day', unit: 'count', value: (g, n) => g('queues_ops') / n }],
}

// Includes today, so `days` can be fractional.
function window(points: Point[], now: number, days: number) {
  const start = Math.floor(now / DAY) * DAY - (days - 1) * DAY
  const from = dayOf(start)
  const sums = new Map<string, number>()
  const seen = new Set<string>()
  for (const p of points)
    if (p.day >= from) {
      sums.set(p.metric, (sums.get(p.metric) ?? 0) + p.value)
      seen.add(p.day)
    }
  return { get: (m: string) => sums.get(m) ?? 0, days: (now - start) / DAY, withData: Math.max(1, seen.size) }
}

export function keyStats(kind: string, points: Point[], now: number): Stat[] {
  return (DEFS[kind] ?? [])
    .map((d) => {
      // sizes divide by the days that have data
      const at = (n: number) => {
        const w = window(points, now, n)
        return d.value(w.get, d.level ? w.withData : w.days)
      }
      const long = d.window ?? 30
      return { label: d.label, unit: d.unit, d30: at(long), d3: at(Math.min(3, long)) }
    })
    .filter((s) => (s.d30 ?? 0) > 0 || (s.d3 ?? 0) > 0)
}

const RATIOS: Record<string, { key: string; label: string; unit: Unit; value: Def['value'] }[]> = {
  worker: [
    { key: 'cpu_per_req', label: 'CPU per request (ms)', unit: 'ms', value: (g) => div(cpu(g), req(g)) },
    { key: 'error_rate', label: 'Errors (% of requests)', unit: 'pct', value: (g) => div(g('errors'), req(g)) },
  ],
  do: [
    {
      key: 'awake_per_req',
      label: 'Awake per request (s)',
      unit: 's',
      value: (g) => div(g('do_active_s'), g('do_requests')),
    },
    {
      key: 'rows_per_req',
      label: 'Rows read per request',
      unit: 'count',
      value: (g) => div(g('do_rows_read'), g('do_requests')),
    },
  ],
  d1: [
    {
      key: 'rows_per_query',
      label: 'Rows read per query',
      unit: 'count',
      value: (g) => div(g('d1_rows_read'), g('d1_queries')),
    },
  ],
  container: [
    {
      key: 'cpu_used',
      label: 'CPU used of provisioned (%)',
      unit: 'pct',
      value: (g) => div(g('containers_vcpu_min') * 60, g('ctr_alloc_vcpu_s')),
    },
  ],
}

export function ratioSeries(kind: string, points: Point[], now: number): Ratio[] {
  const byDay = new Map<string, Map<string, number>>()
  for (const p of points) {
    if (!byDay.has(p.day)) byDay.set(p.day, new Map())
    byDay.get(p.day)!.set(p.metric, p.value)
  }
  return (RATIOS[kind] ?? [])
    .map((r) => ({
      key: r.key,
      label: r.label,
      unit: r.unit,
      d30: (() => {
        const w = window(points, now, 30)
        return r.value(w.get, w.days)
      })(),
      points: [...byDay]
        .map(([day, m]) => ({ day, value: r.value((k) => m.get(k) ?? 0, 1) }))
        .filter((p): p is { day: string; value: number } => p.value != null)
        .map((p) => ({ day: p.day, value: r.unit === 'pct' ? p.value * 100 : p.value })),
    }))
    .filter((r) => r.points.some((p) => p.value > 0))
}

export function formatStat(v: number | null, unit: Unit) {
  if (v == null) return '–'
  const n = (x: number, d = 1) =>
    x >= 1e9
      ? `${(x / 1e9).toFixed(d)}B`
      : x >= 1e6
        ? `${(x / 1e6).toFixed(d)}M`
        : x >= 1e4
          ? `${(x / 1e3).toFixed(d)}K`
          : x >= 100
            ? Math.round(x).toLocaleString('en')
            : x >= 10
              ? x.toFixed(1)
              : x.toFixed(2)
  switch (unit) {
    case 'ms':
      return `${n(v)} ms`
    case 's':
      return v >= 120 ? `${n(v / 60)} min` : `${n(v)} s`
    case 'pct':
      return `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`
    case 'gb':
      return `${n(v)} GB`
    case 'gbs':
      return `${n(v)} GB-s`
    case 'h':
      return `${n(v)} h`
    default:
      return n(v)
  }
}
