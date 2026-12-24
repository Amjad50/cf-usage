import { expect, test } from 'bun:test'
import {
  DAY,
  dayOf,
  deletedCheck,
  flags,
  groupResources,
  meters,
  spikes,
  type Account,
  type DayRow,
  type ResRow,
} from './analyze'

const now = Date.parse('2026-12-16T12:00:00Z')
const account: Account = {
  id: 'a',
  name: 'Test',
  plans: [{ id: 'workers_paid', name: 'Workers Paid', price: 5 }],
  cycleStart: '2026-12-01T00:00:00Z',
  cycleEnd: '2026-12-31T00:00:00Z',
  updatedAt: '',
}
const names = (_a: string, _k: string, id: string) => id
const daily = (metric: string, values: Record<string, number>): DayRow[] =>
  Object.entries(values).map(([day, v]) => ({ account_id: 'a', metric, day, v }))
const range = (from: string, n: number, v: number) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [dayOf(Date.parse(`${from}T00:00:00Z`) + i * DAY), v]))

test('projection = used so far + last 7 full days pace for the rest of the cycle', () => {
  // 1M a day from Dec 1 to 15, 14.5 days left at noon on Dec 16
  const [m] = meters(account, daily('workers_requests', range('2026-12-01', 15, 1e6)), [], names, now)
  expect(m.used).toBe(15e6)
  expect(m.projected).toBeCloseTo(15e6 + 1e6 * 14.5)
  expect(m.usd).toBeCloseTo(((m.projected - 10e6) / 1e6) * 0.3)
  expect(m.elapsed).toBeCloseTo(15.5 / 30)

  const [burst] = meters(account, daily('containers_mem_gib_h', { '2026-12-10': 22.5 }), [], names, now)
  expect(burst.used).toBe(22.5)
  expect(burst.projected).toBe(22.5)
})

test('Workers AI allows 10k neurons a day pooled over the cycle, as Cloudflare bills it', () => {
  // 300k included in a 30-day cycle
  const [m] = meters(account, daily('ai_neurons', { '2026-12-02': 40_000 }), [], names, now)
  expect(m.usd).toBe(0)
  const [over] = meters(account, daily('ai_neurons', { '2026-12-02': 400_000 }), [], names, now)
  expect(over.usd).toBeCloseTo((100_000 / 1000) * 0.011)
})

test('a flag that fired in the 30-day window but not the last 3 days reads as stopped, severity from share', () => {
  const rows: ResRow[] = [
    { account_id: 'a', kind: 'do', resource: 'ns', metric: 'do_rows_read', v30: 50e9, v3: 0 },
    { account_id: 'a', kind: 'do', resource: 'ns', metric: 'do_requests', v30: 1e5, v3: 1e3 },
  ]
  const [f] = flags(groupResources(rows), names, now)
  expect(f.rule).toBe('do_scan')
  expect(f.status).toBe('stopped')
  expect(f.sev).toBe(3) // about twice the 25B allowance
})

test('a spike is a recent day at 3x the median of the two weeks before', () => {
  const quiet = range('2026-11-25', 20, 1e6)
  const found = spikes(daily('do_rows_read', { ...quiet, '2026-12-15': 5e9 }), now)
  expect(found).toHaveLength(1)
  expect(found[0].day).toBe('2026-12-15')
  expect(found[0].baseline).toBe(1e6)
})

test('deleted = missing from the last list of its kind', () => {
  const T = '2026-12-16T11:10:00Z'
  const item = (kind: string, id: string, last_seen = T, meta = {}) => ({
    account_id: 'a',
    kind,
    id,
    name: id,
    meta,
    last_seen,
  })
  const use = (kind: string, resource: string): ResRow => ({
    account_id: 'a',
    kind,
    resource,
    metric: 'm',
    v30: 1,
    v3: 1,
  })
  const old = '2026-12-16T05:10:00Z'
  const deleted = deletedCheck({
    accounts: [{ ...account, updatedAt: T }],
    inventory: [
      item('container', 'here'),
      item('container', 'gone', old),
      item('kv', 'logged', old, { deleted: '2026-12-16 11:30 UTC' }),
      item('worker', 'api'),
      item('worker', 'old-api', old),
      item('d1', 'db', old), // the last sync couldn't list D1
    ],
    resRows: [use('container', 'here'), use('container', 'short-lived'), use('worker', 'dispatched'), use('d1', 'db2')],
  })
  expect(deleted('a', 'container', 'here')).toBe(false)
  expect(deleted('a', 'container', 'gone')).toBe(true)
  expect(deleted('a', 'container', 'short-lived')).toBe(true)
  expect(deleted('a', 'container', 'created-after-sync')).toBe(false)
  expect(deleted('a', 'kv', 'logged')).toBe(true)
  expect(deleted('a', 'worker', 'old-api')).toBe(true)
  expect(deleted('a', 'worker', 'dispatched')).toBe(false)
  expect(deleted('a', 'd1', 'db')).toBe(false)
  expect(deleted('a', 'd1', 'db2')).toBe(false)
  expect(deleted('b', 'container', 'here')).toBe(false)
})
