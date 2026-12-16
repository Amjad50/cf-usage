import { PERMISSIONS } from '~/lib/permissions'
import { CF, denied } from './cf'

export type TokenCheck = {
  error: string | null
  accounts: { id: string; name: string; missing: string[] }[]
}

const PROBES: Record<string, (cf: CF, account: string) => Promise<unknown>> = {
  settings: async () => {}, // listing the accounts already proved it
  analytics: (cf, a) =>
    cf.query(
      a,
      new Date(Date.now() - 3_600_000),
      new Date(),
      'x: workersInvocationsAdaptive(limit: 1, filter: {datetime_geq: $s, datetime_lt: $u}) { sum { requests } }',
    ),
  billing: (cf, a) => cf.rest(`accounts/${a}/subscriptions`),
  scripts: (cf, a) => cf.rest(`accounts/${a}/workers/subdomain`),
  access_apps: (cf, a) => cf.rest(`accounts/${a}/access/apps?per_page=1`, false),
  access_org: (cf, a) => cf.rest(`accounts/${a}/access/organizations`),
  kv: (cf, a) => cf.rest(`accounts/${a}/storage/kv/namespaces?per_page=10`, false),
  d1: (cf, a) => cf.rest(`accounts/${a}/d1/database?per_page=10`, false),
  r2: (cf, a) => cf.rest(`accounts/${a}/r2/buckets?per_page=10`, false),
  queues: (cf, a) => cf.rest(`accounts/${a}/queues`, false),
  pages: (cf, a) => cf.rest(`accounts/${a}/pages/projects`, false),
  containers: (cf, a) => cf.rest(`accounts/${a}/containers/applications`, false),
  logs: (cf, a) => cf.logEvents(a, new Date(Date.now() - 3_600_000), new Date()),
  domains: (cf, a) => cf.rest(`accounts/${a}/registrar/domains`, false),
}

export async function checkToken(token: string | undefined): Promise<TokenCheck> {
  if (!token) return { error: 'No API token yet.', accounts: [] }
  const cf = new CF(token)
  let all: { id: string; name: string }[]
  try {
    all = await cf.rest('accounts?per_page=50')
  } catch {
    return { error: 'Cloudflare refused the API token.', accounts: [] }
  }
  if (!all.length) return { error: 'The API token can read no account.', accounts: [] }
  const accounts = await Promise.all(
    all.map(async ({ id, name }) => {
      // products that aren't enabled fail too, only count "permission denied"
      const has = await Promise.all(
        PERMISSIONS.map((p) =>
          PROBES[p.id](cf, id).then(
            () => true,
            (e) => !denied(e),
          ),
        ),
      )
      return { id, name, missing: PERMISSIONS.filter((_, i) => !has[i]).map((p) => p.id) }
    }),
  )
  return { error: null, accounts }
}
