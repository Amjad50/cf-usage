// Replays the last 30 days through the alert rules and prints the emails that would have been sent.
// Only the runaway and left-running rules, the others depend on Cloudflare's billing at the time.
//
// CF_API_TOKEN=... bun scripts/backtest-alerts.ts [--days 30] [--floor 1] [--hours 4] [--cap 4]
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { DAY, dayOf } from '../src/server/analyze'
import {
  DEFAULT_SETTINGS,
  REOPEN_QUIET_MS,
  buildCandidates,
  step,
  type AccountInput,
  type Incident,
  type Settings,
} from '../src/server/alert-rules'
import { CF } from '../src/server/cf'
import { hourlyUsage, type HourRow } from '../src/server/collect'
import { d1 } from './d1'

const HOUR = 3_600_000
const { values: args } = parseArgs({
  options: {
    days: { type: 'string', default: '30' },
    floor: { type: 'string', default: '1' },
    hours: { type: 'string', default: '4' },
    cap: { type: 'string', default: '4' },
  },
})
const token = process.env.CF_API_TOKEN
if (!token) throw new Error('Set CF_API_TOKEN.')
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  recipients: ['backtest'],
  floorUsd: Number(args.floor),
  containerHours: Number(args.hours),
  dailyCap: Number(args.cap),
}

const query = <T>(sql: string): T[] =>
  JSON.parse(d1('execute', 'DB', '--remote', '--json', '--command', sql))[0].results

const end = Math.floor(Date.now() / HOUR) * HOUR
const start = end - Number(args.days) * DAY
const accounts = query<{
  id: string
  name: string
  plans: string
  cycle_start: string | null
  cycle_end: string | null
}>('SELECT id, name, plans, cycle_start, cycle_end FROM accounts')
const names = new Map(
  query<{ account_id: string; kind: string; id: string; name: string }>(
    'SELECT account_id, kind, id, name FROM resources',
  ).map((r) => [`${r.account_id}|${r.kind}|${r.id}`, r.name]),
)
const daily = query<{ account_id: string; metric: string; day: string; v: number }>(
  `SELECT account_id, metric, day, SUM(value) AS v FROM usage_daily
   WHERE account_id IN (SELECT id FROM accounts) AND day >= '${dayOf(start - 32 * DAY)}' GROUP BY 1, 2, 3`,
)

function cycleAt(a: (typeof accounts)[number], t: number) {
  const base = a.cycle_start ?? `${dayOf(t).slice(0, 7)}-01T00:00:00Z`
  for (let k = 0; ; k++) {
    const s = new Date(base)
    s.setUTCMonth(s.getUTCMonth() - k)
    if (s.getTime() <= t) {
      const e = new Date(s)
      e.setUTCMonth(e.getUTCMonth() + 1)
      return { cycleStart: s.toISOString(), cycleEnd: e.toISOString() }
    }
  }
}

const cf = new CF(token)
mkdirSync('.cache/backtest', { recursive: true })
async function cached(file: string, fetch: () => Promise<{ rows: HourRow[]; errors: string[] }>) {
  if (existsSync(file) && Date.now() - statSync(file).mtimeMs < DAY) return JSON.parse(readFileSync(file, 'utf8'))
  const r = await fetch()
  if (r.errors.length) throw new Error(`${file}: ${r.errors.join('; ')} (rate-limited? run again in 5 minutes)`)
  writeFileSync(file, JSON.stringify(r.rows))
  return r.rows as HourRow[]
}

const data = []
for (const a of accounts) {
  const wfp = JSON.parse(a.plans).some((p: { id: string }) => p.id === 'workers_for_platforms')
  process.stderr.write(`${a.name}: fetching...\n`)
  const hourly = await cached(`.cache/backtest/${a.id}-${args.days}.json`, () =>
    hourlyUsage(cf, a.id, new Date(start - 49 * HOUR), new Date(end), { wfp, chunkHours: 72 }),
  )
  const containers = await cached(`.cache/backtest/${a.id}-${args.days}-containers.json`, () =>
    hourlyUsage(cf, a.id, new Date(Math.max(start - 14 * DAY, end - 31 * DAY)), new Date(end), {
      wfp,
      datasets: ['containersUsageAdaptiveGroups'],
      chunkHours: 15 * 24,
    }),
  )
  const t = (r: HourRow) => Date.parse(r.hour)
  data.push({
    a,
    hourly: hourly.map((r: HourRow) => ({ ...r, t: t(r) })),
    containers: containers.map((r: HourRow) => ({ ...r, t: t(r) })),
  })
}

let live: Incident[] = []
let nextId = 1
const sent: number[] = []
const emails: { at: string; lines: string[] }[] = []
for (let h = start; h < end; h += HOUR) {
  const now = h + 10 * 60_000 // the check runs at :10
  const windowStart = Math.floor((now - 25 * HOUR) / DAY) * DAY
  const inputs: AccountInput[] = data.map(({ a, hourly, containers }) => {
    const cycle = cycleAt(a, now)
    const usedBefore: Record<string, number> = {}
    for (const d of daily)
      if (d.account_id === a.id && d.day >= cycle.cycleStart.slice(0, 10) && d.day < dayOf(windowStart))
        usedBefore[d.metric] = (usedBefore[d.metric] ?? 0) + d.v
    return {
      id: a.id,
      name: a.name,
      plans: JSON.parse(a.plans).map((p: { id: string }) => p.id),
      ...cycle,
      usedBefore,
      windowStart,
      hourly: hourly.filter((r: { t: number }) => r.t >= windowStart && r.t <= h),
      containers: containers.filter((r: { t: number }) => r.t > h - 14 * DAY - HOUR && r.t <= h),
      billed: [],
      projected: { usd: 0, top: [] },
      names: (kind: string, id: string) => names.get(`${a.id}|${kind}|${id}`) ?? id,
    }
  })
  const r = step(live, buildCandidates(inputs, now, settings), now, settings, sent.filter((x) => x > now - DAY).length)
  for (const i of r.save) i.id ??= nextId++
  const at = new Date(now).toISOString()
  if (r.email.length) {
    sent.push(now)
    for (const i of r.email) Object.assign(i, { emailed_stakes: i.stakes, emailed_at: at })
    for (const i of r.closed) i.close_reported = 1
    emails.push({
      at,
      lines: [...r.email.map((i) => `  ${i.title}\n    ${i.body}`), ...r.closed.map((i) => `  (stopped: ${i.title})`)],
    })
  }
  const saved = new Map(r.save.map((i) => [i.id, i]))
  live = [...live.filter((i) => !saved.has(i.id)), ...saved.values()].filter(
    (i) => i.status !== 'closed' || (i.emailed_at && now - Date.parse(i.closed_at!) < REOPEN_QUIET_MS),
  )
}

for (const e of emails) console.log(`${e.at.slice(0, 16).replace('T', ' ')} UTC\n${e.lines.join('\n')}\n`)
console.log(
  `${emails.length} emails in ${args.days} days (floor $${settings.floorUsd}, containers ${settings.containerHours} h, cap ${settings.dailyCap}/day).`,
)
