import type { AuthRequest, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { accessUser } from './access'
import { escapeHtml, isAllowedRedirectUri } from './guard'
import { page } from './html'

// These bypass Access (scripts/mcp-access.ts). The OAuth provider checks the first four, the rest has no data.
export const MACHINE_PATHS = ['/mcp', '/token', '/register', '/.well-known/', '/pwa/', '/sw.js']
export const isMachinePath = (path: string) =>
  MACHINE_PATHS.some((p) => path === p || (p.endsWith('/') && path.startsWith(p)))

export async function authorize(request: Request, env: Env & { OAUTH_PROVIDER: OAuthHelpers }) {
  const email = await accessUser(request, env)
  if (!email) return page('Sign in first', '<h1>Sign in with Cloudflare Access first</h1>', 401)

  if (request.method === 'GET') {
    let oauthReq: AuthRequest
    try {
      oauthReq = await env.OAUTH_PROVIDER.parseAuthRequest(request)
    } catch (e) {
      return page('Invalid request', `<h1>Invalid request</h1><p class="muted">${escapeHtml(String(e))}</p>`, 400)
    }
    if (!isAllowedRedirectUri(oauthReq.redirectUri))
      return page('Not allowed', '<h1>Only Claude, ChatGPT and local apps can connect</h1>', 403)
    const client = (await env.OAUTH_PROVIDER.describeConsent(oauthReq)).clientName || oauthReq.clientId
    const nonce = crypto.randomUUID()
    await env.OAUTH_KV.put(`consent:${nonce}`, JSON.stringify({ oauthReq, email, client }), { expirationTtl: 300 })
    return page(
      'Connect to Cloudflare usage',
      `<h1>Connect ${escapeHtml(client)}?</h1>
<p class="muted">It will read the usage, bills and analytics of every Cloudflare account this dashboard reads, and write insights. It cannot change anything on Cloudflare.</p>
<dl><dt>Signed in as</dt><dd>${escapeHtml(email)}</dd><dt>Sends you back to</dt><dd>${escapeHtml(new URL(oauthReq.redirectUri).host)}</dd></dl>
<form method="POST"><input type="hidden" name="nonce" value="${nonce}">
<button name="decision" value="deny">Deny</button><button class="go" name="decision" value="approve">Connect</button></form>`,
    )
  }

  const form = await request.formData()
  const nonce = String(form.get('nonce') ?? '')
  const raw = nonce && (await env.OAUTH_KV.get(`consent:${nonce}`))
  if (!raw) return page('Expired', '<h1>This request expired. Start connecting again from Claude.</h1>', 400)
  await env.OAUTH_KV.delete(`consent:${nonce}`)
  const stored = JSON.parse(raw) as { oauthReq: AuthRequest; email: string; client: string }
  if (stored.email !== email) return page('Mismatch', '<h1>Signed in as someone else</h1>', 403)

  if (form.get('decision') !== 'approve') {
    const deny = new URL(stored.oauthReq.redirectUri)
    deny.searchParams.set('error', 'access_denied')
    if (stored.oauthReq.state) deny.searchParams.set('state', stored.oauthReq.state)
    return Response.redirect(deny.toString(), 302)
  }
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: stored.oauthReq,
    userId: email,
    metadata: { label: stored.client },
    scope: stored.oauthReq.scope,
    props: { client: stored.client },
  })
  return Response.redirect(redirectTo, 302)
}
