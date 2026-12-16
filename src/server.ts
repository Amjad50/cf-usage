import OAuthProvider, { type OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import handler from '@tanstack/solid-start/server-entry'
import { accessUser } from './server/access'
import { authorize, isMachinePath } from './server/auth'
import { isAllowedRedirectUri, sameSecret } from './server/guard'
import { mcpFetch } from './server/mcp'
import { hourly } from './server/schedule'
import { setupPage } from './server/setup'

type AppEnv = Env & { OAUTH_PROVIDER: OAuthHelpers }

const app: ExportedHandler<Env> = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    // OAUTH_PROVIDER is added by the provider
    if (pathname === '/authorize') return authorize(request, env as AppEnv)
    if (!isMachinePath(pathname) && !(await accessUser(request, env))) return setupPage(request, env)
    // Start would read env as its own options
    return handler.fetch(request)
  },
}

// the MCP resource URI has to name the host the client connects to
const providers = new Map<string, OAuthProvider<Env>>()
const oauth = (origin: string) => {
  let p = providers.get(origin)
  if (!p) {
    const resource = `${origin}/mcp`
    p = new OAuthProvider<Env>({
      apiRoute: '/mcp',
      apiHandler: {
        fetch: (request: Request, _env: Env, ctx: ExecutionContext) =>
          mcpFetch(
            request,
            (ctx as ExecutionContext & { props?: { client?: string } }).props?.client ?? 'oauth client',
          ),
      },
      defaultHandler: app,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      resourceMetadata: { resource, resource_name: 'Cloudflare usage' },
      resolveExternalToken: async ({ token, env }) =>
        env.MCP_TOKEN && sameSecret(token, env.MCP_TOKEN) ? { props: { client: 'token' }, audience: resource } : null,
    })
    providers.set(origin, p)
  }
  return p
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    // dynamic registration (RFC 7591), limited to known clients
    if (request.method === 'POST' && url.pathname === '/register') {
      const body = (await request
        .clone()
        .json()
        .catch(() => null)) as { redirect_uris?: unknown } | null
      const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : []
      if (!uris.length || !uris.every((u) => typeof u === 'string' && isAllowedRedirectUri(u)))
        return Response.json(
          { error: 'invalid_redirect_uri', error_description: 'Only Claude, ChatGPT and localhost redirect URIs.' },
          { status: 403 },
        )
    }
    return oauth(url.origin).fetch(request, env, ctx)
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(hourly(env))
  },
} satisfies ExportedHandler<Env>
