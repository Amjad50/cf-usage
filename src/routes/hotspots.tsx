import { Tabs } from '@ark-ui/solid/tabs'
import { Link, createFileRoute } from '@tanstack/solid-router'
import { For, Show, createSignal, onMount, type JSX } from 'solid-js'
import { DataTable, type Col } from '~/components/DataTable'
import { Shell } from '~/components/Shell'
import { AccountChip, CopyButton, Pill } from '~/components/ui'
import { num } from '~/lib/format'
import { kindColor } from '~/lib/pricing'
import { getHotspots } from '~/server/api'

export const Route = createFileRoute('/hotspots')({
  loader: () => getHotspots(),
  head: () => ({ meta: [{ title: 'Hotspots, Cloudflare usage' }] }),
  component: HotspotsPage,
})

type H = Awaited<ReturnType<typeof getHotspots>>['hotspots']

// rows read per row returned: above this the query is scanning
const SCAN_RATIO = 100
// rows read per call: worth a look whatever it returns
const HEAVY = 10_000

const TABS = [
  { id: 'd1', label: 'D1 queries', kind: 'd1' },
  { id: 'routes', label: 'Worker routes', kind: 'worker' },
  { id: 'objects', label: 'Durable Objects', kind: 'do' },
  { id: 'r2', label: 'R2 objects', kind: 'r2' },
  { id: 'kv', label: 'KV', kind: 'kv' },
] as const

function HotspotsPage() {
  const data = Route.useLoaderData()
  const h = () => data().hotspots
  const name = (id: string) => data().accounts.find((a) => a.id === id)?.name ?? id
  const [tab, setTab] = createSignal<string>('d1')
  onMount(() => {
    const t = location.hash.slice(1)
    if (TABS.some((x) => x.id === t)) setTab(t)
  })
  const select = (t: string) => {
    setTab(t)
    history.replaceState(null, '', `#${t}`)
  }
  const count = (id: (typeof TABS)[number]['id']) => h()[id].length

  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <h1 class="text-[30px] font-semibold tracking-[-0.015em]">Hotspots</h1>
      <p class="mt-1 text-[14.5px] text-ink-2 max-w-[72ch]">
        What does the most work across all accounts in the last {h().days} days (Worker routes: the last 3), at the
        level you change in code. Click a column to sort; copy a row for Claude to fix it.
      </p>
      <Show when={h().errors.length}>
        <p class="mt-2 text-[13px] text-critical">Some data could not be read: {h().errors.join('; ')}</p>
      </Show>

      <Tabs.Root value={tab()} onValueChange={(d) => select(d.value)} lazyMount unmountOnExit class="mt-6">
        <Tabs.List class="relative flex flex-wrap gap-1 border-b">
          <For each={TABS}>
            {(t) => (
              <Tabs.Trigger
                value={t.id}
                class="flex items-center gap-2 px-3 py-2 text-[14px] text-ink-2 hover:text-ink data-[selected]:text-ink data-[selected]:font-medium cursor-pointer"
              >
                <span class="size-2 rounded-full" style={{ background: kindColor(t.kind) }} aria-hidden="true" />
                {t.label}
                <span class="rounded-full bg-wash px-1.5 text-[12px] text-ink-2 font-normal">{count(t.id)}</span>
              </Tabs.Trigger>
            )}
          </For>
          <Tabs.Indicator class="absolute h-[2px] bg-ink bottom-[-1px] w-(--width) left-(--left) transition-[left,width] duration-150" />
        </Tabs.List>

        <Panel
          value="d1"
          note={`By rows read, which is what D1 bills. "Scans": more than ${SCAN_RATIO} rows read per row returned, so the query isn't using an index. "Heavy": ${num(HEAVY)} or more rows read per call.`}
        >
          <DataTable
            rows={h().d1}
            sort={{ id: 'rowsRead', desc: true }}
            search={(q) => `${q.query} ${q.database} ${name(q.account)}`}
            placeholder="Filter by SQL, database or account"
            cols={d1Cols(name, h().days)}
          />
        </Panel>
        <Panel
          value="routes"
          note="By CPU in the last 3 days, from Workers Logs. A route is the method and path pattern, or the cron."
        >
          <DataTable
            rows={h().routes}
            sort={{ id: 'cpuMs', desc: true }}
            search={(r) => `${r.route} ${r.worker} ${name(r.account)}`}
            placeholder="Filter by route, Worker or account"
            cols={routeCols(name)}
          />
        </Panel>
        <Panel
          value="objects"
          note="Single Durable Object instances. Rows read are billed per row; time awake is billed as duration. The name is what the code passed to idFromName."
        >
          <DataTable
            rows={h().objects}
            sort={{ id: 'rowsRead', desc: true }}
            search={(o) => `${o.object} ${o.namespace} ${name(o.account)}`}
            placeholder="Filter by object, namespace or account"
            cols={objectCols(name)}
          />
        </Panel>
        <Panel
          value="r2"
          note="The most requested objects. The same object read over and over is worth caching in front of R2."
        >
          <DataTable
            rows={h().r2}
            sort={{ id: 'requests', desc: true }}
            search={(o) => `${o.object} ${o.bucket} ${o.action} ${name(o.account)}`}
            placeholder="Filter by object, bucket, operation or account"
            cols={r2Cols(name, h().days)}
          />
        </Panel>
        <Panel
          value="kv"
          note="Reads, reads of keys that don't exist, and writes. Many missing-key reads usually mean a cache that never fills."
        >
          <DataTable
            rows={h().kv}
            sort={{ id: 'reads', desc: true }}
            search={(k) => `${k.namespace} ${name(k.account)}`}
            placeholder="Filter by namespace or account"
            cols={kvCols(name)}
          />
        </Panel>
      </Tabs.Root>
    </Shell>
  )
}

function Panel(props: { value: string; note: string; children: JSX.Element }) {
  return (
    <Tabs.Content value={props.value} class="pt-4">
      <p class="mb-3 text-[13.5px] text-ink-2 max-w-[80ch]">{props.note}</p>
      {props.children}
    </Tabs.Content>
  )
}

const Num = (props: { v: number; unit?: string }) => (
  <span class="readout text-[16px]">
    {num(props.v)}
    {props.unit ? <span class="text-[12px] font-normal text-ink-3"> {props.unit}</span> : null}
  </span>
)

function Where(props: {
  account: string
  accountName: string
  kind: string
  id: string
  label: string
  code: string | null
}) {
  return (
    <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-3">
      <Link
        to="/r/$account/$kind/$id"
        params={{ account: props.account, kind: props.kind, id: props.id }}
        class="link text-ink-2"
      >
        {props.label}
      </Link>
      <AccountChip name={props.accountName} />
      <Show when={props.code}>
        <span>{props.code}</span>
      </Show>
    </div>
  )
}

type Name = (id: string) => string
const perCall = (q: H['d1'][number]) => q.rowsRead / Math.max(q.calls, 1)
const readRatio = (q: H['d1'][number]) => (q.rowsReturned ? q.rowsRead / q.rowsReturned : 0)

const d1Cols = (name: Name, days: number): Col<H['d1'][number]>[] => [
  {
    id: 'query',
    header: 'Query',
    class: 'min-w-[340px]',
    cell: (q) => (
      <>
        <details>
          <summary class="cursor-pointer font-mono text-[12.5px] leading-snug line-clamp-2 break-all">
            {q.query}
          </summary>
          <pre class="mt-1 whitespace-pre-wrap break-all font-mono text-[12px] text-ink-2">{q.query}</pre>
        </details>
        <Where
          account={q.account}
          accountName={name(q.account)}
          kind="d1"
          id={q.databaseId}
          label={q.database}
          code={q.code}
        />
      </>
    ),
  },
  { id: 'calls', header: 'Calls', num: true, sort: (q) => q.calls, cell: (q) => <Num v={q.calls} /> },
  { id: 'rowsRead', header: 'Rows read', num: true, sort: (q) => q.rowsRead, cell: (q) => <Num v={q.rowsRead} /> },
  { id: 'perCall', header: 'Per call', num: true, sort: perCall, cell: (q) => <Num v={perCall(q)} /> },
  {
    id: 'ratio',
    header: 'Read per returned',
    num: true,
    sort: readRatio,
    cell: (q) => (
      <>
        {q.rowsReturned ? num(readRatio(q)) : '–'}
        <div class="mt-1 flex justify-end gap-1">
          <Show when={readRatio(q) > SCAN_RATIO && perCall(q) > 1000}>
            <Pill tone="red">scans</Pill>
          </Show>
          <Show when={perCall(q) >= HEAVY}>
            <Pill tone="orange">heavy</Pill>
          </Show>
        </div>
      </>
    ),
  },
  { id: 'ms', header: 'Time', num: true, sort: (q) => q.ms, cell: (q) => <Num v={q.ms} unit="ms" /> },
  { id: 'copy', header: '', cell: (q) => <CopyButton text={() => d1Brief(q, name(q.account), days)} /> },
]

const routeCols = (name: Name): Col<H['routes'][number]>[] => [
  {
    id: 'route',
    header: 'Route',
    sort: (r) => r.route,
    cell: (r) => (
      <>
        <div class="font-mono text-[12.5px] break-all">{r.route}</div>
        <Where
          account={r.account}
          accountName={name(r.account)}
          kind="worker"
          id={r.worker}
          label={r.worker}
          code={r.code}
        />
      </>
    ),
  },
  { id: 'calls', header: 'Calls', num: true, sort: (r) => r.calls, cell: (r) => <Num v={r.calls} /> },
  { id: 'cpuMs', header: 'CPU', num: true, sort: (r) => r.cpuMs, cell: (r) => <Num v={r.cpuMs} unit="ms" /> },
  {
    id: 'cpuPerCall',
    header: 'CPU per call',
    num: true,
    sort: (r) => r.cpuPerCall,
    cell: (r) => <Num v={r.cpuPerCall} unit="ms" />,
  },
  { id: 'copy', header: '', cell: (r) => <CopyButton text={() => routeBrief(r, name(r.account))} /> },
]

const objectCols = (name: Name): Col<H['objects'][number]>[] => [
  {
    id: 'object',
    header: 'Object',
    sort: (o) => o.object,
    cell: (o) => (
      <>
        <div class="font-mono text-[12.5px] break-all">{o.object}</div>
        <Where
          account={o.account}
          accountName={name(o.account)}
          kind="do"
          id={o.namespaceId}
          label={o.namespace}
          code={o.code}
        />
      </>
    ),
  },
  { id: 'rowsRead', header: 'Rows read', num: true, sort: (o) => o.rowsRead, cell: (o) => <Num v={o.rowsRead} /> },
  {
    id: 'rowsWritten',
    header: 'Rows written',
    num: true,
    sort: (o) => o.rowsWritten,
    cell: (o) => <Num v={o.rowsWritten} />,
  },
  {
    id: 'awake',
    header: 'Awake',
    num: true,
    sort: (o) => o.awakeHours,
    cell: (o) => <Num v={o.awakeHours} unit="h" />,
  },
  { id: 'copy', header: '', cell: (o) => <CopyButton text={() => doBrief(o, name(o.account))} /> },
]

const r2Cols = (name: Name, days: number): Col<H['r2'][number]>[] => [
  {
    id: 'object',
    header: 'Object',
    sort: (o) => o.object,
    cell: (o) => (
      <>
        <div class="font-mono text-[12.5px] break-all">{o.object || '(listing the bucket)'}</div>
        <Where account={o.account} accountName={name(o.account)} kind="r2" id={o.bucket} label={o.bucket} code={null} />
      </>
    ),
  },
  { id: 'action', header: 'Operation', sort: (o) => o.action, cell: (o) => o.action },
  { id: 'requests', header: 'Requests', num: true, sort: (o) => o.requests, cell: (o) => <Num v={o.requests} /> },
  { id: 'copy', header: '', cell: (o) => <CopyButton text={() => r2Brief(o, name(o.account), days)} /> },
]

const missShare = (k: H['kv'][number]) => (k.reads ? k.misses / k.reads : 0)
const kvCols = (name: Name): Col<H['kv'][number]>[] => [
  {
    id: 'namespace',
    header: 'Namespace',
    sort: (k) => k.namespace,
    cell: (k) => (
      <Where
        account={k.account}
        accountName={name(k.account)}
        kind="kv"
        id={k.namespaceId}
        label={k.namespace}
        code={null}
      />
    ),
  },
  { id: 'reads', header: 'Reads', num: true, sort: (k) => k.reads, cell: (k) => <Num v={k.reads} /> },
  { id: 'misses', header: 'Missing keys', num: true, sort: (k) => k.misses, cell: (k) => <Num v={k.misses} /> },
  {
    id: 'missShare',
    header: 'Missing %',
    num: true,
    sort: missShare,
    cell: (k) => `${Math.round(missShare(k) * 100)}%`,
  },
  { id: 'writes', header: 'Writes', num: true, sort: (k) => k.writes, cell: (k) => <Num v={k.writes} /> },
]

const footer = (code: string | null) =>
  [
    '',
    '## Task',
    '',
    `1. Find this in the code${code ? ` (start at \`${code}\`)` : ''}.`,
    '2. Find why it does this much work, and make the smallest change that removes the cause. Keep behaviour the same.',
    '3. Tell me what the number above should become after the fix.',
  ].join('\n')

function d1Brief(q: H['d1'][number], account: string, days: number) {
  return [
    '# Make this D1 query read fewer rows',
    '',
    `- Cloudflare account: ${account}`,
    `- Database: ${q.database} (\`${q.databaseId}\`)`,
    '',
    '```sql',
    q.query,
    '```',
    '',
    `Last ${days} days: ${q.calls} calls, ${Math.round(q.rowsRead)} rows read (${Math.round(q.rowsRead / Math.max(q.calls, 1))} per call), ${Math.round(q.rowsReturned)} rows returned, ${Math.round(q.rowsWritten)} written, ${Math.round(q.ms)} ms in total.`,
    'D1 bills rows read, not rows returned. Run EXPLAIN QUERY PLAN: a SCAN, or a SEARCH that only uses part of the index, is the usual cause. Typical fixes: an index that starts with the filtered columns, a filter on the leading key column, or computing the result once instead of on every request.',
    footer(q.code),
  ].join('\n')
}

function routeBrief(r: H['routes'][number], account: string) {
  return [
    '# Make this Worker route use less CPU',
    '',
    `- Cloudflare account: ${account}`,
    `- Worker: ${r.worker}`,
    `- Route: \`${r.route}\``,
    '',
    `Last 3 days: ${r.calls} calls, ${Math.round(r.cpuMs)} ms CPU in total, ${r.cpuPerCall} ms per call.`,
    'CPU is time spent computing, not waiting on I/O: parsing, serialising, building clients, loops over large data, crypto.',
    footer(r.code),
  ].join('\n')
}

function doBrief(o: H['objects'][number], account: string) {
  return [
    '# Make this Durable Object do less work',
    '',
    `- Cloudflare account: ${account}`,
    `- Namespace: ${o.namespace} (\`${o.namespaceId}\`)`,
    `- Object: \`${o.object}\``,
    '',
    `Last 7 days: ${Math.round(o.rowsRead)} SQLite rows read, ${Math.round(o.rowsWritten)} written, ${o.awakeHours.toFixed(1)} hours awake.`,
    'Rows read are billed per row scanned: look for queries without a matching index, or loops that re-read whole tables. Time awake is billed while the object is in memory: look for open timers, alarms that keep rescheduling, or WebSockets without hibernation.',
    footer(o.code),
  ].join('\n')
}

function r2Brief(o: H['r2'][number], account: string, days: number) {
  return [
    '# Reduce requests to this R2 object',
    '',
    `- Cloudflare account: ${account}`,
    `- Bucket: ${o.bucket}`,
    `- Object: \`${o.object}\``,
    `- Operation: ${o.action}`,
    '',
    `Last ${days} days: ${o.requests} requests. Reads (GetObject, HeadObject) cost $0.36 per million past 10M a month; writes and lists $4.50 per million past 1M.`,
    'The same object requested again and again can usually be cached (Cache API, or a longer Cache-Control) or kept in memory.',
    footer(null),
  ].join('\n')
}
