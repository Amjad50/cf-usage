// `key` is the name used in token template links, see
// https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/

export type Permission = {
  id: string
  // without the trailing "Read"
  name: string
  key?: string
  required: boolean
  use: string
}

export const PERMISSIONS: Permission[] = [
  { id: 'settings', name: 'Account Settings', key: 'account_settings', required: true, use: 'List your accounts' },
  {
    id: 'analytics',
    name: 'Account Analytics',
    key: 'account_analytics',
    required: true,
    use: 'Usage of every product',
  },
  {
    id: 'billing',
    name: 'Billing',
    key: 'billing',
    required: true,
    use: 'Plans, billing cycle, invoices, billed usage',
  },
  {
    id: 'scripts',
    name: 'Workers Scripts',
    key: 'workers_scripts',
    required: true,
    use: 'Names of Workers and Durable Objects; which account this dashboard runs in',
  },
  {
    id: 'access_apps',
    name: 'Access: Apps and Policies',
    key: 'access',
    required: true,
    use: 'Find the Access application that protects this dashboard',
  },
  {
    id: 'access_org',
    name: 'Access: Organizations, Identity Providers, and Groups',
    key: 'access_acct',
    required: true,
    use: 'Your Access team name, to verify sign-ins',
  },
  { id: 'kv', name: 'Workers KV Storage', key: 'workers_kv_storage', required: false, use: 'KV namespace names' },
  { id: 'd1', name: 'D1', key: 'd1', required: false, use: 'D1 database names' },
  { id: 'r2', name: 'Workers R2 Storage', key: 'workers_r2', required: false, use: 'Buckets nobody uses' },
  { id: 'queues', name: 'Queues', key: 'queues', required: false, use: 'Queue names' },
  { id: 'pages', name: 'Cloudflare Pages', key: 'page', required: false, use: 'Pages project names' },
  { id: 'containers', name: 'Containers', key: 'containers', required: false, use: 'Container names and sizes' },
  {
    id: 'logs',
    name: 'Workers Observability',
    key: 'workers_observability',
    required: false,
    use: 'CPU per route, on Hotspots and Worker pages',
  },
  { id: 'domains', name: 'Registrar Domains', required: false, use: 'Domain renewal dates' },
]

export const tokenUrl = () =>
  `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({
    permissionGroupKeys: JSON.stringify(PERMISSIONS.filter((p) => p.key).map((p) => ({ key: p.key, type: 'read' }))),
    accountId: '*',
    zoneId: 'all',
    name: 'cf-usage (read only)',
  })}`
