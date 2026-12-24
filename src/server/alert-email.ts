// Tables and inline styles only, Gmail drops most CSS.
import { dashUrl } from '~/lib/dash'
import { money, type Incident } from './alert-rules'

export type EmailCtx = {
  url: string
  account: (id: string) => string
  meta: (i: Incident) => Record<string, unknown> | null
  deleted: (account: string, kind: string, id: string) => boolean
  zone: string
}

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`
const SEV = {
  high: { color: '#dc2626', tint: '#fef2f2' },
  medium: { color: '#ea580c', tint: '#fff7ed' },
  low: { color: '#b45309', tint: '#fffbeb' },
}
const RULE: Record<Incident['rule'], [label: string, stakes: string]> = {
  runaway: ['Runaway usage', 'this cycle if it keeps going'],
  running: ['Left running', 'so far in this run'],
  billed: ['Billing started', 'billed this period'],
  projected: ['Projected bill', 'projected for this cycle'],
  health: ['Alerts health', ''],
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function button(href: string, label: string, primary: boolean) {
  const style = primary
    ? 'background:#111827;color:#ffffff;border:1px solid #111827'
    : 'background:#ffffff;color:#111827;border:1px solid #d1d5db'
  return `<a href="${esc(href)}" style="display:inline-block;${style};border-radius:8px;padding:9px 16px;font:600 14px/1.2 ${FONT};text-decoration:none;margin:0 8px 8px 0">${esc(label)}</a>`
}

export const factsOf = (i: Incident): [string, string][] => (i.facts ? JSON.parse(i.facts) : [])

function tiles(facts: [string, string][]) {
  if (!facts.length) return ''
  const rows: string[] = []
  for (let k = 0; k < facts.length; k += 3) {
    const cells = facts
      .slice(k, k + 3)
      .map(
        ([label, value]) =>
          `<td width="33%" style="padding:0 8px 8px 0;vertical-align:top"><div style="background:#f8fafc;border:1px solid #e9edf2;border-radius:8px;padding:10px 12px"><div style="font:12px/1.3 ${FONT};color:#6b7280">${esc(label)}</div><div style="font:700 18px/1.3 ${FONT};color:#111827;margin-top:3px">${esc(value)}</div></div></td>`,
      )
    while (cells.length < 3) cells.push('<td width="33%"></td>')
    rows.push(`<tr>${cells.join('')}</tr>`)
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px">${rows.join('')}</table>`
}

function card(i: Incident, c: EmailCtx) {
  const s = SEV[i.severity]
  const [rule, stakesNote] = RULE[i.rule]
  const account = i.account_id === '-' ? null : c.account(i.account_id)
  const title = account && i.title.startsWith(`${account}: `) ? i.title.slice(account.length + 2) : i.title
  const deleted = !!i.kind && !!i.resource && c.deleted(i.account_id, i.kind, i.resource)
  const cloudflare = i.kind && i.resource && !deleted ? dashUrl(i.account_id, i.kind, i.resource, c.meta(i)) : null
  const usage = i.kind && i.resource ? `${c.url}/r/${i.account_id}/${i.kind}/${encodeURIComponent(i.resource)}` : null
  const pill = (text: string, color: string, bg: string) =>
    `<span style="display:inline-block;background:${bg};color:${color};font:600 12px/1 ${FONT};padding:6px 9px;border-radius:999px;margin:0 6px 6px 0">${text}</span>`
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:18px;border:1px solid #e5e7eb;border-left:4px solid ${s.color};border-radius:10px;background:#ffffff">
  <tr><td style="padding:18px 20px 12px">
    <div>${pill(`&#9679;&nbsp;${rule}`, s.color, s.tint)}${account ? pill(esc(account), '#374151', '#f3f4f6') : ''}${deleted ? pill('Deleted', '#374151', '#f3f4f6') : ''}</div>
    <div style="font:600 17px/1.35 ${FONT};color:#111827;margin-top:6px">${esc(title)}</div>
    ${
      i.stakes > 0
        ? `<div style="margin-top:12px"><span style="font:700 30px/1 ${FONT};color:${s.color};letter-spacing:-0.02em">${money(i.stakes)}</span><span style="font:13px/1 ${FONT};color:#6b7280">&nbsp;&nbsp;${stakesNote}</span></div>`
        : ''
    }
    ${tiles(factsOf(i))}
    <p style="font:14.5px/1.55 ${FONT};color:#374151;margin:8px 0 14px">${esc(i.body)}</p>
    <div>${button(`${c.url}/alerts#incident-${i.id ?? ''}`, 'Open alert', true)}${usage ? button(usage, 'Usage charts', false) : ''}${cloudflare ? button(cloudflare, 'Open in Cloudflare', false) : ''}</div>
  </td></tr>
</table>`
}

function layout(o: { url: string; zone: string; preheader: string; heading: string; sub: string; content: string }) {
  const date = new Date().toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: o.zone,
    timeZoneName: 'short',
  })
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(o.heading)}</title></head>
<body style="margin:0;padding:0;background:#f1f3f6">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(o.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f3f6"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px">
  <tr><td style="padding:0 4px 14px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="font:600 15px/28px ${FONT};color:#111827"><a href="${esc(o.url)}" style="color:#111827;text-decoration:none"><img src="${esc(o.url)}/pwa/icon-192.png" width="28" height="28" alt="" style="vertical-align:middle;border-radius:7px;margin-right:8px;border:0">Cloudflare usage</a></td>
      <td align="right" style="font:13px/28px ${FONT};color:#6b7280">${date}</td>
    </tr></table>
  </td></tr>
  <tr><td style="background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;padding:26px 24px 24px">
    <h1 style="margin:0;font:700 22px/1.3 ${FONT};color:#111827;letter-spacing:-0.01em">${esc(o.heading)}</h1>
    <p style="margin:6px 0 0;font:14.5px/1.5 ${FONT};color:#6b7280">${o.sub}</p>
    ${o.content}
  </td></tr>
  <tr><td style="padding:18px 16px 0;font:12.5px/1.6 ${FONT};color:#6b7280;text-align:center">
    You get this because your address is on the <a href="${esc(o.url)}/alerts" style="color:#374151">Alerts page</a>.
    Mute an alert or change who gets these there.
  </td></tr>
</table>
</td></tr></table>
</body></html>`
}

export function composeEmail(due: Incident[], closed: Incident[], c: EmailCtx) {
  const sorted = [...due].sort((a, b) => b.stakes - a.stakes)
  const subject = sorted.length === 1 ? sorted[0].title : `${sorted.length} Cloudflare usage alerts: ${sorted[0].title}`
  const top = sorted[0].stakes
  const stopped = closed.map((i) => ({
    title: i.title,
    account: i.account_id === '-' ? null : c.account(i.account_id),
  }))

  const text = [
    ...sorted.map((i) =>
      [
        i.title,
        factsOf(i)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' · '),
        i.body,
        `${c.url}/alerts#incident-${i.id ?? ''}`,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    ...(stopped.length ? ['Stopped since the last email:', ...stopped.map((x) => `- ${x.title}`)] : []),
    `Change or mute alerts: ${c.url}/alerts`,
  ].join('\n\n')

  const content = [
    ...sorted.map((i) => card(i, c)),
    stopped.length
      ? `<div style="margin-top:24px;padding-top:16px;border-top:1px solid #e5e7eb">
  <div style="font:600 12px/1 ${FONT};color:#15803d;letter-spacing:0.04em;text-transform:uppercase">Stopped since the last email</div>
  ${stopped.map((x) => `<div style="font:14px/1.5 ${FONT};color:#374151;margin-top:8px"><span style="color:#15803d">&#10003;</span>&nbsp; ${esc(x.title)}</div>`).join('')}
</div>`
      : '',
  ].join('')

  const html = layout({
    url: c.url,
    zone: c.zone,
    preheader: sorted[0].body,
    heading: sorted.length === 1 ? 'A usage alert needs a look' : `${sorted.length} usage alerts need a look`,
    sub:
      top > 0
        ? `Up to <b style="color:#111827">${money(top)}</b> at stake. Found by the hourly check.`
        : 'Found by the hourly check.',
    content,
  })
  return { subject, text, html }
}

export function testEmail(url: string, zone: string) {
  const example: Incident = {
    id: 0,
    key: 'example',
    rule: 'runaway',
    account_id: 'example',
    kind: null,
    resource: null,
    status: 'open',
    severity: 'medium',
    title: 'Example: DO SQLite rows read could cost $25 this cycle',
    body: 'This is how an alert looks. agent-lab/AgentContainer: 190M DO SQLite rows read an hour, every hour for the last 3 hours. At this rate the free 25B runs out on Dec 18, and the cycle ends at about $25.',
    facts: JSON.stringify([
      ['Per hour', '190M'],
      ['Steady for', '3 h'],
      ['Free allowance used', '62% of 25B'],
      ['Free runs out', 'Dec 18'],
      ['Cycle ends', 'Dec 24'],
    ]),
    stakes: 25,
    emailed_stakes: null,
    emailed_at: null,
    opened_at: '',
    last_true_at: '',
    closed_at: null,
    close_reported: 0,
    mute_until: null,
    mute_below: null,
  }
  const html = layout({
    url,
    zone,
    preheader: 'Alert emails reach you.',
    heading: 'Alert emails reach you',
    sub: 'A test from the Alerts page. Real alerts look like the example below.',
    content: card(example, { url, account: () => 'Example account', meta: () => null, deleted: () => false, zone }),
  })
  return {
    subject: 'Test alert from Cloudflare usage',
    text: `Alert emails reach you. Settings: ${url}/alerts`,
    html,
  }
}
