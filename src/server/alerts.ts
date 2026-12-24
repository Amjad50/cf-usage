import { DAY, dayOf, deletedCheck, meters } from './analyze'
import {
  type Settings,
  REOPEN_QUIET_MS,
  buildCandidates,
  step,
  type AccountInput,
  type Candidate,
  type Incident,
} from './alert-rules'
import { composeEmail } from './alert-email'
import { CF } from './cf'
import { hourlyUsage, saveNew } from './collect'
import { configOf, getAccountConfigs, getSettings, kvGet, kvPut, named } from './settings'
import { RESOURCES_REV, readSnapshot } from './snapshot'

const HOUR = 3_600_000
const COLS = [
  'key',
  'rule',
  'account_id',
  'kind',
  'resource',
  'status',
  'severity',
  'title',
  'body',
  'facts',
  'stakes',
  'emailed_stakes',
  'emailed_at',
  'opened_at',
  'last_true_at',
  'closed_at',
  'close_reported',
  'mute_until',
  'mute_below',
] as const

export type CheckState = { at: string; failures: number; errors: string[]; firing: number; emailed: number }

// one email each, so recipients don't see the others
export async function sendEmail(
  env: Env,
  { from, recipients: to }: Pick<Settings, 'from' | 'recipients'>,
  msg: { subject: string; text: string; html: string },
) {
  const errors: string[] = []
  for (const r of to)
    await env.EMAIL.send({ from: { email: from, name: 'Cloudflare usage' }, to: r, ...msg }).catch((e: unknown) =>
      errors.push(`${r}: ${e instanceof Error ? e.message : e}`),
    )
  await env.DB.prepare('INSERT INTO emails (at, recipients, subject, ok, error) VALUES (?, ?, ?, ?, ?)')
    .bind(new Date().toISOString(), to.join(', '), msg.subject, errors.length ? 0 : 1, errors.join('; ') || null)
    .run()
  return errors
}

export async function runAlertCheck(env: Env, now = Date.now()) {
  const db = env.DB
  const at = new Date(now).toISOString()
  const s = await getSettings(db)
  const prev = await kvGet<CheckState>(db, 'check')
  const { results: runs } = await db
    .prepare('SELECT id, errors FROM runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 2')
    .all<{ id: number; errors: string }>()
  const configs = await getAccountConfigs(db)
  // only names, so a failure doesn't stop the check
  await saveNew(env, now).catch((e) => console.error('saveNew', e))
  const rev = await db.prepare(RESOURCES_REV).first<string>('rev')
  const snap = await readSnapshot(db, runs[0]?.id ?? 0, rev!, now)
  const all = named(snap.accounts, configs)
  const names = new Map(snap.inventory.map((r) => [`${r.account_id}|${r.kind}|${r.id}`, r.name]))
  const name = (account: string, kind: string, id: string) => names.get(`${account}|${kind}|${id}`) ?? id
  const label = (id: string) => all.find((a) => a.id === id)?.name ?? id

  // usage_daily covers the days before this
  const windowStart = Math.floor((now - 25 * HOUR) / DAY) * DAY
  const cf = new CF(env.CF_API_TOKEN)
  const errors: string[] = []
  const inputs = await Promise.all(
    all
      .filter((a) => configOf(configs, a.id).alerts)
      .map(async (a): Promise<AccountInput> => {
        const wfp = a.plans.some((p) => p.id === 'workers_for_platforms')
        const [hourly, containers, billable] = await Promise.all([
          hourlyUsage(cf, a.id, new Date(windowStart), new Date(now), { wfp, chunkHours: 50 }),
          hourlyUsage(cf, a.id, new Date(now - 14 * DAY - HOUR), new Date(now), {
            wfp,
            datasets: ['containersUsageAdaptiveGroups'],
            chunkHours: 15 * 24,
          }),
          cf.rest<any[]>(`accounts/${a.id}/billable-usage`).catch((e) => (errors.push(`${a.name}: ${e.message}`), [])),
        ])
        errors.push(...[...hourly.errors, ...containers.errors].map((e) => `${a.name}: ${e}`))

        const startDay = a.cycleStart.slice(0, 10)
        const usedBefore: Record<string, number> = {}
        for (const d of snap.days)
          if (d.account_id === a.id && d.day >= startDay && d.day < dayOf(windowStart))
            usedBefore[d.metric] = (usedBefore[d.metric] ?? 0) + d.v

        // the API also returns the previous period
        const period = billable.reduce(
          (m, r) => (String(r.BillingPeriodStart) > m ? String(r.BillingPeriodStart) : m),
          '',
        )
        const billed = new Map<string, { service: string; cost: number; since: string }>()
        for (const r of billable) {
          if (String(r.BillingPeriodStart) !== period || r.ChargeCategory !== 'Usage' || !(r.BilledCost > 0)) continue
          const service = String(r.ServiceName)
            .replace(/\s*\(.*\)$/, '')
            .replace(/, per .*$/, '')
          const b = billed.get(service) ?? { service, cost: 0, since: String(r.BillingPeriodStart).slice(0, 10) }
          b.cost += Number(r.BilledCost)
          billed.set(service, b)
        }

        const m = meters(a, snap.days, snap.cycle, name, now).filter((x) => x.usd > 0)
        return {
          id: a.id,
          name: a.name,
          plans: a.plans.map((p) => p.id),
          cycleStart: a.cycleStart,
          cycleEnd: a.cycleEnd,
          usedBefore,
          windowStart,
          hourly: hourly.rows,
          containers: containers.rows,
          billed: [...billed.values()],
          projected: {
            usd: m.reduce((t, x) => t + x.usd, 0),
            top: m.sort((x, y) => y.usd - x.usd).map((x) => ({ label: x.label, usd: x.usd })),
          },
          names: (kind, id) => name(a.id, kind, id),
        }
      }),
  )

  const candidates = buildCandidates(inputs, now, s)
  const failures = errors.length ? (prev?.failures ?? 0) + 1 : 0
  const health = (key: string, title: string, body: string): Candidate => ({
    key: `health|-|${key}`,
    rule: 'health',
    account: '-',
    kind: null,
    resource: null,
    stakes: 0,
    severity: 'medium',
    title,
    body,
    facts: [],
  })
  if (failures >= 3)
    candidates.push(
      health(
        'check',
        `The usage alert check failed ${failures} times in a row`,
        `Alerts may be missed. ${errors.slice(0, 3).join(' ')}`,
      ),
    )
  const late = all.filter((a) => {
    const { syncHours } = configOf(configs, a.id)
    return syncHours > 0 && now - Date.parse(a.updatedAt) > (syncHours + 3) * HOUR
  })
  if (late.length)
    candidates.push(
      health(
        'collect',
        `Auto sync has stopped for ${late.map((a) => a.name).join(', ')}`,
        'The dashboard and the cycle totals are out of date.',
      ),
    )
  const runErrors = runs.map((r) => JSON.parse(r.errors) as string[])
  if (runErrors.length === 2 && runErrors.every((e) => e.length))
    candidates.push(health('collect-errors', 'The last two syncs had errors', runErrors[0].slice(0, 3).join(' ')))

  const live = (
    await db
      .prepare("SELECT * FROM incidents WHERE status != 'closed' OR (emailed_at IS NOT NULL AND closed_at > ?)")
      .bind(new Date(now - REOPEN_QUIET_MS).toISOString())
      .all<Incident>()
  ).results
  const sent = await db
    .prepare('SELECT COUNT(*) AS n FROM emails WHERE ok = 1 AND at > ?')
    .bind(new Date(now - DAY).toISOString())
    .first<number>('n')
  const { save, email, closed } = step(live, candidates, now, s, sent ?? 0)

  if (save.length) {
    const upsert = db.prepare(
      `INSERT INTO incidents (id, ${COLS.join(', ')}) VALUES (${['?', ...COLS.map(() => '?')].join(', ')})
       ON CONFLICT (id) DO UPDATE SET ${COLS.map((c) => `${c} = excluded.${c}`).join(', ')} RETURNING id`,
    )
    const res = await db.batch(save.map((i) => upsert.bind(i.id ?? null, ...COLS.map((c) => i[c] ?? null))))
    save.forEach((i, k) => (i.id = (res[k].results[0] as { id: number }).id))
  }

  let emailed = 0
  if (email.length) {
    const errs = await sendEmail(
      env,
      s,
      composeEmail(email, closed, {
        url: s.url,
        account: label,
        meta: (i) =>
          snap.inventory.find((r) => r.account_id === i.account_id && r.kind === i.kind && r.id === i.resource)?.meta ??
          null,
        deleted: deletedCheck(snap),
        zone: (await kvGet<string>(db, 'zone')) || 'UTC',
      }),
    )
    if (errs.length < s.recipients.length) {
      emailed = email.length
      await db.batch([
        ...email.map((i) =>
          db.prepare('UPDATE incidents SET emailed_stakes = ?, emailed_at = ? WHERE id = ?').bind(i.stakes, at, i.id!),
        ),
        ...closed.map((i) => db.prepare('UPDATE incidents SET close_reported = 1 WHERE id = ?').bind(i.id!)),
      ])
    }
  }

  const state: CheckState = { at, failures, errors: errors.slice(0, 10), firing: candidates.length, emailed }
  await kvPut(db, 'check', state)
  return state
}
