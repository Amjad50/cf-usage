import { SegmentGroup } from '@ark-ui/solid/segment-group'
import { Link, useRouter } from '@tanstack/solid-router'
import { For, Show, createMemo, createSignal, type JSX } from 'solid-js'
import { day, num, usd } from '~/lib/format'
import { kindColor } from '~/lib/pricing'
import { getBrief, syncNow } from '~/server/api'
import { Time } from './Time'

export function Segments(props: {
  label: string
  value: string
  onChange: (v: string) => void
  items: { value: string; label: string }[]
}) {
  return (
    <SegmentGroup.Root
      value={props.value}
      onValueChange={(d) => d.value && props.onChange(d.value)}
      class="relative inline-flex flex-wrap gap-0.5 rounded-lg bg-wash p-0.5 text-[13px]"
      aria-label={props.label}
    >
      <SegmentGroup.Indicator class="rounded-md bg-surface shadow-[0_0_0_1px_var(--rule)] w-(--width) h-(--height) top-(--top) left-(--left) transition-[left,width] duration-150" />
      <For each={props.items}>
        {(item) => (
          <SegmentGroup.Item
            value={item.value}
            class="relative z-10 cursor-pointer rounded-md px-2.5 py-1 text-ink-2 data-[state=checked]:text-ink data-[state=checked]:font-medium"
          >
            <SegmentGroup.ItemText>{item.label}</SegmentGroup.ItemText>
            <SegmentGroup.ItemControl />
            <SegmentGroup.ItemHiddenInput />
          </SegmentGroup.Item>
        )}
      </For>
    </SegmentGroup.Root>
  )
}

export const TONES = {
  red: 'var(--critical)',
  orange: 'var(--serious)',
  amber: 'var(--warn)',
  green: 'var(--good)',
  blue: 'var(--series-1)',
  slate: 'var(--ink-3)',
} as const
export type Tone = keyof typeof TONES

export function Pill(props: { tone: Tone | string; dot?: boolean; title?: string; children: JSX.Element }) {
  const color = () => TONES[props.tone as Tone] ?? props.tone
  return (
    <span class="pill" style={{ '--tone': color() }} title={props.title}>
      <Show when={props.dot}>
        <span class="size-1.5 rounded-full" style={{ background: color() }} aria-hidden="true" />
      </Show>
      {props.children}
    </span>
  )
}

const SEV = { 3: ['High', 'red'], 2: ['Medium', 'orange'], 1: ['Low', 'slate'] } as const

export function Severity(props: { sev: 1 | 2 | 3 }) {
  return (
    <Pill tone={SEV[props.sev][1]} dot>
      {SEV[props.sev][0]}
    </Pill>
  )
}

export const KIND_LABELS: Record<string, string> = {
  worker: 'Worker',
  do: 'Durable Object',
  container: 'Container',
  r2: 'R2 bucket',
  d1: 'D1 database',
  kv: 'KV namespace',
  ai: 'AI model',
  queue: 'Queue',
  workflow: 'Workflow',
  pages: 'Pages',
  email: 'Email domain',
  account: 'Account',
}

export function KindChip(props: { kind: string }) {
  return <Pill tone={kindColor(props.kind)}>{KIND_LABELS[props.kind] ?? props.kind}</Pill>
}

export function AccountChip(props: { name: string }) {
  return <Pill tone="slate">{props.name}</Pill>
}

export function DeletedPill() {
  return (
    <Pill tone="slate" title="No longer exists in Cloudflare">
      Deleted
    </Pill>
  )
}

const FLAG_STATUS = {
  live: ['Still happening', 'red'],
  new: ['New in the last 3 days', 'amber'],
  stopped: ['Stopped', 'green'],
} as const

export type FlagItem = {
  rule: string
  sev: 1 | 2 | 3
  account: string
  kind: string
  resource: string
  name: string
  msg: string
  status: 'live' | 'new' | 'stopped'
  code: string | null
}

const STATUS_RANK = { live: 0, new: 1, stopped: 2 } as const

export function FlagList(props: { flags: FlagItem[]; accountName?: (id: string) => string; empty?: string }) {
  const groups = createMemo(() => {
    const by = new Map<string, FlagItem[]>()
    for (const f of props.flags) {
      const k = `${f.account}|${f.kind}|${f.resource}`
      by.set(k, [...(by.get(k) ?? []), f])
    }
    return [...by.values()]
      .map((fs) => ({
        first: fs[0],
        fs,
        sev: Math.max(...fs.map((f) => f.sev)) as 1 | 2 | 3,
        status: fs.reduce((a, f) => (STATUS_RANK[f.status] < STATUS_RANK[a] ? f.status : a), fs[0].status),
      }))
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.sev - a.sev)
  })
  return (
    <Show when={props.flags.length} fallback={<p class="text-ink-2">{props.empty ?? 'Nothing flagged.'}</p>}>
      <ul class="divide-y">
        <For each={groups()}>
          {(g) => (
            <li class={`py-4 grid gap-1.5 ${g.status === 'stopped' ? 'opacity-70' : ''}`}>
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <Link
                  to="/r/$account/$kind/$id"
                  params={{ account: g.first.account, kind: g.first.kind, id: g.first.resource }}
                  class="link font-semibold break-all mr-1"
                >
                  {g.first.name}
                </Link>
                <Severity sev={g.sev} />
                <Pill tone={FLAG_STATUS[g.status][1]}>{FLAG_STATUS[g.status][0]}</Pill>
                <KindChip kind={g.first.kind} />
                <Show when={props.accountName}>
                  <AccountChip name={props.accountName!(g.first.account)} />
                </Show>
                <span class="ml-auto">
                  <CopyForClaude account={g.first.account} kind={g.first.kind} id={g.first.resource} />
                </span>
              </div>
              <ul class="grid gap-1 pl-3 border-l-2" style={{ 'border-color': kindColor(g.first.kind) }}>
                <For each={g.fs}>
                  {(f) => (
                    <li class="text-[14px] text-ink-2 max-w-[80ch]">
                      {f.msg}
                      <Show when={f.status !== g.status}>
                        <span class="text-ink-3"> ({FLAG_STATUS[f.status][0].toLowerCase()})</span>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={g.first.code}>
                <p class="text-[12.5px] text-ink-3">Code: {g.first.code}</p>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </Show>
  )
}

export type SpikeItem = {
  account: string
  metric: string
  label: string
  day: string
  value: number
  baseline: number
  culprit: { kind: string; resource: string; name: string; share: number } | null
}

export function SpikeList(props: { spikes: SpikeItem[]; accountName?: (id: string) => string; show?: number }) {
  const groups = createMemo(() => {
    const by = new Map<string, SpikeItem[]>()
    for (const sp of props.spikes) {
      const k = `${sp.account}|${sp.day}|${sp.culprit?.resource ?? sp.metric}`
      by.set(k, [...(by.get(k) ?? []), sp])
    }
    return [...by.values()]
  })
  const line = (g: SpikeItem[]) => {
    const s0 = g[0]
    const jump = Math.max(...g.map((x) => (x.baseline ? x.value / x.baseline : Infinity)))
    return (
      <li class="py-3 grid grid-cols-[72px_minmax(0,1fr)] gap-x-4">
        <span class="readout text-[17px] pt-0.5">{day(s0.day)}</span>
        <div class="min-w-0 grid gap-1">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Pill tone="amber">{Number.isFinite(jump) ? `${num(jump)}× usual` : 'New usage'}</Pill>
            <span class="text-[14px]">{g.map((x) => x.label).join(', ')}</span>
            <Show when={props.accountName}>
              <AccountChip name={props.accountName!(s0.account)} />
            </Show>
          </div>
          <Show when={s0.culprit}>
            <div class="text-[13px] text-ink-2">
              Mostly{' '}
              <Link
                to="/r/$account/$kind/$id"
                params={{ account: s0.account, kind: s0.culprit!.kind, id: s0.culprit!.resource }}
                class="link text-ink"
              >
                {s0.culprit!.name}
              </Link>
              {g.length === 1 ? `: ${num(s0.value)} that day against a usual ${num(s0.baseline)}.` : '.'}
            </div>
          </Show>
        </div>
      </li>
    )
  }
  const limit = () => props.show ?? 6
  return (
    <Show when={groups().length} fallback={<p class="text-ink-2">No unusual days in the last two weeks.</p>}>
      <ul class="divide-y">
        <For each={groups().slice(0, limit())}>{line}</For>
      </ul>
      <Show when={groups().length > limit()}>
        <details>
          <summary class="cursor-pointer py-2 text-[13.5px] text-ink-2 hover:text-ink">
            {groups().length - limit()} more
          </summary>
          <ul class="divide-y">
            <For each={groups().slice(limit())}>{line}</For>
          </ul>
        </details>
      </Show>
    </Show>
  )
}

export type InsightItem = {
  id: string
  updated_at: string
  account_id: string | null
  kind: string | null
  resource: string | null
  severity: 'high' | 'medium' | 'low' | 'info'
  status: 'open' | 'watching' | 'fixed'
  title: string
  body: string
  impact_usd_month: number | null
  code_path: string | null
}

const INSIGHT_SEV = {
  high: ['High', 'red'],
  medium: ['Medium', 'orange'],
  low: ['Low', 'slate'],
  info: ['Info', 'blue'],
} as const
const INSIGHT_STATUS = { open: ['Open', 'amber'], watching: ['Watching', 'blue'], fixed: ['Fixed', 'green'] } as const

export function InsightCard(props: {
  i: InsightItem
  accountName?: string
  resourceName?: string
  compact?: boolean
  signals?: FlagItem[]
}) {
  return (
    <article class={`py-5 grid gap-2 ${props.i.status === 'fixed' ? 'opacity-75' : ''}`}>
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Pill tone={INSIGHT_SEV[props.i.severity][1]} dot>
          {INSIGHT_SEV[props.i.severity][0]}
        </Pill>
        <Pill tone={INSIGHT_STATUS[props.i.status][1]}>{INSIGHT_STATUS[props.i.status][0]}</Pill>
        <Show when={props.accountName}>
          <AccountChip name={props.accountName!} />
        </Show>
        <Show when={props.i.kind && props.i.kind !== 'account'}>
          <KindChip kind={props.i.kind!} />
        </Show>
        <Show when={props.i.impact_usd_month}>
          <span class="ml-1 text-[13px] text-ink-2">
            <span class="readout text-[16px] text-ink">{usd(props.i.impact_usd_month!)}</span> a month
          </span>
        </Show>
        <span class="ml-auto flex items-center gap-3">
          <span class="text-[12.5px] text-ink-3">
            Updated <Time at={props.i.updated_at} day />
          </span>
          <Show when={props.i.account_id}>
            <CopyForClaude account={props.i.account_id!} insight={props.i.id} />
          </Show>
        </span>
      </div>
      <h3 class="text-[16.5px] font-semibold leading-snug max-w-[70ch]">{props.i.title}</h3>
      <Show
        when={props.compact}
        fallback={<p class="text-[14px] text-ink-2 max-w-[80ch] whitespace-pre-line">{props.i.body}</p>}
      >
        <details class="group">
          <summary class="cursor-pointer text-[13px] text-ink-2 hover:text-ink">
            <span class="group-open:hidden">Cause, evidence and fix</span>
            <span class="hidden group-open:inline">Hide</span>
          </summary>
          <p class="mt-1.5 text-[14px] text-ink-2 max-w-[80ch] whitespace-pre-line">{props.i.body}</p>
        </details>
      </Show>
      <Show when={props.signals?.length}>
        <ul class="grid gap-1 pl-3 border-l-2" style={{ 'border-color': kindColor(props.i.kind ?? '') }}>
          <For each={props.signals}>
            {(f) => (
              <li class="text-[13.5px] text-ink-2 max-w-[80ch]">
                <Pill tone={FLAG_STATUS[f.status][1]}>{f.status === 'new' ? 'New' : 'Now'}</Pill> {f.msg}
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={(props.i.account_id && props.i.kind && props.i.resource) || props.i.code_path}>
        <p class="text-[12.5px] text-ink-3 flex flex-wrap gap-x-4">
          <Show when={props.i.account_id && props.i.kind && props.i.resource}>
            <Link
              to="/r/$account/$kind/$id"
              params={{ account: props.i.account_id!, kind: props.i.kind!, id: props.i.resource! }}
              class="link"
            >
              {props.resourceName ?? props.i.resource}
            </Link>
          </Show>
          <Show when={props.i.code_path}>
            <span>Code: {props.i.code_path}</span>
          </Show>
        </p>
      </Show>
    </article>
  )
}

export function Stat(props: { tone: Tone; value: JSX.Element; label: string; href: string }) {
  return (
    <a
      href={props.href}
      class="group block rounded-lg border bg-surface px-4 py-3 border-t-[3px] hover:bg-wash"
      style={{ 'border-top-color': TONES[props.tone] }}
    >
      <div class="readout text-[30px]">{props.value}</div>
      <div class="mt-1 text-[13px] text-ink-2 group-hover:text-ink">{props.label}</div>
    </a>
  )
}

export function CopyButton(props: { text: () => string | Promise<string>; label?: string; title?: string }) {
  const [state, setState] = createSignal<'idle' | 'busy' | 'done' | 'error'>('idle')
  const copy = async () => {
    setState('busy')
    try {
      await navigator.clipboard.writeText(await props.text())
      setState('done')
      setTimeout(() => setState('idle'), 2500)
    } catch {
      setState('error')
    }
  }
  const label = () =>
    ({ idle: props.label ?? 'Copy for Claude', busy: 'Copying…', done: 'Copied', error: 'Copy failed, retry' })[state()]
  return (
    <button
      type="button"
      onClick={copy}
      disabled={state() === 'busy'}
      class={`rounded-md border px-2.5 py-1 text-[12.5px] font-medium whitespace-nowrap hover:bg-wash ${state() === 'done' ? 'text-good border-good' : 'text-ink-2'}`}
      title={props.title ?? 'Copies everything Claude needs to fix it: the numbers, the code path and the task'}
    >
      {label()}
    </button>
  )
}

export function CopyForClaude(props: {
  account: string
  kind?: string | null
  id?: string | null
  insight?: string | null
}) {
  return (
    <CopyButton
      text={() =>
        getBrief({ data: { account: props.account, kind: props.kind, id: props.id, insight: props.insight } })
      }
    />
  )
}

export function Attention(props: {
  insights: InsightItem[]
  flags: FlagItem[]
  accountName?: (id: string) => string
  resourceName?: (i: InsightItem) => string | undefined
  compact?: boolean
}) {
  const key = (account: string | null, resource: string | null) => `${account}|${resource}`
  const open = createMemo(() => props.insights.filter((i) => i.status !== 'fixed'))
  const fixed = createMemo(() => props.insights.filter((i) => i.status === 'fixed'))
  const live = createMemo(() => props.flags.filter((f) => f.status !== 'stopped'))
  const covered = createMemo(() => new Set(open().map((i) => key(i.account_id, i.resource))))
  const unexplained = createMemo(() => live().filter((f) => !covered().has(key(f.account, f.resource))))
  const stopped = createMemo(() => props.flags.filter((f) => f.status === 'stopped'))
  const signals = (i: InsightItem) => live().filter((f) => key(f.account, f.resource) === key(i.account_id, i.resource))
  const sub = (title: string, count: number, note: string) => (
    <div class="mt-6 first:mt-0 flex flex-wrap items-baseline gap-x-3">
      <h3 class="text-[15.5px] font-semibold">
        {title} <span class="text-ink-3 font-normal">({count})</span>
      </h3>
      <p class="text-[13px] text-ink-2">{note}</p>
    </div>
  )
  return (
    <div>
      <Show when={open().length}>
        {sub(
          'Explained',
          open().length,
          'A review found the cause. The lines under each finding are checks that confirm it now.',
        )}
        <div class="divide-y border-b">
          <For each={open()}>
            {(i) => (
              <InsightCard
                i={i}
                accountName={i.account_id ? props.accountName?.(i.account_id) : undefined}
                resourceName={props.resourceName?.(i)}
                signals={signals(i)}
                compact={props.compact}
              />
            )}
          </For>
        </div>
      </Show>
      {sub(
        'Not explained yet',
        new Set(unexplained().map((f) => key(f.account, f.resource))).size,
        unexplained().length
          ? 'Automatic checks with no finding yet. The next review looks at these, or copy one for Claude.'
          : '',
      )}
      <FlagList
        flags={unexplained()}
        accountName={props.accountName}
        empty="Every check that fires now is explained above."
      />
      <Show when={stopped().length || fixed().length}>
        <details class="mt-3">
          <summary class="cursor-pointer text-[13.5px] text-ink-2 hover:text-ink">
            History: {fixed().length} fixed findings, {stopped().length} checks that stopped in the last 3 days
          </summary>
          <div class="divide-y">
            <For each={fixed()}>
              {(i) => (
                <InsightCard i={i} accountName={i.account_id ? props.accountName?.(i.account_id) : undefined} compact />
              )}
            </For>
          </div>
          <FlagList flags={stopped()} accountName={props.accountName} />
        </details>
      </Show>
    </div>
  )
}

export function ActionButton(props: { label: string; busy: string; title?: string; run: () => Promise<string> }) {
  const [state, setState] = createSignal<{ busy: boolean; text?: string; error?: boolean }>({ busy: false })
  const click = async () => {
    setState({ busy: true })
    try {
      const text = await props.run()
      setState({ busy: false, text, error: /fail|error/i.test(text) })
    } catch (e) {
      setState({ busy: false, text: e instanceof Error ? e.message : 'Failed', error: true })
    }
    setTimeout(() => setState({ busy: false }), 6000)
  }
  return (
    <button
      type="button"
      onClick={click}
      disabled={state().busy}
      title={props.title}
      class={`rounded-md border px-2.5 py-1 text-[12.5px] font-medium whitespace-nowrap hover:bg-wash disabled:opacity-60 ${
        state().error ? 'text-critical border-critical' : state().text ? 'text-good border-good' : 'text-ink-2'
      }`}
    >
      {state().busy ? props.busy : (state().text ?? props.label)}
    </button>
  )
}

export function SyncButton(props: { account?: string; label?: string }) {
  const router = useRouter()
  return (
    <ActionButton
      label={props.label ?? (props.account ? 'Sync account' : 'Sync all')}
      busy="Syncing…"
      title="Read the latest usage from Cloudflare now, instead of waiting for the next auto sync"
      run={async () => {
        const started = Date.now()
        const { errors } = await syncNow({ data: { account: props.account } })
        await router.invalidate()
        return errors.length
          ? `Synced with ${errors.length} errors`
          : `Synced in ${Math.round((Date.now() - started) / 1000)} s`
      }}
    />
  )
}
