// Queried live and cached per isolate, a page view is about 20 analytics queries.

import { env } from 'cloudflare:workers'
import { CF } from './cf'

const DAY = 86_400_000
const DAYS = 7
const CACHE_MS = 5 * 60_000

export type Hotspots = Awaited<ReturnType<typeof fetchHotspots>>
type Names = (account: string, kind: string, id: string) => string
type Code = (account: string, kind: string, id: string) => string | null

let cache: { at: number; data: Hotspots } | undefined

export async function hotspots(accounts: { id: string; name: string }[], names: Names, code: Code) {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data
  const data = await fetchHotspots(accounts, names, code)
  cache = { at: Date.now(), data }
  return data
}

async function fetchHotspots(accounts: { id: string; name: string }[], names: Names, code: Code) {
  const cf = new CF(env.CF_API_TOKEN)
  const until = new Date()
  const since = new Date(until.getTime() - DAYS * DAY)
  const errors: string[] = []
  const q = <T>(account: { name: string }, p: Promise<T[]>) =>
    p.catch((e) => (errors.push(`${account.name}: ${e instanceof Error ? e.message : e}`.slice(0, 300)), [] as T[]))
  const top = (dataset: string, dims: string, sel: string, order: string, limit = 50) =>
    `x:${dataset}(limit:${limit},filter:{datetime_geq:$s,datetime_lt:$u},orderBy:[${order}]){dimensions{${dims}} ${sel}}`

  const perAccount = await Promise.all(
    accounts.map(async (a) => {
      const gql = (sel: string) => q(a, cf.query(a.id, since, until, sel))
      const [d1, doRead, doAwake, r2, kv, routes] = await Promise.all([
        gql(
          top(
            'd1QueriesAdaptiveGroups',
            'databaseId query',
            'count sum{rowsRead rowsReturned rowsWritten queryDurationMs}',
            'sum_rowsRead_DESC',
          ),
        ),
        gql(
          top(
            'durableObjectsPeriodicGroups',
            'namespaceId objectId name',
            'sum{rowsRead rowsWritten activeTime}',
            'sum_rowsRead_DESC',
            25,
          ),
        ),
        gql(
          top(
            'durableObjectsPeriodicGroups',
            'namespaceId objectId name',
            'sum{rowsRead rowsWritten activeTime}',
            'sum_activeTime_DESC',
            25,
          ),
        ),
        gql(
          top(
            'r2OperationsAdaptiveGroups',
            'bucketName objectName actionType',
            'sum{requests}',
            'sum_requests_DESC',
            30,
          ),
        ),
        gql(
          top('kvOperationsAdaptiveGroups', 'namespaceId actionType result', 'sum{requests}', 'sum_requests_DESC', 40),
        ),
        q(a, cf.logGroupsAll(a.id, 72)),
      ])
      return { a, d1, doRead, doAwake, r2, kv, routes }
    }),
  )

  const all = <T>(pick: (x: (typeof perAccount)[number]) => T[]) => perAccount.flatMap(pick)

  const d1 = all(({ a, d1 }) =>
    d1.map((r: any) => ({
      account: a.id,
      accountName: a.name,
      databaseId: r.dimensions.databaseId as string,
      database: names(a.id, 'd1', r.dimensions.databaseId),
      code: code(a.id, 'd1', r.dimensions.databaseId),
      query: String(r.dimensions.query ?? ''),
      calls: r.count as number,
      rowsRead: r.sum.rowsRead as number,
      rowsReturned: r.sum.rowsReturned as number,
      rowsWritten: r.sum.rowsWritten as number,
      ms: r.sum.queryDurationMs as number,
    })),
  )
    .sort((x, y) => y.rowsRead - x.rowsRead)
    .slice(0, 100)

  const doKey = (a: string, r: any) => `${a}|${r.dimensions.namespaceId}|${r.dimensions.objectId}`
  const doSeen = new Map<string, any>()
  for (const { a, doRead, doAwake } of perAccount)
    for (const r of [...doRead, ...doAwake]) doSeen.set(doKey(a.id, r), { a, r })
  const objects = [...doSeen.values()].map(({ a, r }) => ({
    account: a.id,
    accountName: a.name,
    namespaceId: r.dimensions.namespaceId as string,
    namespace: names(a.id, 'do', r.dimensions.namespaceId),
    code: code(a.id, 'do', r.dimensions.namespaceId),
    object: (r.dimensions.name as string) || `${String(r.dimensions.objectId).slice(0, 12)}…`,
    rowsRead: r.sum.rowsRead as number,
    rowsWritten: r.sum.rowsWritten as number,
    awakeHours: r.sum.activeTime / 3.6e9,
  }))

  const r2 = all(({ a, r2 }) =>
    r2.map((r: any) => ({
      account: a.id,
      accountName: a.name,
      bucket: r.dimensions.bucketName as string,
      object: String(r.dimensions.objectName ?? ''),
      action: r.dimensions.actionType as string,
      requests: r.sum.requests as number,
    })),
  )
    .sort((x, y) => y.requests - x.requests)
    .slice(0, 60)

  const kvMap = new Map<
    string,
    {
      account: string
      accountName: string
      namespaceId: string
      namespace: string
      reads: number
      misses: number
      writes: number
      other: number
    }
  >()
  for (const { a, kv } of perAccount)
    for (const r of kv as any[]) {
      const k = `${a.id}|${r.dimensions.namespaceId}`
      const x = kvMap.get(k) ?? {
        account: a.id,
        accountName: a.name,
        namespaceId: r.dimensions.namespaceId,
        namespace: names(a.id, 'kv', r.dimensions.namespaceId),
        reads: 0,
        misses: 0,
        writes: 0,
        other: 0,
      }
      const n = r.sum.requests as number
      if (r.dimensions.actionType === 'read') {
        x.reads += n
        if (r.dimensions.result === 'not_found') x.misses += n
      } else if (r.dimensions.actionType === 'write') x.writes += n
      else x.other += n
      kvMap.set(k, x)
    }

  const routes = all(({ a, routes }) =>
    routes.map((r) => ({
      account: a.id,
      accountName: a.name,
      worker: r.service,
      code: code(a.id, 'worker', r.service),
      route: r.group,
      calls: r.events,
      cpuMs: r.cpu_ms,
      cpuPerCall: r.avg_cpu_ms,
    })),
  )
    .sort((x, y) => y.cpuMs - x.cpuMs)
    .slice(0, 100)

  return {
    days: DAYS,
    fetchedAt: until.toISOString(),
    errors,
    d1,
    routes,
    objects: objects.sort((x, y) => y.rowsRead - x.rowsRead),
    r2,
    kv: [...kvMap.values()].sort((x, y) => y.reads + y.writes - (x.reads + x.writes)),
  }
}
