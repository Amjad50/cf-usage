import { createServerFn } from '@tanstack/solid-start'
import { getRequest } from '@tanstack/solid-start/server'
import { env } from 'cloudflare:workers'
import { collect } from './collect'
import type { Settings } from './alert-rules'
import { testEmail } from './alert-email'
import { runAlertCheck, sendEmail } from './alerts'
import {
  accountData,
  alertsData,
  briefData,
  hotspotsData,
  insightsData,
  overviewData,
  resourceData,
  resourceLive,
  settingsData,
} from './data'
import { SYNC_HOURS, getSettings, kvGet, kvPut, type AccountConfig } from './settings'
import { checkToken } from './token'

export const getOverview = createServerFn({ method: 'GET' }).handler(() => overviewData())

export const getAccount = createServerFn({ method: 'GET' })
  .validator((id: string) => id)
  .handler(({ data }) => accountData(data))

export const getResource = createServerFn({ method: 'GET' })
  .validator((p: { account: string; kind: string; id: string }) => p)
  .handler(({ data }) => resourceData(data))

export const getInsights = createServerFn({ method: 'GET' }).handler(() => insightsData())

export const getResourceLive = createServerFn({ method: 'GET' })
  .validator((p: { account: string; kind: string; id: string }) => p)
  .handler(({ data }) => resourceLive(data))

export const getBrief = createServerFn({ method: 'GET' })
  .validator((p: { account: string; kind?: string | null; id?: string | null; insight?: string | null }) => p)
  .handler(({ data }) => briefData(data))

export const syncNow = createServerFn({ method: 'POST' })
  .validator((p: { account?: string }) => p)
  .handler(({ data }) => collect(env, data.account ? [data.account] : undefined))

export const getHotspots = createServerFn({ method: 'GET' }).handler(() => hotspotsData())

export const getAlerts = createServerFn({ method: 'GET' }).handler(() => alertsData())

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i
const between = (x: unknown, lo: number, hi: number) =>
  typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi

export const saveAlertSettings = createServerFn({ method: 'POST' })
  .validator((p: Omit<Settings, 'url'>) => {
    const recipients = [...new Set((p.recipients ?? []).map((r) => String(r).trim().toLowerCase()).filter(Boolean))]
    const bad = recipients.find((r) => !EMAIL.test(r))
    if (bad) throw new Error(`Not an email address: ${bad}`)
    if (recipients.length > 10) throw new Error('At most 10 recipients.')
    const from = String(p.from ?? '').trim()
    if (from && !EMAIL.test(from)) throw new Error(`Not an email address: ${from}`)
    if (recipients.length && !from) throw new Error('Set the sender address too.')
    if (!between(p.floorUsd, 0, 1000)) throw new Error('The minimum must be between $0 and $1,000.')
    if (!between(p.containerHours, 1, 72) || !Number.isInteger(p.containerHours))
      throw new Error('Container hours must be a whole number from 1 to 72.')
    if (!between(p.dailyCap, 1, 24) || !Number.isInteger(p.dailyCap))
      throw new Error('Emails a day must be a whole number from 1 to 24.')
    return {
      recipients,
      from,
      floorUsd: p.floorUsd,
      containerHours: p.containerHours,
      dailyCap: p.dailyCap,
    }
  })
  .handler(async ({ data }) => {
    await kvPut(env.DB, 'alerts', { ...data, url: new URL(getRequest().url).origin } satisfies Settings)
  })

export const muteIncident = createServerFn({ method: 'POST' })
  .validator((p: { id: number; mode: 'cycle' | 'double' | 'unmute' }) => {
    if (!Number.isInteger(p.id) || !['cycle', 'double', 'unmute'].includes(p.mode)) throw new Error('Bad request.')
    return p
  })
  .handler(async ({ data }) => {
    const db = env.DB
    const sql =
      data.mode === 'unmute'
        ? "UPDATE incidents SET status = 'open', mute_until = NULL, mute_below = NULL WHERE id = ?2 AND status = 'muted'"
        : data.mode === 'double'
          ? "UPDATE incidents SET status = 'muted', mute_until = NULL, mute_below = stakes * 2 WHERE id = ?2 AND status != 'closed'"
          : `UPDATE incidents SET status = 'muted', mute_below = NULL,
               mute_until = COALESCE((SELECT cycle_end FROM accounts WHERE id = incidents.account_id), ?1)
             WHERE id = ?2 AND status != 'closed'`
    await db
      .prepare(sql)
      .bind(new Date(Date.now() + 30 * 86_400_000).toISOString(), data.id)
      .run()
  })

export const sendTestEmail = createServerFn({ method: 'POST' }).handler(async () => {
  const s = await getSettings(env.DB)
  if (!s.recipients.length || !s.from) return ['Save a sender and a recipient first.']
  return sendEmail(env, s, testEmail(s.url, (await kvGet<string>(env.DB, 'zone')) || 'UTC'))
})

export const checkNow = createServerFn({ method: 'POST' }).handler(() => runAlertCheck(env))

export const getSettingsPage = createServerFn({ method: 'GET' }).handler(() => settingsData())

export const saveAccounts = createServerFn({ method: 'POST' })
  .validator((p: Record<string, AccountConfig>) => {
    const out: Record<string, AccountConfig> = {}
    for (const [id, c] of Object.entries(p)) {
      if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Bad account id.')
      if (!SYNC_HOURS.includes(c.syncHours)) throw new Error('Pick one of the listed sync intervals.')
      out[id] = { name: String(c.name).trim().slice(0, 60), syncHours: c.syncHours, alerts: !!c.alerts }
    }
    return out
  })
  .handler(async ({ data }) => {
    await kvPut(env.DB, 'accounts', data)
  })

// empty is the browser's
export const saveZone = createServerFn({ method: 'POST' })
  .validator((zone: string) => {
    if (zone && !Intl.supportedValuesOf('timeZone').concat('UTC').includes(zone)) throw new Error('Unknown time zone.')
    return zone
  })
  .handler(async ({ data }) => {
    await kvPut(env.DB, 'zone', data)
  })

export const getTokenCheck = createServerFn({ method: 'GET' }).handler(() => checkToken(env.CF_API_TOKEN))
