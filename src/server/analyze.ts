import { PRICING, productOf, listPrice, type ProductId } from '~/lib/pricing'
import { num, pct } from '~/lib/format'

export const DAY = 86_400_000
const MONTH_DAYS = 30.44
export const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10)

export type Plan = { id: string; name: string; price: number }
export type Account = {
  id: string
  name: string
  plans: Plan[]
  cycleStart: string
  cycleEnd: string
  updatedAt: string
}
export type DayRow = { account_id: string; metric: string; day: string; v: number }
// storage metrics are averages, not sums
export type ResRow = { account_id: string; kind: string; resource: string; metric: string; v30: number; v3: number }
export type CycleRow = { account_id: string; kind: string; resource: string; metric: string; v: number }
export type Names = (account: string, kind: string, id: string) => string

export type Meter = {
  account: string
  metric: string
  label: string
  used: number
  projected: number
  included: number
  // null for per-day allowances
  elapsed: number | null
  perDay: boolean
  usd: number
  top: { kind: string; resource: string; name: string; share: number }[]
}

export function cycleOf(a: Pick<Account, 'cycleStart' | 'cycleEnd'>, now: number) {
  const start = Date.parse(a.cycleStart)
  const end = Date.parse(a.cycleEnd)
  return {
    startDay: a.cycleStart.slice(0, 10),
    elapsed: Math.min(1, Math.max(0, (now - start) / (end - start))),
    remainingDays: Math.max(0, (end - now) / DAY),
    lengthDays: (end - start) / DAY,
  }
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0
}

// Projection: used so far + median of the last 7 full days for each day left, so a one-off burst isn't repeated.
export function meters(a: Account, days: DayRow[], cycle: CycleRow[], names: Names, now: number): Meter[] {
  const { startDay, elapsed, remainingDays, lengthDays } = cycleOf(a, now)
  const cycleDays = Math.round(lengthDays)
  const today = dayOf(now)
  const last7 = new Set(Array.from({ length: 7 }, (_, i) => dayOf(now - (i + 1) * DAY)))
  const last3 = new Set(Array.from({ length: 3 }, (_, i) => dayOf(now - i * DAY)))
  const plans = new Set(a.plans.map((p) => p.id))
  const byMetric = new Map<string, DayRow[]>()
  for (const r of days) if (r.account_id === a.id) byMetric.set(r.metric, [...(byMetric.get(r.metric) ?? []), r])

  const out: Meter[] = []
  for (const [metric, p] of Object.entries(PRICING)) {
    if (p.included == null || p.price == null || (p.needs && !plans.has(p.needs))) continue
    const rows = byMetric.get(metric) ?? []
    const inCycle = rows.filter((r) => r.day >= startDay && r.day <= today)
    const pace = median([...last7].map((d) => rows.find((r) => r.day === d)?.v ?? 0))
    // per_day allowances are pooled over the cycle: 10k neurons a day is 300k in 30 days
    const included = p.per_day ? p.included * cycleDays : p.included
    let used: number, projected: number, overUnits: number
    if (p.storage) {
      const recent = rows.filter((r) => last3.has(r.day))
      used = projected = recent.length ? sum(recent.map((r) => r.v)) / recent.length : 0
      overUnits = Math.max(0, projected - p.included)
    } else {
      used = sum(inCycle.map((r) => r.v))
      projected = used + pace * remainingDays
      overUnits = Math.max(0, projected - included)
    }
    if (!used && !projected && !overUnits) continue
    const consumers = cycle.filter((r) => r.account_id === a.id && r.metric === metric).sort((x, y) => y.v - x.v)
    const total = sum(consumers.map((r) => r.v)) || 1
    out.push({
      account: a.id,
      metric,
      label: p.label,
      used,
      projected,
      included,
      elapsed: p.storage ? null : elapsed,
      perDay: !!p.per_day,
      usd: (overUnits / p.per) * p.price,
      top: consumers.slice(0, 3).map((r) => ({
        kind: r.kind,
        resource: r.resource,
        name: names(a.id, r.kind, r.resource),
        share: r.v / total,
      })),
    })
  }
  return out.sort((x, y) => y.projected / y.included - x.projected / x.included)
}

export function bill(a: Account, m: Meter[]) {
  const base = sum(a.plans.map((p) => p.price))
  const usage = sum(m.filter((x) => x.account === a.id).map((x) => x.usd))
  return { base, usage, total: base + usage }
}

export function productDays(days: DayRow[]) {
  const acc = new Map<string, { account: string; day: string; product: ProductId; usd: number }>()
  for (const r of days) {
    const usd = listPrice(r.metric, r.v)
    if (!usd) continue
    const product = productOf(r.metric)
    const k = `${r.account_id}|${r.day}|${product}`
    const cur = acc.get(k)
    if (cur) cur.usd += usd
    else acc.set(k, { account: r.account_id, day: r.day, product, usd })
  }
  return [...acc.values()]
}

export function monthlyUsd(metric: string, monthlyValue: number) {
  const p = PRICING[metric]
  if (!p?.price) return 0
  return (monthlyValue / p.per) * p.price
}

type Get = (metric: string) => number
// [message, share of an allowance at stake]
type Hit = { msg: string; share: number }
type Rule = { id: string; kind: string; test: (g: Get) => Hit | null }
const hit = (msg: string, share = 0): Hit => ({ msg, share })
export const severity = (share: number): 1 | 2 | 3 => (share >= 0.5 ? 3 : share >= 0.1 ? 2 : 1)

const inc = (m: string) => PRICING[m]!.included!
const perDay = (x: number) => x / MONTH_DAYS

// values are scaled to a month, so the 3-day and 30-day windows use the same thresholds
export const RULES: Rule[] = [
  {
    id: 'cpu_per_req',
    kind: 'worker',
    test: (g) => {
      const req = g('workers_requests') + g('wfp_requests')
      const cpu = g('workers_cpu_ms') + g('wfp_cpu_ms')
      return req && cpu / req > 50 && cpu > 0.01 * inc('workers_cpu_ms')
        ? hit(
            `${Math.round(cpu / req)} ms of CPU per request, about ${num(cpu)} ms a month (${pct(cpu / inc('workers_cpu_ms'))} of the allowance).`,
            cpu / inc('workers_cpu_ms'),
          )
        : null
    },
  },
  {
    id: 'errors',
    kind: 'worker',
    test: (g) => {
      const req = g('workers_requests') + g('wfp_requests')
      return req > 1000 && g('errors') / req > 0.05
        ? hit(`${pct(g('errors') / req)} of invocations fail. Failed requests still count toward the bill.`, 0)
        : null
    },
  },
  {
    id: 'cron',
    kind: 'worker',
    test: (g) =>
      perDay(g('cron_runs')) > 100
        ? hit(
            `The cron runs ${Math.round(perDay(g('cron_runs')))} times a day (${num(g('cron_cpu_ms'))} ms CPU a month). Return early when there is no work.`,
            g('cron_cpu_ms') / inc('workers_cpu_ms'),
          )
        : null,
  },
  {
    id: 'logs',
    kind: 'worker',
    test: (g) =>
      perDay(g('log_events')) > 1e6
        ? hit(
            `${num(perDay(g('log_events')))} log events a day. Logs bill by GB past 50 GB a month: drop noisy logs or sample.`,
            0,
          )
        : null,
  },
  {
    id: 'do_awake',
    kind: 'do',
    test: (g) => {
      const awake = g('do_active_s') / Math.max(g('do_requests'), 1)
      return g('do_gbs') > 0.02 * inc('do_gbs') && awake > 30
        ? hit(
            `Objects stay awake ${num(awake)} s per request, ${num(g('do_gbs'))} GB-s a month (${pct(g('do_gbs') / inc('do_gbs'))} of the allowance). Use WebSocket hibernation and close timers and open fetches.`,
            g('do_gbs') / inc('do_gbs'),
          )
        : null
    },
  },
  {
    id: 'do_long_http',
    kind: 'do',
    test: (g) => {
      const open = g('do_http_wall_s') / Math.max(g('do_http'), 1)
      return g('do_http') > 100 && open > 60 && g('do_gbs') > 0.01 * inc('do_gbs')
        ? hit(
            `HTTP requests stay open ${num(open / 60)} min on average (streams or SSE) and keep the object awake.`,
            g('do_gbs') / inc('do_gbs'),
          )
        : null
    },
  },
  {
    id: 'do_scan',
    kind: 'do',
    test: (g) => {
      const per = g('do_rows_read') / Math.max(g('do_requests'), 1)
      return g('do_rows_read') > 0.01 * inc('do_rows_read') && per > 1000
        ? hit(
            `${num(per)} SQLite rows read per request, ${num(g('do_rows_read'))} a month. Queries scan whole tables: add indexes or LIMIT.`,
            g('do_rows_read') / inc('do_rows_read'),
          )
        : null
    },
  },
  {
    id: 'do_writes',
    kind: 'do',
    test: (g) => {
      const per = g('do_rows_written') / Math.max(g('do_requests'), 1)
      return g('do_rows_written') > 0.02 * inc('do_rows_written') && per > 50
        ? hit(
            `${num(per)} rows written per request, ${num(g('do_rows_written'))} a month. Every index multiplies writes; skip writes that change nothing.`,
            g('do_rows_written') / inc('do_rows_written'),
          )
        : null
    },
  },
  {
    id: 'do_alarms',
    kind: 'do',
    test: (g) =>
      g('do_alarms') > 10_000 && g('do_alarms') > 0.5 * g('do_invocations')
        ? hit(
            `${num(perDay(g('do_alarms')))} alarms a day, ${pct(g('do_alarms') / g('do_invocations'))} of all invocations: an alarm loop that keeps rescheduling itself.`,
            g('do_requests') / inc('do_requests'),
          )
        : null,
  },
  {
    id: 'd1_scan',
    kind: 'd1',
    test: (g) => {
      const per = g('d1_rows_read') / Math.max(g('d1_queries'), 1)
      return g('d1_rows_read') > 1e8 && per > 1000
        ? hit(
            `${num(per)} rows read per query, ${num(g('d1_rows_read'))} a month: full table scans. Add indexes.`,
            g('d1_rows_read') / inc('d1_rows_read'),
          )
        : null
    },
  },
  {
    id: 'kv_writes',
    kind: 'kv',
    test: (g) =>
      g('kv_writes') > 0.1 * inc('kv_writes')
        ? hit(
            `${num(g('kv_writes'))} KV writes a month at $5 per million past the first million. KV suits read-heavy data.`,
            g('kv_writes') / inc('kv_writes'),
          )
        : null,
  },
  {
    id: 'ctr_idle',
    kind: 'container',
    test: (g) => {
      const alloc = g('ctr_alloc_vcpu_s')
      const used = g('containers_vcpu_min') * 60
      return g('containers_mem_gib_h') > 0.1 * inc('containers_mem_gib_h') && alloc && used / alloc < 0.1
        ? hit(
            `Uses ${pct(used / alloc)} of its provisioned CPU while billing ${num(g('containers_mem_gib_h'))} GiB-h of memory a month: instances stay up while idle. Lower sleepAfter or the instance size.`,
            g('containers_mem_gib_h') / inc('containers_mem_gib_h'),
          )
        : null
    },
  },
  {
    id: 'r2_class_a',
    kind: 'r2',
    test: (g) =>
      g('r2_class_a') > 0.1 * inc('r2_class_a')
        ? hit(
            `${num(g('r2_class_a'))} Class A operations (writes and lists) a month. Avoid listing in loops; batch uploads.`,
            g('r2_class_a') / inc('r2_class_a'),
          )
        : null,
  },
  {
    id: 'r2_class_b',
    kind: 'r2',
    test: (g) =>
      g('r2_class_b') > 0.2 * inc('r2_class_b')
        ? hit(
            `${num(g('r2_class_b'))} reads a month straight from R2. Put a cache in front of it.`,
            g('r2_class_b') / inc('r2_class_b'),
          )
        : null,
  },
]

export type Flag = {
  rule: string
  sev: 1 | 2 | 3
  account: string
  kind: string
  resource: string
  name: string
  msg: string
  // live: in both windows, new: only the last 3 days, stopped: not in the last 3
  status: 'live' | 'new' | 'stopped'
}

export function windows(now: number) {
  const startOf = (daysBack: number) => Math.floor((now - daysBack * DAY) / DAY) * DAY
  return {
    from30: dayOf(startOf(29)),
    from3: dayOf(startOf(2)),
    // today is partial
    days30: (now - startOf(29)) / DAY,
    days3: (now - startOf(2)) / DAY,
  }
}

type ResGroup = { account: string; kind: string; resource: string; v30: Map<string, number>; v3: Map<string, number> }

export function groupResources(rows: ResRow[]) {
  const out = new Map<string, ResGroup>()
  for (const r of rows) {
    const k = `${r.account_id}|${r.kind}|${r.resource}`
    let g = out.get(k)
    if (!g)
      out.set(k, (g = { account: r.account_id, kind: r.kind, resource: r.resource, v30: new Map(), v3: new Map() }))
    g.v30.set(r.metric, (g.v30.get(r.metric) ?? 0) + r.v30)
    g.v3.set(r.metric, (g.v3.get(r.metric) ?? 0) + r.v3)
  }
  return [...out.values()]
}

const monthly = (metric: string, v: number, days: number) => (PRICING[metric]?.storage ? v : (v * MONTH_DAYS) / days)

export function flags(groups: ResGroup[], names: Names, now: number): Flag[] {
  const w = windows(now)
  const out: Flag[] = []
  for (const g of groups) {
    const get30: Get = (m) => monthly(m, g.v30.get(m) ?? 0, w.days30)
    const get3: Get = (m) => monthly(m, g.v3.get(m) ?? 0, w.days3)
    for (const rule of RULES) {
      if (rule.kind !== g.kind) continue
      const in30 = rule.test(get30)
      const in3 = rule.test(get3)
      if (!in30 && !in3) continue
      const h = (in3 ?? in30)!
      out.push({
        rule: rule.id,
        sev: severity(Math.max(in30?.share ?? 0, in3?.share ?? 0)),
        account: g.account,
        kind: g.kind,
        resource: g.resource,
        name: names(g.account, g.kind, g.resource),
        msg: h.msg,
        status: in30 && in3 ? 'live' : in3 ? 'new' : 'stopped',
      })
    }
  }
  const order = { live: 0, new: 0, stopped: 1 }
  return out.sort((a, b) => order[a.status] - order[b.status] || b.sev - a.sev)
}

export function resourceSummaries(groups: ResGroup[], names: Names, now: number) {
  const w = windows(now)
  return groups.map((g) => {
    const m = (metric: string) => monthly(metric, g.v30.get(metric) ?? 0, w.days30)
    let usdMonth = 0
    let top: { metric: string; label: string; share: number } | null = null
    for (const metric of g.v30.keys()) {
      const value = m(metric)
      usdMonth += monthlyUsd(metric, value)
      const p = PRICING[metric]
      if (p?.included) {
        const share = value / (p.per_day ? p.included * MONTH_DAYS : p.included)
        if (!top || share > top.share) top = { metric, label: p.label, share }
      }
    }
    const requests = m('workers_requests') + m('wfp_requests') + m('do_requests')
    return {
      account: g.account,
      kind: g.kind,
      resource: g.resource,
      name: names(g.account, g.kind, g.resource),
      usdMonth,
      top,
      requests,
      cpuPerReq: g.kind === 'worker' && requests ? (m('workers_cpu_ms') + m('wfp_cpu_ms')) / requests : null,
      errorRate: g.kind === 'worker' && requests ? m('errors') / requests : null,
    }
  })
}

export type Spike = { account: string; metric: string; label: string; day: string; value: number; baseline: number }

export function spikes(days: DayRow[], now: number): Spike[] {
  const series = new Map<string, Map<string, number>>()
  for (const r of days) {
    const k = `${r.account_id}|${r.metric}`
    if (!series.has(k)) series.set(k, new Map())
    series.get(k)!.set(r.day, r.v)
  }
  const out: Spike[] = []
  for (const [k, byDay] of series) {
    const [account, metric] = k.split('|')
    const p = PRICING[metric]
    if (!p?.included || p.storage) continue
    const dailyBudget = p.per_day ? p.included : p.included / MONTH_DAYS
    for (let back = 1; back <= 14; back++) {
      const t = now - back * DAY
      const v = byDay.get(dayOf(t)) ?? 0
      const baseline = median(Array.from({ length: 14 }, (_, i) => byDay.get(dayOf(t - (i + 1) * DAY)) ?? 0))
      if (v > 3 * baseline && v > 0.15 * dailyBudget) {
        out.push({ account, metric, label: p.label, day: dayOf(t), value: v, baseline })
        break // the most recent spike of each series is enough
      }
    }
  }
  return out.sort((a, b) => (a.day < b.day ? 1 : -1))
}

export type Inventory = {
  account_id: string
  kind: string
  id: string
  name: string
  meta: Record<string, any>
  last_seen: string
}

// Usage of other kinds can come with ids that are never listed, like Workers in a dispatch namespace.
const LISTED_IDS = new Set(['container', 'do', 'd1'])

// Deleted: the audit log says so, or the last sync listed this kind of resource but not this one. New resources have no synced usage yet.
export function deletedCheck(d: { accounts: Account[]; inventory: Inventory[]; resRows: ResRow[] }) {
  const synced = new Map(d.accounts.map((a) => [a.id, a.updatedAt]))
  const inLast = (account: string, seen: string) => seen >= (synced.get(account) ?? '')
  const byKey = new Map(d.inventory.map((r) => [`${r.account_id}|${r.kind}|${r.id}`, r]))
  const listed = new Set(
    d.inventory.filter((r) => inLast(r.account_id, r.last_seen)).map((r) => `${r.account_id}|${r.kind}`),
  )
  const used = new Set(d.resRows.map((r) => `${r.account_id}|${r.kind}|${r.resource}`))
  return (account: string, kind: string, id: string) => {
    const key = `${account}|${kind}|${id}`
    const r = byKey.get(key)
    if (r?.meta.deleted) return true
    if (!listed.has(`${account}|${kind}`)) return false
    return r ? !inLast(account, r.last_seen) : LISTED_IDS.has(kind) && used.has(key)
  }
}

export function idle(inventory: Inventory[], groups: ResGroup[]) {
  const active = new Set(
    groups
      .filter((g) => [...g.v30].some(([m, v]) => v > 0 && !PRICING[m]?.storage && m !== 'r2_objects'))
      .map((g) => `${g.account}|${g.kind}|${g.resource}`),
  )
  const stored = new Map(
    groups.map((g) => [
      `${g.account}|${g.kind}|${g.resource}`,
      (g.v30.get('r2_storage_gb') ?? 0) + (g.v30.get('r2_ia_storage_gb') ?? 0) + (g.v30.get('d1_storage_gb') ?? 0),
    ]),
  )
  return inventory
    .filter((r) => ['worker', 'container', 'r2', 'd1', 'kv', 'queue'].includes(r.kind))
    .filter((r) => !active.has(`${r.account_id}|${r.kind}|${r.id}`))
    .map((r) => ({ ...r, storedGb: stored.get(`${r.account_id}|${r.kind}|${r.id}`) ?? (r.meta.bytes ?? 0) / 1e9 }))
}
