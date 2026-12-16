# cfusage.py

Usage reports and raw queries from a terminal. Python 3.10+, no dependencies, independent of the dashboard.

Set `CF_API_TOKEN` (same [permissions](../README.md#api-token) as the dashboard) and check it with
`./cfusage.py accounts`. For more than one token, create `cli/.env`:

```sh
CF_TOKEN_VARS=TOKEN_A,TOKEN_B   # variables that hold tokens
CF_ENV_FILES=~/.secrets         # optional, files with `export NAME=value`
CF_ACCOUNTS=acme                # optional, filter by id or name
```

## Commands

|                               |                                                                     |
| ----------------------------- | ------------------------------------------------------------------- |
| `run`                         | Report for the current billing cycle, in `reports/<date>/report.md` |
| `run --days 30`               | Last 30 days (32 at most)                                           |
| `run --previous`              | Previous cycle                                                      |
| `report reports/<date>`       | Render a report again from saved data                               |
| `drill <account> <kind> <id>` | One resource per day, or `--by objectId`                            |
| `gql <account> '<selection>'` | Raw GraphQL. `$a $s $u` are the account, since and until            |
| `code [folders]`              | Match Workers to local folders, saved in `services.json`            |
| `selftest`                    | Check the cost math                                                 |

`<account>` is part of an id or name. Kinds are `worker do do-inv d1 r2 kv container`, and Durable Objects are named
`script/Class`:

```sh
./cfusage.py drill acme do shop-api/LiveOrders --by objectId
./cfusage.py drill acme container renderer
./cfusage.py gql acme 'x: aiInferenceAdaptiveGroups(limit: 100, filter: {datetime_geq: $s, datetime_leq: $u}) { dimensions { date modelId } sum { totalNeurons } }'
```

`bun scripts/code-paths.ts` uploads `services.json` to the dashboard, which then shows where each Worker's code is.
