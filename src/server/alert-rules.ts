// Pure functions, shared by the hourly check and scripts/backtest-alerts.ts. See docs/alerts.md.

import { day as dayLabel, num, pct, usd } from '~/lib/format'
import { PRICING } from '~/lib/pricing'
import type { HourRow } from './collect'

export type Settings = {
  recipients: string[]
  // its domain must be enabled in Email Service
  from: string
  // origin the settings were saved from, for links in emails
  url: string
  floorUsd: number
  containerHours: number
  dailyCap: number
}
export const DEFAULT_SETTINGS: Settings = {
  recipients: [],
  from: '',
  url: '',
  floorUsd: 1,
  containerHours: 4,
  dailyCap: 4,
}

export type Severity = 'high' | 'medium' | 'low'
export const severityOf = (stakes: number): Severity => (stakes >= 50 ? 'high' : stakes >= 10 ? 'medium' : 'low')

export type Candidate = {
  key: string
  rule: 'runaway' | 'running' | 'billed' | 'projected' | 'health'
  account: string
  kind: string | null
  resource: string | null
  stakes: number
  severity: Severity
  title: string
  body: string
  // [label, value]
  facts: [string, string][]
}

export type Incident = {
  id?: number
  key: string
  rule: Candidate['rule']
  account_id: string
  kind: string | null
  resource: string | null
  status: 'open' | 'muted' | 'closed'
  severity: Severity
  title: string
  body: string
  // JSON of Candidate['facts']
  facts: string | null
  stakes: number
  emailed_stakes: number | null
  emailed_at: string | null
  opened_at: string
  last_true_at: string
  closed_at: string | null
  close_reported: number
  mute_until: string | null
  mute_below: number | null
}

const HOUR = 3_600_000

// [min stakes in USD, hours the rate must hold]
export const tiers = (floor: number): [number, number][] => [
  [50, 1],
  [10, 3],
  [floor, 24],
]

export type RunawayInput = {
  // full hours, oldest first, at least 24
  hours: number[]
  used: number
  included: number
  price: number
  per: number
  remainingHours: number
  floor: number
}

// Uses the slowest hour of each window, so a single spike doesn't fire.
export function runaway(x: RunawayInput) {
  const cost = (rate: number) => (Math.max(0, x.used + rate * x.remainingHours - x.included) / x.per) * x.price
  let best: { stakes: number; rate: number; hours: number } | null = null
  for (const [min, hours] of tiers(x.floor)) {
    if (x.hours.length < hours) continue
    const rate = Math.min(...x.hours.slice(-hours))
    const stakes = cost(rate)
    if (rate > 0 && stakes >= min && (!best || stakes > best.stakes)) best = { stakes, rate, hours }
  }
  if (!best) return null
  const freeLeft = x.included - x.used
  return { ...best, freeRunsOutInHours: freeLeft > 0 ? freeLeft / best.rate : 0 }
}

const GIB_HOUR_USD = 0.009
const RUN_MIN_USD = 0.25

// A run starts and ends within an hour, so those two count by the memory used in them.
function measure(run: number[]) {
  const full = run.slice(1, -1)
  const gib = full.length ? full.reduce((a, b) => a + b, 0) / full.length : Math.max(...run)
  const ends = run.length > 1 ? [run[0], run[run.length - 1]] : run
  return { gib, hours: ends.reduce((h, g) => h + Math.min(1, g / gib), full.length) }
}

// `hours` is GiB-hours per hour, oldest first, ending with the current hour.
export function leftRunning(hours: number[], minHours: number) {
  const up = hours.map((g) => g > 0.01)
  let run = 0
  while (run < up.length && up[up.length - 1 - run]) run++
  if (run < minHours) return null
  const used = hours.slice(-run)
  const { gib, hours: ran } = measure(used)
  const costSoFar = used.reduce((a, b) => a + b, 0) * GIB_HOUR_USD
  if (ran < minHours || costSoFar < RUN_MIN_USD) return null
  const before: number[][] = [[]]
  for (const g of hours.slice(0, -run)) {
    if (g > 0.01) before[before.length - 1].push(g)
    else if (before[before.length - 1].length) before.push([])
  }
  const runs = before
    .filter((r) => r.length)
    .map((r) => Math.max(1, Math.round(measure(r).hours)))
    .sort((a, b) => a - b)
  return {
    hours: Math.floor(ran),
    gib,
    costSoFar,
    perDay: gib * 24 * GIB_HOUR_USD,
    usualHours: runs.length ? runs[runs.length >> 1] : null,
  }
}

export const CLOSE_AFTER_MS = 6 * HOUR
// a reopened incident stays quiet if it was emailed this recently
export const REOPEN_QUIET_MS = 7 * 24 * HOUR

// `live` is every open or muted incident, plus emailed ones closed in the last REOPEN_QUIET_MS.
export function step(
  live: Incident[],
  candidates: Candidate[],
  now: number,
  s: Settings,
  sentLast24h: number,
): { save: Incident[]; email: Incident[]; closed: Incident[] } {
  const at = new Date(now).toISOString()
  const byKey = new Map(live.filter((i) => i.status !== 'closed').map((i) => [i.key, i]))
  const save: Incident[] = []
  const due: Incident[] = []

  for (const c of candidates) {
    const fields = {
      severity: c.severity,
      title: c.title,
      body: c.body,
      facts: JSON.stringify(c.facts),
      stakes: c.stakes,
      last_true_at: at,
    }
    let i = byKey.get(c.key)
    const prior =
      !i && c.rule !== 'running'
        ? live
            .filter((x) => x.key === c.key && x.status === 'closed' && now - Date.parse(x.closed_at!) < REOPEN_QUIET_MS)
            .sort((x, y) => (y.closed_at! > x.closed_at! ? 1 : -1))[0]
        : undefined
    if (prior) save.push({ ...prior, close_reported: 1 })
    if (!i) {
      i = {
        key: c.key,
        rule: c.rule,
        account_id: c.account,
        kind: c.kind,
        resource: c.resource,
        status: 'open',
        ...fields,
        emailed_stakes: prior?.emailed_stakes ?? null,
        emailed_at: prior?.emailed_at ?? null,
        opened_at: at,
        closed_at: null,
        close_reported: 0,
        mute_until: null,
        mute_below: null,
      }
    } else {
      i = { ...i, ...fields }
      byKey.delete(c.key)
      const unmute =
        i.status === 'muted' &&
        ((i.mute_until && at >= i.mute_until) || (i.mute_below != null && c.stakes >= i.mute_below))
      if (unmute) i = { ...i, status: 'open', mute_until: null, mute_below: null, emailed_stakes: null }
    }
    save.push(i)
    const doubled =
      i.emailed_stakes != null &&
      i.stakes > 0 &&
      i.stakes >= 2 * i.emailed_stakes &&
      (i.stakes >= 50 || !i.emailed_at || now - Date.parse(i.emailed_at) >= 24 * HOUR)
    if (i.status === 'open' && (i.emailed_stakes == null || doubled)) due.push(i)
  }

  for (const i of byKey.values())
    if (now - Date.parse(i.last_true_at) >= CLOSE_AFTER_MS) save.push({ ...i, status: 'closed', closed_at: at })

  // don't report a stop for something that was never emailed
  const latest = new Map<number | string, Incident>(live.map((i) => [i.id ?? i.key, i]))
  for (const i of save) latest.set(i.id ?? i.key, i)
  const closed = [...latest.values()].filter((i) => i.status === 'closed' && !i.close_reported && i.emailed_at)
  const urgent = due.some((i) => i.stakes >= 50 || i.rule === 'health')
  const send = s.recipients.length > 0 && due.length > 0 && (sentLast24h < s.dailyCap || urgent)
  return { save, email: send ? due : [], closed: send ? closed : [] }
}

export const money = (x: number) => usd(x, x < 10 ? 2 : 0)

export type AccountInput = {
  id: string
  name: string
  plans: string[]
  cycleStart: string
  cycleEnd: string
  // before windowStart, per metric
  usedBefore: Record<string, number>
  // UTC midnight, 25 to 49 hours ago
  windowStart: number
  // includes the current partial hour
  hourly: HourRow[]
  // containers_mem_gib_h, last 14 days
  containers: HourRow[]
  // from the billable-usage API
  billed: { service: string; cost: number; since: string }[]
  projected: { usd: number; top: { label: string; usd: number }[] }
  names: (kind: string, id: string) => string
}

const HINTS: Record<string, string> = {
  do_rows_read: 'Usually a query without a matching index, often in a loop or an alarm.',
  d1_rows_read: 'Usually a query without a matching index.',
  do_rows_written: 'Every index multiplies writes; look for writes that change nothing.',
  workers_cpu_ms: 'CPU is computing, not waiting: parsing, building clients, loops over large data.',
  workers_requests: 'Look for a retry loop, a client polling too often, or a bot.',
  do_gbs: 'Objects stay awake: open timers, alarms rescheduling, or WebSockets without hibernation.',
  ai_neurons: 'A model called more often than expected.',
}

const floorHour = (t: number) => Math.floor(t / HOUR) * HOUR

export function buildCandidates(accounts: AccountInput[], now: number, s: Settings): Candidate[] {
  const out: Candidate[] = []
  const current = floorHour(now)
  for (const a of accounts) {
    const cycleStart = Date.parse(a.cycleStart)
    const cycleEnd = Date.parse(a.cycleEnd)
    const cycleDays = Math.round((cycleEnd - cycleStart) / (24 * HOUR))
    const remainingHours = Math.max(0, (cycleEnd - now) / HOUR)
    const perHour = new Map<string, Map<number, number>>() // metric -> hour -> value
    let fired = false

    for (const r of a.hourly) {
      const t = Date.parse(r.hour)
      if (!perHour.has(r.metric)) perHour.set(r.metric, new Map())
      const m = perHour.get(r.metric)!
      m.set(t, (m.get(t) ?? 0) + r.value)
    }

    // containers have their own rule below
    for (const [metric, p] of Object.entries(PRICING)) {
      if (p.included == null || p.price == null || p.storage || metric.startsWith('containers_')) continue
      if (p.needs && !a.plans.includes(p.needs)) continue
      const m = perHour.get(metric)
      if (!m) continue
      const hours = Array.from({ length: 24 }, (_, i) => m.get(current - (24 - i) * HOUR) ?? 0)
      let used = a.usedBefore[metric] ?? 0
      for (const [t, v] of m) if (t >= Math.max(a.windowStart, cycleStart)) used += v
      const included = p.per_day ? p.included * cycleDays : p.included
      const r = runaway({ hours, used, included, price: p.price, per: p.per, remainingHours, floor: s.floorUsd })
      if (!r) continue
      const byResource = new Map<string, number>()
      for (const x of a.hourly) {
        const t = Date.parse(x.hour)
        if (x.metric === metric && t >= current - r.hours * HOUR && t < current)
          byResource.set(`${x.kind}|${x.resource}`, (byResource.get(`${x.kind}|${x.resource}`) ?? 0) + x.value)
      }
      const top = [...byResource].sort((x, y) => y[1] - x[1])[0]?.[0]
      const [kind, resource] = top ? top.split('|') : [null, null]
      const who = kind && resource ? a.names(kind, resource) : 'Something'
      const runsOut = new Date(now + r.freeRunsOutInHours * HOUR).toISOString().slice(0, 10)
      fired = true
      out.push({
        key: `runaway|${a.id}|${metric}`,
        rule: 'runaway',
        account: a.id,
        kind,
        resource,
        stakes: r.stakes,
        severity: severityOf(r.stakes),
        title: `${a.name}: ${p.label} could cost ${money(r.stakes)} this cycle`,
        body: [
          `${who}: ${num(r.rate)} ${p.label} an hour, ${r.hours === 1 ? 'in the last hour' : `every hour for the last ${r.hours} hours`}.`,
          r.freeRunsOutInHours > 0
            ? `At this rate the free ${num(included)} runs out on ${dayLabel(runsOut)}, and the cycle ends at about ${money(r.stakes)}.`
            : `The free ${num(included)} is used up; at this rate the cycle ends at about ${money(r.stakes)}.`,
          HINTS[metric] ?? '',
        ]
          .filter(Boolean)
          .join(' '),
        facts: [
          ['Per hour', num(r.rate)],
          ['Steady for', `${r.hours} h`],
          ['Free allowance used', `${pct(Math.min(used / included, 9.99))} of ${num(included)}`],
          ['Free runs out', r.freeRunsOutInHours > 0 ? dayLabel(runsOut) : 'Used up'],
          ['Cycle ends', dayLabel(a.cycleEnd.slice(0, 10))],
        ],
      })
    }

    const apps = new Map<string, Map<number, number>>()
    for (const r of a.containers) {
      if (r.metric !== 'containers_mem_gib_h') continue
      if (!apps.has(r.resource)) apps.set(r.resource, new Map())
      const m = apps.get(r.resource)!
      const t = Date.parse(r.hour)
      m.set(t, (m.get(t) ?? 0) + r.value)
    }
    for (const [app, m] of apps) {
      const hours = Array.from({ length: 14 * 24 + 1 }, (_, i) => m.get(current - (14 * 24 - i) * HOUR) ?? 0)
      const r = leftRunning(hours, s.containerHours)
      if (!r) continue
      fired = true
      out.push({
        key: `running|${a.id}|${app}`,
        rule: 'running',
        account: a.id,
        kind: 'container',
        resource: app,
        stakes: r.costSoFar,
        severity: severityOf(r.perDay * 30),
        title: `${a.name}: ${a.names('container', app)} has been running for ${r.hours} hours`,
        body: [
          `It holds ${num(r.gib)} GiB of memory, about ${money(r.gib * GIB_HOUR_USD)} an hour or ${money(r.perDay)} a day while it runs (${money(r.costSoFar)} so far).`,
          r.usualHours
            ? `Its runs in the last two weeks usually lasted ${r.usualHours} ${r.usualHours === 1 ? 'hour' : 'hours'}.`
            : '',
          'Stop it if you are done with it.',
        ]
          .filter(Boolean)
          .join(' '),
        facts: [
          ['Running for', `${r.hours} h`],
          ['Usual run', r.usualHours ? `${r.usualHours} h` : 'First run'],
          ['Memory', `${num(r.gib)} GiB`],
          ['Per hour', money(r.gib * GIB_HOUR_USD)],
          ['Per day', money(r.perDay)],
        ],
      })
    }

    for (const b of a.billed) {
      if (b.cost < s.floorUsd) continue
      fired = true
      out.push({
        key: `billed|${a.id}|${b.service}`,
        rule: 'billed',
        account: a.id,
        kind: null,
        resource: null,
        stakes: b.cost,
        severity: severityOf(b.cost),
        title: `${a.name}: paying for ${b.service}, ${money(b.cost)} so far this cycle`,
        body: `Cloudflare's billing shows ${money(b.cost)} for ${b.service} since its billing period began on ${dayLabel(b.since)}.`,
        facts: [
          ['Billed so far', money(b.cost)],
          ['Period began', dayLabel(b.since)],
        ],
      })
    }

    // slow growth, only when nothing above explains it
    if (!fired && a.projected.usd >= s.floorUsd)
      out.push({
        key: `projected|${a.id}`,
        rule: 'projected',
        account: a.id,
        kind: null,
        resource: null,
        stakes: a.projected.usd,
        severity: severityOf(a.projected.usd),
        title: `${a.name}: usage is projected at ${money(a.projected.usd)} this cycle`,
        body: `At the pace of a typical recent day, these allowances run out before the cycle ends: ${a.projected.top.map((x) => `${x.label} (${money(x.usd)})`).join('; ')}.`,
        facts: a.projected.top.slice(0, 6).map((x): [string, string] => [x.label, money(x.usd)]),
      })
  }
  return out
}
