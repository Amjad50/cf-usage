// Pages needs the project name, its usage comes under an internal script name.

const e = encodeURIComponent

export function dashUrl(account: string, kind: string, id: string, meta?: Record<string, unknown> | null): string {
  const a = `https://dash.cloudflare.com/${account}`
  switch (kind) {
    case 'worker':
      return `${a}/workers/services/view/${e(id)}/production`
    case 'd1':
      return `${a}/workers/d1/databases/${e(id)}`
    case 'r2':
      return `${a}/r2/default/buckets/${e(id)}`
    case 'kv':
      return `${a}/workers/kv/namespaces/${e(id)}`
    case 'do':
      return `${a}/workers/durable-objects/view/${e(id)}/overview`
    case 'container':
      return `${a}/workers/containers/applications/${e(id)}`
    case 'queue':
      return `${a}/workers/queues/${e(id)}/metrics`
    case 'workflow':
      return `${a}/workers/workflows/${e(id)}/metrics`
    case 'pages':
      return meta?.project
        ? `${a}/pages/view/${e(String(meta.project))}/analytics/production`
        : `${a}/workers-and-pages`
    case 'ai':
      return `${a}/ai/workers-ai`
    case 'email':
      return `${a}/email-service/sending`
    default:
      return `${a}/workers-and-pages`
  }
}
