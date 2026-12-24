// Seeds the local database with fake accounts.
// bun scripts/demo.ts (start over: rm -r .wrangler/state)
import { mkdirSync, writeFileSync } from 'node:fs'
import { d1 } from './d1'

const DAY = 86_400_000
const now = Date.now()
const iso = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString()
const day = (daysAgo: number) => iso(daysAgo).slice(0, 10)

const ACME = 'a'.repeat(32)
const SIDE = 'b'.repeat(32)

// seeded, same numbers on every run
let seed = 7
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const traffic = (daysAgo: number) => {
  const weekday = new Date(now - daysAgo * DAY).getUTCDay()
  return (weekday % 6 ? 1 : 0.6) * (0.9 + 0.2 * random()) * (1 - daysAgo / 300)
}

type Meta = Record<string, unknown>
// metric -> value per day, or a function of days ago
const RESOURCES: [string, string, string, string, Meta, Record<string, number | ((daysAgo: number) => number)>][] = [
  [
    ACME,
    'worker',
    'shop-api',
    'shop-api',
    {},
    { workers_requests: 180_000, workers_cpu_ms: 1_000_000, subrequests: 360_000, errors: 140, log_events: 190_000 },
  ],
  [
    ACME,
    'worker',
    'shop-web',
    'shop-web',
    {},
    { workers_requests: 95_000, workers_cpu_ms: 210_000, log_events: 96_000 },
  ],
  [ACME, 'worker', 'webhooks', 'webhooks', {}, { workers_requests: 18_000, workers_cpu_ms: 41_000, errors: 900 }],
  [ACME, 'worker', 'old-landing-page', 'old-landing-page', { modified: day(400) }, {}],
  [
    ACME,
    'do',
    'c1',
    'shop-api/LiveOrders',
    { script: 'shop-api', class: 'LiveOrders' },
    {
      do_requests: 21_000,
      do_invocations: 24_000,
      do_gbs: 9_800,
      do_active_s: 76_000,
      do_rows_read: 41e6,
      do_rows_written: 210_000,
      do_storage_gb: 0.4,
    },
  ],
  [
    ACME,
    'do',
    'c2',
    'renderer/Renderer',
    { script: 'renderer', class: 'Renderer' },
    { do_requests: 900, do_gbs: 600, do_active_s: 4_800 },
  ],
  // lost an index 19 days ago
  [
    ACME,
    'd1',
    'd1',
    'shop',
    {},
    {
      d1_rows_read: (d) => (d > 19 ? 60e6 : 1.35e9),
      d1_rows_written: 420_000,
      d1_queries: 510_000,
      d1_storage_gb: 3.1,
    },
  ],
  [ACME, 'kv', 'k1', 'sessions', {}, { kv_reads: 290_000, kv_writes: 21_000, kv_storage_gb: 0.2 }],
  [
    ACME,
    'r2',
    'product-images',
    'product-images',
    {},
    { r2_class_a: 3_100, r2_class_b: 240_000, r2_storage_gb: 6, r2_objects: 61_000 },
  ],
  [ACME, 'r2', 'backups-2024', 'backups-2024', { created: day(700) }, { r2_storage_gb: 2 }],
  // left running for the last two days
  [
    ACME,
    'container',
    'x1',
    'renderer',
    { vcpu: 1, memory_mib: 6144, instances: 1, max_instances: 3, do_ns: 'c2' },
    {
      containers_mem_gib_h: (d) => (d < 2 ? 144 : 7),
      containers_vcpu_min: (d) => (d < 2 ? 30 : 4),
      containers_disk_gb_h: (d) => (d < 2 ? 288 : 14),
      ctr_uptime_h: (d) => (d < 2 ? 24 : 1.2),
    },
  ],
  [ACME, 'ai', '@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3.1-8b-instruct', {}, { ai_neurons: 6_400 }],
  [ACME, 'queue', 'q1', 'emails', {}, { queues_ops: 12_000 }],
  [ACME, 'domain', 'acme.example', 'acme.example', { expires: day(-41), auto_renew: false }, {}],
  [SIDE, 'worker', 'blog', 'blog', {}, { workers_requests: 5_200, workers_cpu_ms: 22_000 }],
  [
    SIDE,
    'worker',
    'weather-bot',
    'weather-bot',
    {},
    { workers_requests: 1_440, workers_cpu_ms: 96_000, errors: (d) => (d === 3 ? 1_300 : 4) },
  ],
  [SIDE, 'd1', 'd2', 'blog-comments', {}, { d1_rows_read: 410_000, d1_rows_written: 900, d1_storage_gb: 0.02 }],
  [SIDE, 'kv', 'k2', 'weather-cache', {}, { kv_reads: 2_900, kv_writes: 1_440 }],
]

const sql: string[] = []
const insert = (table: string, row: Record<string, unknown>) => {
  const value = (v: unknown) =>
    v === null ? 'NULL' : typeof v === 'number' ? v : `'${String(v).replaceAll("'", "''")}'`
  sql.push(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.values(row).map(value)});`)
}

const PAID = { id: 'workers_paid', name: 'Workers Paid', price: 5 }
for (const [id, name, elapsed] of [
  [ACME, 'Acme Shop', 17],
  [SIDE, 'Side projects', 9],
] as const) {
  const cycle_start = `${day(elapsed)}T00:00:00Z`
  const cycle_end = `${day(elapsed - 30)}T00:00:00Z`
  insert('accounts', { id, name, plans: JSON.stringify([PAID]), cycle_start, cycle_end, updated_at: iso(0.1) })
  for (let m = 0; m < 6; m++)
    insert('invoices', {
      account_id: id,
      id: `${name}-${m}`,
      date: day(elapsed + 30 * m),
      amount: id === ACME && m === 2 ? 19.4 : 5,
    })
}
for (const [account_id, kind, id, name, meta, metrics] of RESOURCES) {
  insert('resources', {
    account_id,
    kind,
    id,
    name,
    meta: JSON.stringify(meta),
    first_seen: iso(200),
    last_seen: iso(0.1),
  })
  for (const [metric, typical] of Object.entries(metrics))
    for (let d = 89; d >= 0; d--) {
      const full = typeof typical === 'function' ? typical(d) : typical
      const today = d ? 1 : (now % DAY) / DAY
      const value = /storage|objects/.test(metric) ? full * (1 - d / 200) : full * traffic(d) * today
      insert('usage_daily', { day: day(d), account_id, kind, resource: id, metric, value })
    }
}
insert('runs', { started_at: iso(0.1), finished_at: iso(0.1), days: 90, rows: sql.length, errors: '[]' })
const insight = { created_at: iso(3), updated_at: iso(3), account_id: ACME }
insert('insights', {
  ...insight,
  id: 'orders-scan',
  kind: 'd1',
  resource: 'd1',
  severity: 'high',
  status: 'open',
  title: 'The orders page reads the whole table',
  impact_usd_month: 15,
  body: 'Rows read per query went from 120 to 2,700 nineteen days ago, the day the orders table was rebuilt. The migration dropped the index on (shop_id, created_at), so every page view scans the table. Recreate the index.',
})
insert('insights', {
  ...insight,
  id: 'images-uncached',
  kind: 'r2',
  resource: 'product-images',
  severity: 'low',
  status: 'watching',
  title: 'Product images are read from R2 on every view',
  impact_usd_month: 0,
  body: 'Each image is fetched about 40 times a day. A cache rule on /images/* would remove most of these reads. Still far inside the allowance.',
})
insert('incidents', {
  key: `running|${ACME}|x1`,
  rule: 'running',
  account_id: ACME,
  kind: 'container',
  resource: 'x1',
  status: 'open',
  severity: 'medium',
  title: 'Acme Shop: renderer has been running for 44 hours',
  stakes: 2.4,
  body: 'It holds 6 GiB of memory while it runs. Its runs in the last two weeks usually lasted 1 hour. Stop it if nobody is using it.',
  facts: JSON.stringify([
    ['Running for', '44 h'],
    ['So far', '$2.38'],
    ['Per day', '$1.30'],
    ['Usual run', '1 h'],
  ]),
  opened_at: iso(1.7),
  last_true_at: iso(0),
  emailed_at: iso(1.7),
  emailed_stakes: 0.27,
})
insert('emails', {
  at: iso(1.7),
  recipients: 'you@example.com',
  subject: 'Acme Shop: renderer has been running for 5 hours',
  ok: 1,
})
insert('kv', {
  key: 'alerts',
  value: JSON.stringify({ recipients: ['you@example.com'], from: 'alerts@example.com', url: 'http://localhost:5174' }),
})
insert('kv', { key: 'check', value: JSON.stringify({ at: iso(0.02), failures: 0, errors: [], firing: 1, emailed: 0 }) })

mkdirSync('.cache', { recursive: true })
writeFileSync('.cache/demo.sql', sql.join('\n'))
d1('migrations', 'apply', 'DB', '--local')
d1('execute', 'DB', '--local', '--file', '.cache/demo.sql')
console.log('Done. Start it with: bun run dev')
