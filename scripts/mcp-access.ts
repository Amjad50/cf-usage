// Creates the Access application that bypasses sign-in on MACHINE_PATHS.
//
// ACCESS_API_TOKEN=... bun scripts/mcp-access.ts <hostname>
// The token needs "Access: Apps and Policies Edit". Set CLOUDFLARE_ACCOUNT_ID if it has more than one account.
import { MACHINE_PATHS } from '../src/server/auth'

const host = process.argv[2]
const token = process.env.ACCESS_API_TOKEN
if (!host || host.includes('/')) throw new Error('Usage: bun scripts/mcp-access.ts <dashboard hostname>')
if (!token) throw new Error('Set ACCESS_API_TOKEN (Access: Apps and Policies Edit).')

const paths = MACHINE_PATHS.map((p) => (p.endsWith('/') ? `${p}*` : p))
for (const p of paths)
  if (p === '/' || p === '/*' || p.startsWith('/authorize')) throw new Error(`Refusing to bypass "${p}".`)

async function cf<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const json = (await res.json()) as { success: boolean; result: T; errors: unknown }
  if (!json.success) throw new Error(`${method} ${path}: ${JSON.stringify(json.errors)}`)
  return json.result
}

type App = { id: string; name: string; domain?: string; policies?: { decision: string }[] }
let account = process.env.CLOUDFLARE_ACCOUNT_ID
if (!account) {
  const accounts = await cf<{ id: string; name: string }[]>('')
  if (accounts.length !== 1)
    throw new Error(
      `Set CLOUDFLARE_ACCOUNT_ID. The token sees:\n${accounts.map((a) => `  ${a.id}  ${a.name}`).join('\n')}`,
    )
  account = accounts[0].id
}

const domain = `${host}${paths[0]}`
const live = (await cf<App[]>(`/${account}/access/apps?per_page=100`)).find((a) => a.domain === domain)
if (live && live.policies?.some((p) => p.decision !== 'bypass'))
  throw new Error(`"${live.name}" already covers ${domain} with other policies. Change it in the Cloudflare dashboard.`)

const app = {
  name: `${host}: MCP`,
  type: 'self_hosted',
  domain,
  destinations: paths.map((p) => ({ type: 'public', uri: `${host}${p}` })),
  app_launcher_visible: false,
  policies: [{ name: 'Verified by the Worker', decision: 'bypass', precedence: 1, include: [{ everyone: {} }] }],
}
if (live)
  await cf(`/${account}/access/apps/${live.id}`, 'PUT', { ...live, ...app, name: live.name, policies: live.policies })
else await cf(`/${account}/access/apps`, 'POST', app)
console.log(
  `${live ? 'Updated' : 'Created'}: no Access sign-in on\n${paths.map((p) => `  https://${host}${p}`).join('\n')}`,
)
