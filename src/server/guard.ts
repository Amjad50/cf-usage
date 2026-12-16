// Request paths, user agents and file names are written by strangers, so MCP output is filtered here. See docs/security.md.

const MAX_STRING = 120

// control, zero-width and bidi characters, except tabs and newlines
const invisible = (c: number) =>
  (c < 32 && c !== 9 && c !== 10) ||
  (c >= 0x7f && c <= 0x9f) ||
  (c >= 0x200b && c <= 0x200f) ||
  (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x2064) ||
  c === 0xfeff

export function untrusted<T>(value: T): T {
  if (typeof value === 'string') {
    const clean = [...value].filter((ch) => !invisible(ch.codePointAt(0)!)).join('')
    return (clean.length > MAX_STRING ? `${clean.slice(0, MAX_STRING)}…` : clean) as T
  }
  if (Array.isArray(value)) return value.map(untrusted) as T
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, untrusted(v)])) as T
  return value
}

// Free text or personal data. Filtering on these is allowed, selecting them is not.
const BLOCKED_FIELDS =
  /(?<![\w$])(clientRequestPath|clientRequestQuery|clientRequestReferer\w*|clientRefererPath|clientRefererQuery|userAgent\w*|clientIP|clientIp|ip|originIP|envelopeTos?|envelopeFrom|from|to|subject|objectName|key|url|path|query|referer\w*|email)(?![\w$])/i

export function checkSelection(selection: string) {
  if (/\bmutation\b/i.test(selection)) throw new Error('Read-only: mutations are not allowed.')
  // drop string literals and filter keys like clientRequestPath_like first
  const fields = selection.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  const hit = fields.match(BLOCKED_FIELDS)
  if (hit)
    throw new Error(
      `"${hit[1]}" returns free text or personal data, which this tool does not read. Group or filter by other fields.`,
    )
}

export const LOG_GROUPS = [
  '$metadata.trigger',
  '$workers.outcome',
  '$metadata.level',
  '$workers.event.request.method',
  '$workers.scriptVersion.id',
] as const

const WRITE_SQL = /\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex|analyze)\b/i

export function readOnlySql(sql: string) {
  const body = sql.trim().replace(/;\s*$/, '')
  if (!/^(select|with)\b/i.test(body) || body.includes(';') || WRITE_SQL.test(body))
    throw new Error('Only a single read-only SELECT or WITH statement is allowed.')
  return body
}

export function isAllowedRedirectUri(uri: string): boolean {
  try {
    const u = new URL(uri)
    const host = u.hostname.toLowerCase()
    const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
    if (local) return u.protocol === 'http:' || u.protocol === 'https:'
    if (u.protocol !== 'https:') return false
    return (
      ['claude.ai', 'claude.com', 'chatgpt.com', 'chat.openai.com'].includes(host) ||
      host.endsWith('.claude.ai') ||
      host.endsWith('.claude.com')
    )
  } catch {
    return false
  }
}

// constant time
export function sameSecret(a: string, b: string) {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ (y[i] ?? 0)
  return diff === 0
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
