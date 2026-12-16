# Security

## Dashboard

- Without an Access application in front of it, the Worker only serves the setup page. That page shows the number of
  accounts and missing permissions, no names or usage.
- The Access JWT is verified in the Worker on every page and server function. The team and audience come from the
  Cloudflare API, by looking up which application covers the hostname.
- `/mcp`, `/token`, `/register` and `/.well-known/*` bypass Access and are checked by the OAuth provider. `/pwa/*` and
  `/sw.js` bypass it too and contain no data. `scripts/mcp-access.ts` won't add `/` or `/authorize`.

## MCP server

- OAuth tokens are issued through `/authorize`, which is behind Access and asks for confirmation.
- Clients can only register redirect URLs on claude.ai, claude.com, chatgpt.com or localhost.
- `MCP_TOKEN` is disabled unless you set it.
- It can write insights and reviews to its own database. It can't change anything on Cloudflare or send data out.
- Every call is logged and listed on the Insights page.

### Prompt injection

Request paths, user agents, file names and email addresses are written by other people and could contain instructions for
the model.

- Log messages, R2 objects, KV values, Worker code and D1 rows from your own databases are never returned.
- GraphQL fields with free text or personal data can be filtered on but not selected.
- Workers Logs only returns counts and CPU time.
- Other strings are stripped of invisible characters and cut to 120 characters.

Route names still get through, so keep confirmation on for other tools in the same conversation that can send data, like
email or GitHub.

## API token

The token is stored as a Worker secret and never returned. It is read-only, but some of the
[permissions](../README.md#api-token) also cover stored data and Worker code, so only grant the ones you need and only on
the accounts you want to see.
