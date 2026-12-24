// Workers allow 6 simultaneous outgoing connections.

const API = 'https://api.cloudflare.com/client/v4'
const MAX_IN_FLIGHT = 6

type Json = any

export class CF {
  private inFlight = 0
  private waiting: (() => void)[] = []

  constructor(private token: string) {}

  private async slot() {
    if (this.inFlight >= MAX_IN_FLIGHT) await new Promise<void>((r) => this.waiting.push(r))
    this.inFlight++
  }

  private release() {
    this.inFlight--
    this.waiting.shift()?.()
  }

  async call(path: string, body?: unknown): Promise<Json> {
    await this.slot()
    try {
      const res = await fetch(`${API}/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await res.text()
      try {
        return JSON.parse(text)
      } catch {
        return { success: false, errors: [{ message: `HTTP ${res.status}: ${text.slice(0, 200)}` }] }
      }
    } finally {
      this.release()
    }
  }

  async rest<T = Json>(path: string, allPages = true): Promise<T> {
    const out: Json[] = []
    for (let page = 1; ; page++) {
      const sep = path.includes('?') ? '&' : '?'
      const d = await this.call(page === 1 ? path : `${path}${sep}page=${page}`)
      if (!d.success) throw new CFError(path.split('?')[0], d.errors)
      if (!Array.isArray(d.result)) return d.result
      out.push(...d.result)
      // D1 only gives a total
      const { total_pages, total_count = 0, per_page } = d.result_info ?? {}
      const pages = total_pages ?? (per_page ? Math.ceil(total_count / per_page) : 1)
      if (!allPages || page >= pages) return out as T
    }
  }

  // `query` holds the filters, see https://developers.cloudflare.com/api/resources/accounts/subresources/logs/subresources/audit/
  async auditLog(accountId: string, since: Date, until: Date, query: string): Promise<Json[]> {
    const out: Json[] = []
    const range = `since=${since.toISOString()}&before=${until.toISOString()}&limit=1000`
    for (let cursor = ''; ;) {
      const d = await this.call(`accounts/${accountId}/logs/audit?${range}&${query}${cursor}`)
      if (!d.success) throw new CFError('logs/audit', d.errors)
      out.push(...d.result)
      if (!d.result_info?.cursor || !d.result.length) return out
      cursor = `&cursor=${encodeURIComponent(d.result_info.cursor)}`
    }
  }

  async groups(accountId: string, since: Date, until: Date, dataset: string, dims: string, sel: string, filter = '') {
    const query = `query($a:string!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){
      x:${dataset}(limit:10000,filter:{datetime_geq:$s,datetime_lt:$u${filter}}){dimensions{${dims}} ${sel}}}}}`
    const d = await this.call('graphql', {
      query,
      variables: { a: accountId, s: since.toISOString(), u: until.toISOString() },
    })
    if (d.errors?.length) throw new CFError(dataset, d.errors)
    const groups: Json[] = d.data.viewer.accounts[0].x
    if (groups.length >= 10000) throw new Error(`${dataset}: 10000-row limit hit, shorten the chunk`)
    return groups.map((g) => {
      const row: Record<string, Json> = { ...g.dimensions }
      for (const [k, v] of Object.entries(g.sum ?? {})) row[k] = v
      for (const [k, v] of Object.entries(g.max ?? {})) row[`max_${k}`] = v
      if (typeof g.count === 'number') row.count = g.count
      return row
    })
  }

  // $a, $s and $u are account, since and until; returns the rows of alias x
  async query(accountId: string, since: Date, until: Date, selection: string): Promise<Json[]> {
    const d = await this.call('graphql', {
      query: `query($a:string!,$s:Time!,$u:Time!){viewer{accounts(filter:{accountTag:$a}){${selection}}}}`,
      variables: { a: accountId, s: since.toISOString(), u: until.toISOString() },
    })
    if (d.errors?.length) throw new CFError('graphql', d.errors)
    return d.data.viewer.accounts[0].x
  }

  async logGroupsAll(accountId: string, hours: number) {
    const to = Date.now()
    const d = await this.call(`accounts/${accountId}/workers/observability/telemetry/query`, {
      queryId: 'cf-usage-routes',
      view: 'calculations',
      timeframe: { from: to - hours * 3_600_000, to },
      parameters: {
        calculations: [
          { operator: 'count', alias: 'events' },
          { operator: 'sum', key: '$workers.cpuTimeMs', keyType: 'number', alias: 'cpu_ms' },
        ],
        groupBys: [
          { type: 'string', value: '$metadata.service' },
          { type: 'string', value: '$metadata.trigger' },
        ],
        limit: 200,
      },
    })
    if (!d.success) throw new CFError('logs', d.errors)
    const rows = new Map<string, { service: string; group: string; events: number; cpu_ms: number }>()
    for (const calc of d.result.calculations)
      for (const a of calc.aggregates) {
        const service = String(a.groups?.[0]?.value)
        const group = String(a.groups?.[1]?.value)
        const k = `${service}|${group}`
        const r = rows.get(k) ?? { service, group, events: 0, cpu_ms: 0 }
        r[calc.alias as 'events' | 'cpu_ms'] = Math.round(a.value * 10) / 10
        rows.set(k, r)
      }
    return [...rows.values()].map((r) => ({
      ...r,
      avg_cpu_ms: r.events ? Math.round((r.cpu_ms / r.events) * 10) / 10 : 0,
    }))
  }

  async logGroups(accountId: string, service: string, hours: number, groupBy: string) {
    const to = Date.now()
    const d = await this.call(`accounts/${accountId}/workers/observability/telemetry/query`, {
      queryId: 'cf-usage-groups',
      view: 'calculations',
      timeframe: { from: to - hours * 3_600_000, to },
      parameters: {
        filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: service }],
        calculations: [
          { operator: 'count', alias: 'events' },
          { operator: 'sum', key: '$workers.cpuTimeMs', keyType: 'number', alias: 'cpu_ms' },
        ],
        groupBys: [{ type: 'string', value: groupBy }],
        limit: 50,
      },
    })
    if (!d.success) throw new CFError('logs', d.errors)
    const rows = new Map<string, { group: string; events: number; cpu_ms: number }>()
    for (const calc of d.result.calculations)
      for (const a of calc.aggregates) {
        const g = String(a.groups?.[0]?.value)
        const r = rows.get(g) ?? { group: g, events: 0, cpu_ms: 0 }
        r[calc.alias as 'events' | 'cpu_ms'] = Math.round(a.value * 10) / 10
        rows.set(g, r)
      }
    return [...rows.values()]
      .map((r) => ({ ...r, avg_cpu_ms: r.events ? Math.round((r.cpu_ms / r.events) * 10) / 10 : 0 }))
      .sort((a, b) => b.cpu_ms - a.cpu_ms)
  }

  async logEvents(accountId: string, since: Date, until: Date) {
    const d = await this.call(`accounts/${accountId}/workers/observability/telemetry/query`, {
      queryId: 'cf-usage',
      view: 'calculations',
      timeframe: { from: since.getTime(), to: until.getTime() },
      parameters: {
        calculations: [{ operator: 'count', alias: 'n' }],
        groupBys: [{ type: 'string', value: '$metadata.service' }],
        limit: 1000,
      },
    })
    if (!d.success) throw new CFError('logs', d.errors)
    return (d.result.calculations[0]?.aggregates ?? []).map((a: Json) => ({
      service: String(a.groups[0].value),
      events: Number(a.value),
    }))
  }
}

const errText = (errors: Json) =>
  (errors ?? []).map((e: Json) => e.message ?? JSON.stringify(e)).join('; ') || 'unknown error'

class CFError extends Error {
  readonly codes: unknown[]
  constructor(what: string, errors: Json) {
    super(`${what}: ${errText(errors)}`)
    this.codes = (errors ?? []).map((e: Json) => e.code ?? e.extensions?.code)
  }
}

export const denied = (e: unknown) =>
  e instanceof CFError && e.codes.some((c) => c === 10000 || c === 9109 || c === 'authz')
