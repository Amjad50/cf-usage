const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export const num = (x: number | null | undefined) =>
  x == null ? '–' : Math.abs(x) < 10 && x % 1 ? x.toFixed(1) : compact.format(x)

export const usd = (x: number, digits = 2) =>
  `$${x.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`

export const usdSmall = (x: number) => (x > 0 && x < 0.01 ? '<$0.01' : usd(x))

export const pct = (x: number | null | undefined) => (x == null ? '–' : `${Math.round(x * 100)}%`)

export const shortAccount = (name: string) => name.replace(/@.*$/, '').replace(/'s Account$/, '')

export const day = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })

// for moments; `day` is for Cloudflare's days and billing cycles, which are UTC
export const dayIn = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleDateString('en', { month: 'short', day: 'numeric', timeZone })

export const timeIn = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone })

export const startsDay = (iso: string, timeZone: string) =>
  new Date(iso).toLocaleString('en', { hour: '2-digit', hourCycle: 'h23', timeZone }) === '00'

// `now` comes from the server so both sides render the same text
export function ago(iso: string | null | undefined, now: number) {
  if (!iso) return 'never'
  const s = (now - Date.parse(iso)) / 1000
  if (s < 90) return 'just now'
  if (s < 5400) return `${Math.round(s / 60)} min ago`
  if (s < 129600) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} days ago`
}

export const lastDays = (now: number, n: number) =>
  Array.from({ length: n }, (_, i) => new Date(now - (n - i) * 86_400_000).toISOString().slice(0, 10))

export function daysBetween(start: string, end: string) {
  const out: string[] = []
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10))
  return out
}
