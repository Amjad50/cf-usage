// Page data is built once per run and day and stored as one gzipped row, so a page view doesn't scan usage_daily.

import { PRICING, listPrice } from '~/lib/pricing'
import {
  DAY,
  dayOf,
  spikes,
  windows,
  type Account,
  type CycleRow,
  type DayRow,
  type Inventory,
  type ResRow,
  type Spike,
} from './analyze'

const LEVELS = new Set([...Object.keys(PRICING).filter((m) => PRICING[m].storage), 'r2_objects'])
// the overview chart shows 60, spikes look back 28
const DAYS_KEPT = 60

export type Snapshot = {
  key: string
  accounts: Account[]
  invoices: { account_id: string; id: string; date: string; amount: number }[]
  inventory: Inventory[]
  days: DayRow[]
  resRows: ResRow[]
  cycle: CycleRow[]
  // account|kind|resource -> list price per day, last 30 days
  sparks: Record<string, number[]>
  spikes: (Spike & { culprit: { kind: string; resource: string; share: number } | null })[]
}

// changes when saveNew finds something between syncs
export const RESOURCES_REV = "SELECT COUNT(*) || '-' || COUNT(meta->>'deleted') AS rev FROM resources"

// change v2 when Snapshot changes, so the stored one is rebuilt
export const snapshotKey = (runId: number, rev: string, now: number) => `v2|${runId}|${rev}|${dayOf(now)}`

let memo: Snapshot | undefined

export async function readSnapshot(db: D1Database, runId: number, rev: string, now: number): Promise<Snapshot> {
  const key = snapshotKey(runId, rev, now)
  if (memo?.key === key) return memo
  const row = await db
    .prepare('SELECT body FROM snapshot WHERE id = 1 AND key = ?')
    .bind(key)
    .first<{ body: ArrayBuffer | number[] }>()
  memo = row ? (JSON.parse(await gunzip(row.body)) as Snapshot) : await saveSnapshot(db, key, now)
  return memo
}

export async function saveSnapshot(db: D1Database, key: string, now: number): Promise<Snapshot> {
  const s = await buildSnapshot(db, key, now)
  await db
    .prepare(
      `INSERT INTO snapshot (id, key, body, built_at) VALUES (1, ?1, ?2, ?3)
       ON CONFLICT (id) DO UPDATE SET key = ?1, body = ?2, built_at = ?3`,
    )
    .bind(key, await gzip(JSON.stringify(s)), new Date(now).toISOString())
    .run()
  memo = s
  return s
}

async function buildSnapshot(db: D1Database, key: string, now: number): Promise<Snapshot> {
  const [acc, inv, res] = await db.batch([
    db.prepare('SELECT * FROM accounts ORDER BY name'),
    db.prepare('SELECT * FROM invoices ORDER BY date DESC'),
    db.prepare('SELECT account_id, kind, id, name, meta, last_seen FROM resources'),
  ])
  const accounts: Account[] = (acc.results as any[]).map((a) => ({
    id: a.id,
    name: a.name,
    plans: JSON.parse(a.plans),
    // no Workers Paid, no cycle: use the calendar month
    cycleStart: a.cycle_start ?? `${dayOf(now).slice(0, 7)}-01T00:00:00Z`,
    cycleEnd:
      a.cycle_end ??
      new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1)).toISOString(),
    updatedAt: a.updated_at,
  }))

  const w = windows(now)
  const cycleStart = new Map(accounts.map((a) => [a.id, a.cycleStart.slice(0, 10)]))
  const rawFrom = [w.from30, ...cycleStart.values()].sort()[0]
  // account_id IN (...) is needed for the primary key (account_id, day, ...) to be used
  const [daysQ, rawQ] = await db.batch([
    db
      .prepare(
        `SELECT account_id, metric, day, SUM(value) AS v FROM usage_daily
         WHERE account_id IN (SELECT id FROM accounts) AND day >= ? GROUP BY 1, 2, 3`,
      )
      .bind(dayOf(now - (DAYS_KEPT - 1) * DAY)),
    db
      .prepare(
        `SELECT account_id, kind, resource, metric, day, value FROM usage_daily
         WHERE account_id IN (SELECT id FROM accounts) AND day >= ?`,
      )
      .bind(rawFrom),
  ])
  const raw = rawQ.results as {
    account_id: string
    kind: string
    resource: string
    metric: string
    day: string
    value: number
  }[]

  const win = new Map<string, ResRow & { n30: number; n3: number }>()
  const cyc = new Map<string, CycleRow>()
  const sparks: Record<string, number[]> = {}
  const sparkDay = new Map(Array.from({ length: 30 }, (_, i) => [dayOf(now - (29 - i) * DAY), i]))
  for (const r of raw) {
    const k = `${r.account_id}|${r.kind}|${r.resource}|${r.metric}`
    if (r.day >= w.from30) {
      const x = win.get(k) ?? {
        account_id: r.account_id,
        kind: r.kind,
        resource: r.resource,
        metric: r.metric,
        v30: 0,
        v3: 0,
        n30: 0,
        n3: 0,
      }
      x.v30 += r.value
      x.n30++
      if (r.day >= w.from3) {
        x.v3 += r.value
        x.n3++
      }
      win.set(k, x)
      const i = sparkDay.get(r.day)
      if (i !== undefined)
        (sparks[`${r.account_id}|${r.kind}|${r.resource}`] ??= Array(30).fill(0))[i] += listPrice(r.metric, r.value)
    }
    if (r.day >= cycleStart.get(r.account_id)!) {
      const c = cyc.get(k) ?? { account_id: r.account_id, kind: r.kind, resource: r.resource, metric: r.metric, v: 0 }
      c.v += r.value
      cyc.set(k, c)
    }
  }
  // sizes and counts are averaged, the rest is summed
  const resRows = [...win.values()].map(({ n30, n3, ...x }) =>
    LEVELS.has(x.metric) ? { ...x, v30: x.v30 / n30, v3: n3 ? x.v3 / n3 : 0 } : x,
  )

  const days = daysQ.results as DayRow[]
  return {
    key,
    accounts,
    invoices: inv.results as Snapshot['invoices'],
    inventory: (res.results as any[]).map((r) => ({ ...r, meta: JSON.parse(r.meta) })),
    days,
    resRows,
    cycle: [...cyc.values()],
    sparks,
    spikes: spikes(days, now)
      .slice(0, 12)
      .map((s) => {
        const top = raw
          .filter((r) => r.account_id === s.account && r.day === s.day && r.metric === s.metric)
          .sort((a, b) => b.value - a.value)[0]
        return { ...s, culprit: top ? { kind: top.kind, resource: top.resource, share: top.value / s.value } : null }
      }),
  }
}

const gzip = async (text: string) =>
  new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())

const gunzip = (body: ArrayBuffer | number[]) =>
  new Response(new Blob([new Uint8Array(body)]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
