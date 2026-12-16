import { DEFAULT_SETTINGS, type Settings } from './alert-rules'

const HOUR = 3_600_000

export const kvGet = async <T>(db: D1Database, key: string): Promise<T | null> => {
  const v = await db.prepare('SELECT value FROM kv WHERE key = ?').bind(key).first<string>('value')
  return v ? (JSON.parse(v) as T) : null
}
export const kvPut = (db: D1Database, key: string, value: unknown) =>
  db
    .prepare('INSERT INTO kv (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2')
    .bind(key, JSON.stringify(value))
    .run()

export const getSettings = async (db: D1Database): Promise<Settings> => ({
  ...DEFAULT_SETTINGS,
  ...(await kvGet<Settings>(db, 'alerts')),
})

// 0 is manual only
export const SYNC_HOURS = [1, 3, 6, 12, 24, 0]

export type AccountConfig = {
  // empty uses the name on Cloudflare
  name: string
  syncHours: number
  alerts: boolean
}
export type AccountConfigs = Record<string, Partial<AccountConfig>>

export const getAccountConfigs = async (db: D1Database) => (await kvGet<AccountConfigs>(db, 'accounts')) ?? {}

export const configOf = (all: AccountConfigs, id: string): AccountConfig => ({
  name: '',
  syncHours: 6,
  alerts: true,
  ...all[id],
})

export const named = <T extends { id: string; name: string }>(accounts: T[], configs: AccountConfigs) =>
  accounts
    .map((a) => ({ ...a, name: configOf(configs, a.id).name || a.name }))
    .sort((a, b) => a.name.localeCompare(b.name))

// half an hour of slack, the last sync started a bit after its cron
export const syncDue = (c: AccountConfig, lastSync: string | undefined, now: number) =>
  c.syncHours > 0 && (!lastSync || now - Date.parse(lastSync) >= (c.syncHours - 0.5) * HOUR)
