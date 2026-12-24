import { expect, test } from 'bun:test'
import { dayIn, startsDay, timeIn } from './format'

test('times and days follow the zone', () => {
  const at = '2026-12-23T18:30:00Z'
  expect(timeIn(at, 'UTC')).toMatch(/^Dec 23, 6:30\sPM$/)
  expect(timeIn(at, 'Asia/Tokyo')).toMatch(/^Dec 24, 3:30\sAM$/)
  expect(dayIn(at, 'Asia/Tokyo')).toBe('Dec 24')
  // one hour of each day starts it, also where the offset has half an hour
  const hours = Array.from({ length: 48 }, (_, i) =>
    new Date(Date.parse('2026-12-23T00:00:00Z') + i * 3.6e6).toISOString(),
  )
  for (const zone of ['UTC', 'Asia/Tokyo', 'Asia/Kolkata', 'America/New_York'])
    expect(hours.filter((h) => startsDay(h, zone))).toHaveLength(2)
})
