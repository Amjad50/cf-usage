// Finds the Access application that protects this hostname through the API, so there is nothing to configure.
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { CF } from './cf'
import { kvGet, kvPut } from './settings'

type App = {
  aud: string
  destinations?: { type: string; uri?: string; worker_id?: string }[]
  policies?: { decision: string }[]
}
export type AccessConfig = { host: string; account: string; script: string; team: string; auds: string[] }

// strangers can trigger this lookup, so limit it
const RETRY_MS = 10_000

async function whereAmI(cf: CF, host: string) {
  const accounts = await cf.rest<{ id: string }[]>('accounts?per_page=50')
  const found = await Promise.all(
    accounts.map(async ({ id }) => {
      if (host.endsWith('.workers.dev')) {
        const { subdomain } = await cf.rest<{ subdomain: string }>(`accounts/${id}/workers/subdomain`)
        const [script, ...rest] = host.split('.')
        return rest.join('.') === `${subdomain}.workers.dev` ? { id, script } : null
      }
      const [d] = await cf.rest<{ service: string }[]>(
        `accounts/${id}/workers/domains?hostname=${encodeURIComponent(host)}`,
      )
      return d ? { id, script: d.service } : null
    }),
  ).catch(() => [])
  return found.find(Boolean) ?? null
}

async function find(token: string, host: string): Promise<AccessConfig | null> {
  const cf = new CF(token)
  const me = await whereAmI(cf, host)
  if (!me) return null
  const [org, apps, scripts] = await Promise.all([
    cf.rest<{ auth_domain: string }>(`accounts/${me.id}/access/organizations`),
    cf.rest<App[]>(`accounts/${me.id}/access/apps?per_page=100`),
    cf.rest<{ id: string; tag: string }[]>(`accounts/${me.id}/workers/scripts`),
  ])
  const tag = scripts.find((s) => s.id === me.script)?.tag
  const auds = apps
    .filter(
      (a) =>
        a.policies?.some((p) => p.decision === 'allow') &&
        a.destinations?.some(
          (d) => d.uri === host || d.type === 'all_workers' || (d.type === 'worker' && d.worker_id === tag),
        ),
    )
    .map((a) => a.aud)
  return auds.length ? { host, account: me.id, script: me.script, team: org.auth_domain, auds } : null
}

let memo: AccessConfig | null = null
let last: { host: string; at: number; config: AccessConfig | null } | null = null

export async function findAccess(env: Env, host: string) {
  if (last?.host === host && Date.now() - last.at < RETRY_MS) return last.config
  const config = env.CF_API_TOKEN ? await find(env.CF_API_TOKEN, host).catch(() => null) : null
  last = { host, at: Date.now(), config }
  if (config) {
    memo = config
    await kvPut(env.DB, `access:${host}`, config)
  }
  return config
}

async function accessConfig(env: Env, host: string) {
  if (memo?.host !== host) memo = await kvGet<AccessConfig>(env.DB, `access:${host}`)
  return memo ?? findAccess(env, host)
}

const jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

async function verify(token: string, c: AccessConfig) {
  const issuer = `https://${c.team}`
  if (!jwks.has(issuer)) jwks.set(issuer, createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`)))
  try {
    const { payload } = await jwtVerify(token, jwks.get(issuer)!, { issuer, audience: c.auds })
    return typeof payload.email === 'string' ? payload.email : null
  } catch {
    return null
  }
}

export async function accessUser(request: Request, env: Env): Promise<string | null> {
  if (import.meta.env.DEV) return 'local-dev'
  const token =
    request.headers.get('Cf-Access-Jwt-Assertion') ??
    /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(request.headers.get('Cookie') ?? '')?.[1]
  if (!token) return null
  const { hostname } = new URL(request.url)
  const config = await accessConfig(env, hostname)
  const email = config && (await verify(token, config))
  if (email) return email
  // the application may have been replaced
  const now = await findAccess(env, hostname)
  return now && verify(token, now)
}
