# Alerts

The check runs hourly at :10, since analytics take a few minutes to arrive. The rules are in
`src/server/alert-rules.ts`.

## Rules

### Runaway

For each billable metric, take the hourly rate and assume it continues until the billing cycle ends. The extra cost,
after the free allowance, decides how long the rate has to hold before an alert opens:

| Extra cost this cycle        | Rate must hold for |
| ---------------------------- | ------------------ |
| $50                          | 1 hour             |
| $10                          | 3 hours            |
| the minimum in Settings ($1) | 24 hours           |

The slowest hour of the window is used, so a single spike doesn't trigger it.

### Left running

A container has been up longer than the limit in Settings (4 hours by default) and the run is worth at least $0.25 at
list price. Analytics are per hour, so the first and last hour of a run count by the memory used in them.

### Billed

Cloudflare's billable usage API reports a charge above the minimum for the current period.

### Projected

The projected usage charges are above the minimum and no other alert explains them.

### Health

Opens when the hourly check fails 3 times in a row, an account's sync is 3 hours late, or the last two syncs had errors.
If the Worker itself is down it can't report that, so keep a Cloudflare budget alert as well.

## Emails

- Each alert is emailed once, then again only if its cost doubles, at most once a day below $50.
- It closes after 6 hours without triggering. If it reopens within 7 days it stays quiet unless the cost has doubled.
- Alerts from the same check go in one email, up to 4 emails a day by default. Alerts of $50 or more and health alerts
  ignore that limit.
- Alerts can be muted until the cycle ends or until the cost doubles.

## Backtest

Replays the last 30 days and prints the emails that would have been sent:

```sh
CF_API_TOKEN=... bun scripts/backtest-alerts.ts --floor 1 --hours 4 --cap 4
```

The first run makes about 150 GraphQL queries per account. Cloudflare allows 300 per 5 minutes.
