import { CF, denied } from './cf'
import { kvGet, kvPut } from './settings'
import { RESOURCES_REV, saveSnapshot, snapshotKey } from './snapshot'

const DAY = 86_400_000
const BACKFILL_DAYS = 90
const RECENT_DAYS = 3

type Row = Record<string, any>
type Emit = (day: string, kind: string, resource: string, metric: string, value: number) => void
type Spec = {
  dataset: string
  dims: string
  sel: string
  // kept for 32 days instead of 90
  short?: boolean
  // smaller for datasets that can return more than 10,000 groups
  chunkDays?: number
  map: (r: Row, emit: Emit, ctx: { wfp: boolean }) => void
}

const R2_CLASS_B = new Set([
  'HeadBucket',
  'HeadObject',
  'GetObject',
  'UsageSummary',
  'GetBucketEncryption',
  'GetBucketLocation',
  'GetBucketCors',
  'GetBucketLifecycleConfiguration',
])
const R2_FREE = new Set(['DeleteObject', 'DeleteObjects', 'DeleteBucket', 'AbortMultipartUpload'])
const KV_ACTIONS: Record<string, string> = {
  read: 'kv_reads',
  write: 'kv_writes',
  delete: 'kv_deletes',
  list: 'kv_lists',
}

const SPECS: Spec[] = [
  {
    dataset: 'workersInvocationsAdaptive',
    dims: 'date scriptName eventType dispatchNamespaceName',
    sel: 'sum{requests cpuTimeUs subrequests errors}',
    chunkDays: 7,
    map: (r, emit, { wfp }) => {
      const plan = r.dispatchNamespaceName && wfp ? 'wfp' : 'workers'
      const e = (m: string, v: number) => emit(r.date, 'worker', r.scriptName, m, v)
      e(`${plan}_requests`, r.requests)
      e(`${plan}_cpu_ms`, r.cpuTimeUs / 1000)
      e('errors', r.errors)
      e('subrequests', r.subrequests)
      if (r.eventType === 'scheduled') {
        e('cron_runs', r.requests)
        e('cron_cpu_ms', r.cpuTimeUs / 1000)
      }
    },
  },
  {
    dataset: 'pagesFunctionsInvocationsAdaptiveGroups',
    dims: 'date scriptName',
    sel: 'sum{requests}',
    map: (r, emit) => emit(r.date, 'pages', r.scriptName, 'workers_requests', r.requests),
  },
  {
    dataset: 'durableObjectsInvocationsAdaptiveGroups',
    dims: 'date namespaceId type',
    sel: 'sum{requests errors wallTime}',
    map: (r, emit) => {
      const e = (m: string, v: number) => emit(r.date, 'do', r.namespaceId, m, v)
      e('do_invocations', r.requests)
      e('do_errors', r.errors)
      // hibernated WebSocket messages are billed 20:1, see the periodic dataset below
      if (r.type !== 'hibernation') e('do_requests', r.requests)
      if (r.type === 'alarm') e('do_alarms', r.requests)
      if (r.type === 'http') {
        e('do_http', r.requests)
        e('do_http_wall_s', r.wallTime / 1e6)
      }
    },
  },
  {
    dataset: 'durableObjectsPeriodicGroups',
    dims: 'date namespaceId',
    sel: 'sum{activeTime cpuTime duration rowsRead rowsWritten storageReadUnits storageWriteUnits storageDeletes inboundWebsocketMsgCount}',
    map: (r, emit) => {
      const e = (m: string, v: number) => emit(r.date, 'do', r.namespaceId, m, v)
      e('do_requests', r.inboundWebsocketMsgCount / 20)
      e('do_ws_in', r.inboundWebsocketMsgCount)
      e('do_gbs', r.duration)
      e('do_rows_read', r.rowsRead)
      e('do_rows_written', r.rowsWritten)
      e('do_kv_read_units', r.storageReadUnits)
      e('do_kv_write_units', r.storageWriteUnits)
      e('do_kv_deletes', r.storageDeletes)
      e('do_active_s', r.activeTime / 1e6)
      e('do_cpu_ms', r.cpuTime / 1000)
    },
  },
  {
    dataset: 'durableObjectsSqlStorageGroups',
    dims: 'date namespaceId',
    sel: 'max{storedBytes}',
    map: (r, emit) => emit(r.date, 'do', r.namespaceId, 'do_storage_gb', r.max_storedBytes / 1e9),
  },
  {
    dataset: 'kvOperationsAdaptiveGroups',
    dims: 'date namespaceId actionType',
    sel: 'sum{requests}',
    map: (r, emit) => emit(r.date, 'kv', r.namespaceId, KV_ACTIONS[r.actionType] ?? 'kv_other', r.requests),
  },
  {
    dataset: 'kvStorageAdaptiveGroups',
    dims: 'date namespaceId',
    sel: 'max{byteCount}',
    // this dataset has dashes in the id, unlike the rest of the API
    map: (r, emit) => emit(r.date, 'kv', r.namespaceId.replaceAll('-', ''), 'kv_storage_gb', r.max_byteCount / 1e9),
  },
  {
    dataset: 'd1AnalyticsAdaptiveGroups',
    dims: 'date databaseId',
    sel: 'sum{rowsRead rowsWritten readQueries writeQueries}',
    map: (r, emit) => {
      emit(r.date, 'd1', r.databaseId, 'd1_rows_read', r.rowsRead)
      emit(r.date, 'd1', r.databaseId, 'd1_rows_written', r.rowsWritten)
      emit(r.date, 'd1', r.databaseId, 'd1_queries', r.readQueries + r.writeQueries)
    },
  },
  {
    dataset: 'd1StorageAdaptiveGroups',
    dims: 'date databaseId',
    sel: 'max{databaseSizeBytes}',
    map: (r, emit) => emit(r.date, 'd1', r.databaseId, 'd1_storage_gb', r.max_databaseSizeBytes / 1e9),
  },
  {
    dataset: 'r2OperationsAdaptiveGroups',
    dims: 'date bucketName actionType',
    sel: 'sum{requests}',
    map: (r, emit) => {
      if (R2_FREE.has(r.actionType)) return
      // unknown actions count as Class A, the more expensive one
      emit(r.date, 'r2', r.bucketName, R2_CLASS_B.has(r.actionType) ? 'r2_class_b' : 'r2_class_a', r.requests)
    },
  },
  {
    dataset: 'r2StorageAdaptiveGroups',
    dims: 'date bucketName storageClass',
    sel: 'max{payloadSize metadataSize objectCount}',
    map: (r, emit) => {
      const ia = String(r.storageClass).includes('Infrequent')
      emit(
        r.date,
        'r2',
        r.bucketName,
        ia ? 'r2_ia_storage_gb' : 'r2_storage_gb',
        (r.max_payloadSize + r.max_metadataSize) / 1e9,
      )
      emit(r.date, 'r2', r.bucketName, 'r2_objects', r.max_objectCount)
    },
  },
  {
    dataset: 'containersUsageAdaptiveGroups',
    dims: 'date applicationId',
    sel: 'sum{allocatedMemory allocatedDisk cpuTimeSec txBytes}',
    short: true,
    map: (r, emit) => {
      const e = (m: string, v: number) => emit(r.date, 'container', r.applicationId, m, v)
      e('containers_mem_gib_h', r.allocatedMemory / 2 ** 30 / 3600)
      e('containers_vcpu_min', r.cpuTimeSec / 60)
      e('containers_disk_gb_h', r.allocatedDisk / 1e9 / 3600)
      e('containers_egress_gb', r.txBytes / 1e9)
    },
  },
  {
    dataset: 'containersMetricsAdaptiveGroups',
    dims: 'date applicationId',
    sel: 'sum{allocatedCpu containerUptime}',
    short: true,
    map: (r, emit) => {
      emit(r.date, 'container', r.applicationId, 'ctr_alloc_vcpu_s', r.allocatedCpu)
      emit(r.date, 'container', r.applicationId, 'ctr_uptime_h', r.containerUptime / 3.6e6) // ms
    },
  },
  {
    dataset: 'queueMessageOperationsAdaptiveGroups',
    dims: 'date queueId',
    sel: 'sum{billableOperations}',
    map: (r, emit) => emit(r.date, 'queue', r.queueId, 'queues_ops', r.billableOperations),
  },
  {
    dataset: 'aiInferenceAdaptiveGroups',
    dims: 'date modelId',
    sel: 'sum{totalNeurons}',
    short: true,
    map: (r, emit) => emit(r.date, 'ai', r.modelId, 'ai_neurons', r.totalNeurons),
  },
  {
    dataset: 'workflowsAdaptiveGroups',
    dims: 'date workflowName',
    sel: 'sum{stepCount}',
    short: true,
    map: (r, emit) => emit(r.date, 'workflow', r.workflowName, 'workflows_steps', r.stepCount),
  },
  {
    // one "last event" per accepted email, delivered or not
    dataset: 'emailSendingAdaptiveGroups',
    dims: 'date sendingDomain isLastEvent',
    sel: 'count',
    short: true,
    map: (r, emit) => {
      if (r.isLastEvent) emit(r.date, 'email', r.sendingDomain, 'email_sent', r.count)
    },
  },
  {
    dataset: 'workersBuildsBuildMinutesAdaptiveGroups',
    dims: 'date',
    sel: 'sum{buildMinutes}',
    short: true,
    map: (r, emit) => emit(r.date, 'account', 'builds', 'builds_minutes', r.buildMinutes),
  },
  {
    dataset: 'browserRenderingBrowserTimeUsageAdaptiveGroups',
    dims: 'date',
    sel: 'sum{totalSessionDurationMs}',
    short: true,
    map: (r, emit) => emit(r.date, 'account', 'browser', 'browser_hours', r.totalSessionDurationMs / 3.6e6),
  },
]

const startOfDay = (t: number) => new Date(Math.floor(t / DAY) * DAY)
const iso = (d: Date) => d.toISOString()

export async function collect(env: Env, only?: string[]) {
  const db = env.DB
  const until = new Date()
  const runId = await db
    .prepare('INSERT INTO runs (started_at) VALUES (?) RETURNING id')
    .bind(iso(until))
    .first<number>('id')
  const synced = await db
    .prepare('SELECT id, updated_at FROM accounts a WHERE EXISTS (SELECT 1 FROM usage_daily WHERE account_id = a.id)')
    .all<{ id: string; updated_at: string }>()
  const last = new Map(synced.results.map((a) => [a.id, Date.parse(a.updated_at)]))
  const daysFor = (id: string) => {
    const at = last.get(id)
    return at ? Math.min(BACKFILL_DAYS, RECENT_DAYS - 1 + Math.ceil((until.getTime() - at) / DAY)) : BACKFILL_DAYS
  }

  const cf = new CF(env.CF_API_TOKEN)
  const errors: string[] = []
  let rows = 0
  let days = 0
  try {
    const all = await cf.rest<{ id: string; name: string }[]>('accounts?per_page=50')
    const counts = await Promise.all(
      all
        .filter((a) => !only || only.includes(a.id))
        .map(async (a) => {
          const log = (e: unknown) =>
            errors.push(`${a.name}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 400))
          const n = daysFor(a.id)
          days = Math.max(days, n)
          const since = startOfDay(until.getTime() - (n - 1) * DAY)
          return collectAccount(db, cf, a, since, until, log).catch((e) => (log(e), 0))
        }),
    )
    rows = counts.reduce((a, b) => a + b, 0)
  } catch (e) {
    errors.push(String(e))
  }
  await db
    .prepare('UPDATE runs SET finished_at = ?, days = ?, rows = ?, errors = ? WHERE id = ?')
    .bind(iso(new Date()), days, rows, JSON.stringify(errors), runId)
    .run()
  const rev = await db.prepare(RESOURCES_REV).first<string>('rev')
  await saveSnapshot(db, snapshotKey(runId!, rev!, Date.now()), Date.now())
  return { days, rows, errors }
}

async function collectAccount(
  db: D1Database,
  cf: CF,
  account: { id: string; name: string },
  since: Date,
  until: Date,
  log: (e: unknown) => void,
) {
  const { id } = account
  const now = new Date().toISOString()
  const plans = await saveInventory(db, cf, account, now, log)
  const ctx = { wfp: plans.some((p) => p.id === 'workers_for_platforms') }

  const totals = new Map<string, number>()
  const emit: Emit = (day, kind, resource, metric, value) => {
    if (!value || !Number.isFinite(value)) return
    resource ||= '(account-wide)' // e.g. R2 ListBuckets has no bucket
    const k = `${day}\u0000${kind}\u0000${resource}\u0000${metric}`
    totals.set(k, (totals.get(k) ?? 0) + value)
  }

  const oldestShort = startOfDay(Date.now() - 30 * DAY)
  const jobs: Promise<void>[] = []
  for (const spec of SPECS) {
    const from = spec.short && since < oldestShort ? oldestShort : since
    const step = (spec.chunkDays ?? 30) * DAY
    for (let t = from.getTime(); t < until.getTime(); t += step) {
      const end = new Date(Math.min(t + step, until.getTime()))
      jobs.push(
        cf
          .groups(id, new Date(t), end, spec.dataset, spec.dims, spec.sel)
          .then((rs) => rs.forEach((r) => spec.map(r, emit, ctx)), log),
      )
    }
  }
  // Workers Logs keeps 7 days
  for (let t = Math.max(since.getTime(), startOfDay(Date.now() - 6 * DAY).getTime()); t < until.getTime(); t += DAY) {
    const dayStr = new Date(t).toISOString().slice(0, 10)
    jobs.push(
      cf.logEvents(id, new Date(t), new Date(Math.min(t + DAY, until.getTime()))).then(
        (rs) =>
          rs.forEach((r: { service: string; events: number }) =>
            emit(dayStr, 'worker', r.service, 'log_events', r.events),
          ),
        (e) => denied(e) || log(e),
      ),
    )
  }
  await Promise.all(jobs)

  const rows = [...totals].map(([k, v]) => [...k.split('\u0000'), v])
  await upsertJson(
    db,
    `INSERT INTO usage_daily (account_id, day, kind, resource, metric, value)
     SELECT ?1, j.value->>0, j.value->>1, j.value->>2, j.value->>3, j.value->>4 FROM json_each(?2) j WHERE true
     ON CONFLICT (account_id, day, kind, resource, metric) DO UPDATE SET value = excluded.value`,
    id,
    rows,
  )
  return rows.length
}

type Plan = { id: string; name: string; price: number }

async function saveInventory(
  db: D1Database,
  cf: CF,
  account: { id: string; name: string },
  now: string,
  log: (e: unknown) => void,
): Promise<Plan[]> {
  const { id } = account
  const get = <T>(path: string, all = true) => cf.rest<T>(`accounts/${id}/${path}`, all).catch((e) => (log(e), null))
  // optional permissions, ids are shown without them
  const optional = <T>(path: string) => cf.rest<T>(`accounts/${id}/${path}`).catch((e) => (denied(e) || log(e), null))

  const [subs, invoices, scripts, dos, kvs, d1s, r2, queues, containers, domains, pages] = await Promise.all([
    get<any[]>('subscriptions'),
    get<any[]>('billing/history?per_page=24', false),
    get<any[]>('workers/scripts'),
    get<any[]>('workers/durable_objects/namespaces?per_page=1000'),
    optional<any[]>('storage/kv/namespaces?per_page=100'),
    optional<any[]>('d1/database?per_page=100'),
    optional<any>('r2/buckets?per_page=1000'),
    optional<any[]>('queues'),
    optional<any[]>('containers/applications'),
    optional<any[]>('registrar/domains'),
    optional<any[]>('pages/projects'),
  ])

  const plans: Plan[] = (subs ?? [])
    .filter((s) => s.price > 0 || s.rate_plan.id.includes('workers'))
    .map((s) => ({ id: s.rate_plan.id, name: s.rate_plan.public_name, price: s.price ?? 0 }))
  const cycle = (subs ?? []).find((s) => s.rate_plan.id === 'workers_paid')
  await db
    .prepare(
      `INSERT INTO accounts (id, name, plans, cycle_start, cycle_end, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, plans = excluded.plans, cycle_start = excluded.cycle_start,
       cycle_end = excluded.cycle_end, updated_at = excluded.updated_at`,
    )
    .bind(
      id,
      account.name,
      JSON.stringify(plans),
      cycle?.current_period_start ?? null,
      cycle?.current_period_end ?? null,
      now,
    )
    .run()

  await upsertJson(
    db,
    `INSERT INTO invoices (account_id, id, date, amount)
     SELECT ?1, j.value->>0, j.value->>1, j.value->>2 FROM json_each(?2) j WHERE true
     ON CONFLICT (account_id, id) DO UPDATE SET amount = excluded.amount`,
    id,
    (invoices ?? []).filter((i) => i.amount != null).map((i) => [i.id, i.occurred_at.slice(0, 10), i.amount]),
  )

  const res: [string, string, string, object][] = [
    ...(scripts ?? []).map((s): [string, string, string, object] => [
      'worker',
      s.id,
      s.id,
      { modified: s.modified_on?.slice(0, 10) },
    ]),
    ...doResources(dos ?? []),
    ...(kvs ?? []).map((n): [string, string, string, object] => ['kv', n.id, n.title, {}]),
    ...(d1s ?? []).map((d): [string, string, string, object] => ['d1', d.uuid, d.name, { bytes: d.file_size ?? 0 }]),
    ...(r2?.buckets ?? []).map((b: any): [string, string, string, object] => [
      'r2',
      b.name,
      b.name,
      { created: b.creation_date?.slice(0, 10) },
    ]),
    ...(queues ?? []).map((q): [string, string, string, object] => ['queue', q.queue_id, q.queue_name, {}]),
    ...(containers ?? []).map((c): [string, string, string, object] => [
      'container',
      c.id,
      c.name,
      {
        vcpu: c.configuration?.vcpu,
        memory_mib: c.configuration?.memory_mib,
        instances: c.instances,
        max_instances: c.max_instances,
        do_ns: c.durable_objects?.namespace_id,
        created: c.created_at?.slice(0, 10),
      },
    ]),
    ...(domains ?? []).map((d): [string, string, string, object] => [
      'domain',
      d.name,
      d.name,
      { expires: d.expires_at?.slice(0, 10), auto_renew: d.auto_renew },
    ]),
    // Pages usage comes under names like pages-worker--16678553-production
    ...(pages ?? []).flatMap((p): [string, string, string, object][] =>
      (['production', 'preview'] as const)
        .filter((env) => p[`${env}_script_name`])
        .map((env) => [
          'pages',
          p[`${env}_script_name`],
          env === 'preview' ? `${p.name} (preview)` : p.name,
          { project: p.name, environment: env },
        ]),
    ),
  ]
  await upsertJson(
    db,
    `INSERT INTO resources (account_id, kind, id, name, meta, first_seen, last_seen)
     SELECT ?1, j.value->>0, j.value->>1, j.value->>2, j.value->>3, ?3, ?3 FROM json_each(?2) j WHERE true
     ON CONFLICT (account_id, kind, id) DO UPDATE SET name = excluded.name, meta = excluded.meta, last_seen = excluded.last_seen`,
    id,
    res.map(([kind, rid, name, meta]) => [kind, rid, name, JSON.stringify(meta)]),
    now,
  )
  return plans
}

function doResources(dos: { id: string; script: string; class: string }[]) {
  const count = new Map<string, number>()
  for (const n of dos) count.set(`${n.script}/${n.class}`, (count.get(`${n.script}/${n.class}`) ?? 0) + 1)
  return dos.map((n): [string, string, string, object] => {
    const base = `${n.script}/${n.class}`
    return [
      'do',
      n.id,
      count.get(base)! > 1 ? `${base}#${n.id.slice(0, 6)}` : base,
      { script: n.script, class: n.class },
    ]
  })
}

// The audit log has the name of these when they are created. Workers and buckets use the name as the id.
const LOGGED = [
  { kind: 'container', query: 'resource_product=containers&resource_type=applications', id: 'id', name: 'name' },
  { kind: 'd1', query: 'resource_product=d1&resource_type=database', id: 'uuid', name: 'name' },
  { kind: 'kv', query: 'resource_product=storage&resource_type=kv.namespaces', id: 'id', name: 'title' },
]

// Runs every hour and keeps the names of resources that are created and deleted between two syncs.
export async function saveNew(env: Env, now: number) {
  const db = env.DB
  const cf = new CF(env.CF_API_TOKEN)
  const until = (await kvGet<Record<string, string>>(db, 'audit_until')) ?? {}
  const { results } = await db.prepare('SELECT id FROM accounts').all<{ id: string }>()
  const save = async (id: string) => {
    // entries can arrive late, so go over the last 2 hours again
    const since = new Date(until[id] ? Date.parse(until[id]) - DAY / 12 : now - BACKFILL_DAYS * DAY)
    const minute = (t: string) => `${t.slice(0, 16).replace('T', ' ')} UTC`
    const [dos, ...logs] = await Promise.all([
      cf.rest<any[]>(`accounts/${id}/workers/durable_objects/namespaces?per_page=1000`),
      ...LOGGED.map((l) =>
        cf.auditLog(id, since, new Date(now), `${l.query}&action_type=create&action_type=delete&action_result=success`),
      ),
    ])
    const created: unknown[][] = doResources(dos).map(([kind, rid, name, meta]) => [
      kind,
      rid,
      name,
      JSON.stringify(meta),
      iso(new Date(now)),
    ])
    const deleted: unknown[][] = []
    LOGGED.forEach((l, i) => {
      for (const { action, resource } of logs[i]) {
        const { [l.id]: rid, [l.name]: name } = resource.response ?? {}
        if (action.type === 'delete' && resource.id) deleted.push([l.kind, resource.id, minute(action.time)])
        if (action.type === 'create' && rid && name)
          created.push([
            l.kind,
            rid,
            name,
            JSON.stringify({ created: minute(action.time) }),
            iso(new Date(action.time)),
          ])
      }
    })
    await upsertJson(
      db,
      `INSERT INTO resources (account_id, kind, id, name, meta, first_seen, last_seen)
         SELECT ?1, j.value->>0, j.value->>1, j.value->>2, j.value->>3, j.value->>4, j.value->>4
         FROM json_each(?2) j WHERE true ON CONFLICT DO NOTHING`,
      id,
      created,
    )
    await upsertJson(
      db,
      `UPDATE resources SET meta = json_set(meta, '$.deleted', j.value->>2) FROM json_each(?2) j
         WHERE account_id = ?1 AND kind = j.value->>0 AND resources.id = j.value->>1`,
      id,
      deleted,
    )
    until[id] = iso(new Date(now))
  }
  // an account that fails starts from the same time in the next hour
  await Promise.all(results.map(({ id }) => save(id).catch((e) => console.error('saveNew', id, e))))
  await kvPut(db, 'audit_until', until)
  // alerts that opened before the name was known
  await db
    .prepare(
      `UPDATE incidents SET title = replace(title, resource, r.name), body = replace(body, resource, r.name)
       FROM resources r WHERE r.account_id = incidents.account_id AND r.kind = incidents.kind
       AND r.id = incidents.resource AND r.name != r.id AND instr(title || body, resource)`,
    )
    .run()
}

// json_each because D1 allows 100 bound parameters per statement
async function upsertJson(db: D1Database, sql: string, accountId: string, rows: unknown[][], extra?: string) {
  const stmts = []
  for (let i = 0; i < rows.length; i += 3000) {
    const s = db.prepare(sql)
    const chunk = JSON.stringify(rows.slice(i, i + 3000))
    stmts.push(extra === undefined ? s.bind(accountId, chunk) : s.bind(accountId, chunk, extra))
  }
  if (stmts.length) await db.batch(stmts)
}

const LEVEL_DATASETS = new Set([
  'durableObjectsSqlStorageGroups',
  'kvStorageAdaptiveGroups',
  'd1StorageAdaptiveGroups',
  'r2StorageAdaptiveGroups',
  'containersMetricsAdaptiveGroups',
])

export type HourRow = { hour: string; kind: string; resource: string; metric: string; value: number }

// Same mappings as collect(), per hour. Errors are returned, not thrown.
export async function hourlyUsage(
  cf: CF,
  accountId: string,
  since: Date,
  until: Date,
  opts: { wfp: boolean; datasets?: string[]; chunkHours?: number },
) {
  const rows: HourRow[] = []
  const errors: string[] = []
  const emit: Emit = (hour, kind, resource, metric, value) => {
    if (value && Number.isFinite(value))
      rows.push({ hour, kind, resource: resource || '(account-wide)', metric, value })
  }
  const specs = SPECS.filter((s) =>
    opts.datasets ? opts.datasets.includes(s.dataset) : !LEVEL_DATASETS.has(s.dataset),
  )
  const step = (opts.chunkHours ?? 48) * 3_600_000
  const jobs: Promise<void>[] = []
  const oldestShort = Date.now() - 30 * DAY
  for (const spec of specs)
    for (
      let t = spec.short ? Math.max(since.getTime(), oldestShort) : since.getTime();
      t < until.getTime();
      t += step
    ) {
      const end = new Date(Math.min(t + step, until.getTime()))
      jobs.push(
        cf
          .groups(accountId, new Date(t), end, spec.dataset, spec.dims.replace(/\bdate\b/, 'datetimeHour'), spec.sel)
          .then(
            (rs) => rs.forEach((r) => spec.map({ ...r, date: r.datetimeHour }, emit, { wfp: opts.wfp })),
            (e) => void errors.push(`${spec.dataset}: ${e instanceof Error ? e.message : e}`.slice(0, 200)),
          ),
      )
    }
  await Promise.all(jobs)
  return { rows, errors }
}
