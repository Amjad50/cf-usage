import { runAlertCheck } from './alerts'
import { CF } from './cf'
import { collect } from './collect'
import { configOf, getAccountConfigs, syncDue } from './settings'

export async function hourly(env: Env, now = Date.now()) {
  // if this fails, collect() retries and records the error
  const due = await dueAccounts(env, now).catch(() => undefined)
  if (!due || due.length) await collect(env, due)
  await runAlertCheck(env, now)
}

async function dueAccounts(env: Env, now: number) {
  const [all, configs, synced] = await Promise.all([
    new CF(env.CF_API_TOKEN).rest<{ id: string }[]>('accounts?per_page=50'),
    getAccountConfigs(env.DB),
    env.DB.prepare('SELECT id, updated_at FROM accounts').all<{ id: string; updated_at: string }>(),
  ])
  const last = new Map(synced.results.map((r) => [r.id, r.updated_at]))
  return all.map((a) => a.id).filter((id) => syncDue(configOf(configs, id), last.get(id), now))
}
