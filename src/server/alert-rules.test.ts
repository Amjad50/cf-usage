import { expect, test } from 'bun:test'
import { DEFAULT_SETTINGS, leftRunning, runaway, step, type Candidate } from './alert-rules'

test('runaway needs less proof for bigger losses; containers alert on long runs; one email per incident', () => {
  // 200M rows an hour with 25B free and 300 h left is about $35
  const base = { used: 0, included: 25e9, price: 0.001, per: 1e6, remainingHours: 300, floor: 1 }
  expect(runaway({ ...base, hours: [...Array(9).fill(0), 2e8, 2e8, 2e8] })?.hours).toBe(3)
  expect(runaway({ ...base, hours: [...Array(10).fill(0), 2e8, 2e8] })).toBeNull() // only 2 h so far
  expect(runaway({ ...base, hours: Array(24).fill(1e7) })).toBeNull() // stays inside the free 25B

  // 8 GiB container, 4 h limit
  expect(leftRunning([0, 8, 8, 8], 4)).toBeNull()
  expect(leftRunning([0, 8, 8, 8, 8, 8], 4)?.hours).toBe(5)
  // started at the end of an hour, checked 10 minutes into the current one
  expect(leftRunning([0, 1, 24, 24, 4], 4)).toBeNull() // 2.2 h, not 4
  const partial = leftRunning([0, 1, 24, 24, 4], 2)
  expect(partial).toMatchObject({ hours: 2, gib: 24, usualHours: null })
  expect(partial?.costSoFar).toBeCloseTo(53 * 0.009)
  expect(leftRunning([0, 5, 30], 1)).toMatchObject({ hours: 1, gib: 30 })
  // earlier runs of 2.5 h, 1 h and 1 h
  expect(leftRunning([6, 24, 24, 6, 0, 3, 0, 5, 0, 24, 24, 24, 24], 4)?.usualHours).toBe(1)
  expect(leftRunning([6, 24, 24, 6, 0, 24, 24, 24, 24], 4)?.usualHours).toBe(3)

  const c = (stakes: number): Candidate => ({
    key: 'k',
    rule: 'runaway',
    account: 'a',
    kind: null,
    resource: null,
    stakes,
    severity: 'low',
    title: 't',
    body: 'b',
  })
  const s = { ...DEFAULT_SETTINGS, recipients: ['me@example.com'] }
  const first = step([], [c(5)], 0, s, 0)
  expect(first.email).toHaveLength(1)
  const sent = { ...first.save[0], emailed_stakes: 5, emailed_at: new Date(0).toISOString() }
  expect(step([sent], [c(10)], 3_600_000, s, 1).email).toHaveLength(0) // doubled, but emailed an hour ago
  expect(step([sent], [c(10)], 25 * 3_600_000, s, 1).email).toHaveLength(1) // doubled, a day later
})
