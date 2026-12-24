# cf-usage

[![Check](https://github.com/Amjad50/cf-usage/actions/workflows/check.yml/badge.svg)](https://github.com/Amjad50/cf-usage/actions/workflows/check.yml)
[![license](https://img.shields.io/github/license/Amjad50/cf-usage)](./LICENSE)

A self-hosted dashboard for Cloudflare usage and bills. It shows how much of each Workers Paid allowance your accounts
have used, what the current billing cycle will cost, and which Worker, database or container is responsible. It can also
email you when something starts costing money.

![Overview page](docs/images/overview.webp)

![Allowances](docs/images/allowances.webp)

It runs as a single Worker with a D1 database in your own account, behind Cloudflare Access.

Covered products: Workers, Durable Objects, Containers, D1, KV, R2, Queues, Workflows, Workers AI, Browser Run and Email
Sending. One API token can cover several accounts.

## Deploy

> [!WARNING]
> cf-usage has no login of its own. This is intentional: it relies on Cloudflare Access, which you set up after
> deploying by [running a script](#sign-in). Until then it only serves a setup page, without any usage data.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Amjad50/cf-usage)

1. Click the button. Cloudflare copies the repo to your GitHub or GitLab, creates the database and asks for
   `CF_API_TOKEN`. The form links to a token page with the [permissions](#api-token) already selected.
2. Turn on [sign-in](#sign-in) with the script.
3. Open the dashboard and click "Sync now", or wait up to an hour. The first sync reads the last 90 days.

Requires the Workers Paid plan and Zero Trust (the free plan is enough).

To deploy from a terminal:

```sh
git clone https://github.com/Amjad50/cf-usage && cd cf-usage
bun install
bunx wrangler d1 create cf-usage
bunx wrangler kv namespace create cf-usage-oauth
# put both ids in wrangler.jsonc
bun run build && bun run deploy
bunx wrangler secret put CF_API_TOKEN
```

To use your own domain, set `routes` in `wrangler.jsonc`.

## Sign-in

Create a token [with this link](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22access%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=cf-usage+access+setup),
then run the script with the dashboard's hostname and the emails that can sign in:

```sh
git clone https://github.com/Amjad50/cf-usage && cd cf-usage && bun install
ACCESS_API_TOKEN=... bun scripts/access.ts cf-usage.example.workers.dev you@example.com
```

It creates two Access applications: one that asks these emails to sign in, and one that lets the [MCP](#mcp) paths
through, since they check their own tokens. Delete the token afterwards. If it can see more than one account, set
`CLOUDFLARE_ACCOUNT_ID` too.

## API token

All permissions are account-level and read-only. The Settings page shows which ones your token has.

| Permission                                            |          | Used for                                         |
| ----------------------------------------------------- | -------- | ------------------------------------------------ |
| Account Settings                                      | required | Listing accounts                                 |
| Account Analytics                                     | required | Usage                                            |
| Billing                                               | required | Plans, billing cycle, invoices                   |
| Workers Scripts                                       | required | Worker and Durable Object names                  |
| Access: Apps and Policies                             | required | Finding the Access app in front of the dashboard |
| Access: Organizations, Identity Providers, and Groups | required | Verifying sign-ins                               |
| Workers KV Storage                                    | optional | Namespace names                                  |
| D1                                                    | optional | Database names                                   |
| Workers R2 Storage                                    | optional | Unused buckets                                   |
| Queues                                                | optional | Queue names                                      |
| Cloudflare Pages                                      | optional | Project names                                    |
| Containers                                            | optional | Container names and sizes                        |
| Workers Observability                                 | optional | CPU per route                                    |
| Registrar Domains                                     | optional | Domain renewal dates                             |

The KV, D1 and R2 permissions also allow reading the stored data, and Workers Scripts allows reading Worker code.
Cloudflare has no narrower permission for names. cf-usage doesn't read any of it, but you can leave the optional ones out
and see ids instead of names.

## Alerts

Every hour it checks for usage that will cost money by the end of the cycle, containers left running, and new charges.
Recipients, the sender address and the thresholds are in Settings. See [docs/alerts.md](docs/alerts.md) for the rules.

Emails need a domain of your own that uses Cloudflare DNS, a `workers.dev` address can't send. Add it once in the
Cloudflare dashboard under Email Service, Email Sending, then use any address on it as the sender. Without a domain
everything else works and alerts still show on the Alerts page.

## MCP

There's an MCP server at `/mcp` for asking about usage from Claude or ChatGPT. Add it as a
connector, or with `claude mcp add --transport http cf-usage https://usage.example.com/mcp`.

It has its own OAuth sign-in. Its paths have to bypass Access, which the [sign-in](#sign-in) script sets up. Set the `MCP_TOKEN` secret if you want a bearer token instead of OAuth.
[docs/security.md](docs/security.md) covers what the server can and can't return.

## Notes

- The projection is the usage so far plus the median of the last 7 days for each remaining day.
- "List price" is what usage would cost without the free allowance. It's there to compare products with each other.
- Cloudflare samples analytics, so small numbers are estimates. Invoices are exact.
- Resources that no longer exist are marked Deleted and keep their name and usage.
- Prices are in `pricing.json` and need a manual update when Cloudflare changes them.
- `cli/` has a standalone Python script for reports and raw queries.

## Development

```sh
bun install
bun scripts/demo.ts   # fake accounts, no token needed
bun run dev
bun run check
```

For real data, put `CF_API_TOKEN=...` in `.dev.vars`, run `bunx wrangler d1 migrations apply DB --local` and click "Sync
now".

If `wrangler.local.jsonc` exists, it's used instead of `wrangler.jsonc`. It's gitignored, so you can keep your own ids
and domain there.

## License

[MIT](./LICENSE)
