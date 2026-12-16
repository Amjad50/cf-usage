// Shown until Access is set up. Anyone can load it, so no account names here.
import { PERMISSIONS, tokenUrl } from '~/lib/permissions'
import { findAccess } from './access'
import { escapeHtml } from './guard'
import { page } from './html'
import { checkToken, type TokenCheck } from './token'

const MEMO_MS = 10_000
let memo: { at: number; token: TokenCheck } | undefined

export async function setupPage(request: Request, env: Env) {
  const { hostname } = new URL(request.url)
  const wantsHtml = request.method === 'GET' && request.headers.get('Accept')?.includes('text/html')
  if (!wantsHtml) return new Response('Sign in through Cloudflare Access.', { status: 403 })

  if (!memo || Date.now() - memo.at > MEMO_MS) memo = { at: Date.now(), token: await checkToken(env.CF_API_TOKEN) }
  const { token } = memo
  const access = await findAccess(env, hostname)
  const missing = PERMISSIONS.filter((p) => p.required && token.accounts.some((a) => a.missing.includes(p.id)))
  const tokenOk = !token.error && !missing.length
  const worker = hostname.endsWith('.workers.dev') ? hostname.split('.')[0] : null
  const workerUrl = `https://dash.cloudflare.com/?to=/:account/${worker ? `workers/services/view/${worker}/production` : 'workers-and-pages'}`

  const step = (done: boolean, title: string, body: string) =>
    `<h2>${done ? '<b class="ok">Done</b>' : '<b class="todo">To do</b>'} ${title}</h2>${body}`
  return page(
    'Set up Cloudflare usage',
    `<style>h2{font-size:15px;margin:22px 0 4px}h2 b{font-size:12px;padding:2px 8px;border-radius:99px;margin-right:4px;color:#fff}
pre{font-size:12.5px;white-space:pre-wrap;word-break:break-word;border:1px solid #8a96a3;border-radius:8px;padding:10px;margin:8px 0}.ok{background:#15803d}.todo{background:#b45309}a{color:inherit}ol{margin:6px 0;padding-left:20px}li{margin:3px 0}</style>
<h1>Set up Cloudflare usage</h1>
<p class="muted">The dashboard stays closed until both steps are done.</p>
${step(
  tokenOk,
  'A read-only API token',
  tokenOk
    ? `<p class="muted">It reads ${token.accounts.length} ${token.accounts.length === 1 ? 'account' : 'accounts'}.</p>`
    : `<p class="muted">${
        token.error ?? `The token lacks: ${missing.map((p) => `${escapeHtml(p.name)} Read`).join(', ')}.`
      }</p><ol class="muted"><li><a href="${escapeHtml(tokenUrl())}" target="_blank">Create the token</a> (the permissions are filled in).</li>
<li>Open <a href="${workerUrl}" target="_blank">this Worker</a>, then Settings, Variables and Secrets, and save it as the secret <code>CF_API_TOKEN</code>.</li></ol>`,
)}
${step(
  !!access,
  'Sign-in with Cloudflare Access',
  access
    ? '<p class="muted">Access is on. Reload to sign in.</p>'
    : `<p class="muted">This app has no login of its own. From a clone of the repo, run:</p>
<pre>ACCESS_API_TOKEN=... bun scripts/access.ts ${escapeHtml(hostname)} you@example.com</pre>
<p class="muted">The <a href="https://github.com/Amjad50/cf-usage#sign-in" target="_blank">README</a> has a link that creates the token.</p>`,
)}
<form method="GET" action="/"><button class="go">Check again</button></form>`,
    403,
    true,
  )
}
