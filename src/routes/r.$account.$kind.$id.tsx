import { Link, createFileRoute } from '@tanstack/solid-router'
import { For, Show, createEffect, createMemo, createSignal, on, type JSX } from 'solid-js'
import { BarsH, DailyArea, HourlyLine } from '~/components/charts'
import { Section, Shell } from '~/components/Shell'
import { Time } from '~/components/Time'
import { Attention, CopyForClaude, DeletedPill, KIND_LABELS, KindChip, SyncButton } from '~/components/ui'
import { lastDays, num, pct, usd, usdSmall } from '~/lib/format'
import { PRICING, kindColor, listPrice, metricLabel } from '~/lib/pricing'
import { formatStat, keyStats, ratioSeries } from '~/lib/stats'
import { dashUrl } from '~/lib/dash'
import { getResource, getResourceLive } from '~/server/api'

export const Route = createFileRoute('/r/$account/$kind/$id')({
  loader: ({ params }) => getResource({ data: { account: params.account, kind: params.kind, id: params.id } }),
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.name ?? 'Resource'}, Cloudflare usage` }] }),
  component: ResourcePage,
})

// how saveNew stores times in meta
const MINUTE = /^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/
const isoOf = (minute: string) => minute.replace(' UTC', 'Z').replace(' ', 'T')

type Live = Awaited<ReturnType<typeof getResourceLive>>

function ResourcePage() {
  const data = Route.useLoaderData()
  const params = Route.useParams()
  const days = createMemo(() => lastDays(data().now, 90))
  const color = () => kindColor(data().kind)
  const stats = createMemo(() => keyStats(data().kind, data().series, data().now))
  const ratios = createMemo(() => ratioSeries(data().kind, data().series, data().now))
  const metrics = createMemo(() => {
    const by = new Map<string, { day: string; value: number }[]>()
    for (const r of data().series) by.set(r.metric, [...(by.get(r.metric) ?? []), { day: r.day, value: r.value }])
    return [...by]
      .map(([metric, points]) => ({
        metric,
        points,
        total: points.reduce((s, p) => s + p.value, 0),
        weight: points.reduce((s, p) => s + listPrice(metric, p.value), 0),
      }))
      .sort((a, b) => Number(!!PRICING[b.metric]?.price) - Number(!!PRICING[a.metric]?.price) || b.weight - a.weight)
  })
  const meta = () => Object.entries(data().meta ?? {}).filter(([, v]) => v != null && v !== '')

  // loaded after render because it queries Cloudflare
  const [live, setLive] = createSignal<Live | null>(null)
  const [liveError, setLiveError] = createSignal(false)
  createEffect(
    on(
      () => [data().now, params().account, params().kind, params().id] as const,
      ([, account, kind, id]) =>
        getResourceLive({ data: { account, kind, id } }).then(setLive, () => setLiveError(true)),
    ),
  )

  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <nav class="text-[13.5px] text-ink-2">
        <Link to="/accounts/$id" params={{ id: data().account.id }} class="link">
          {data().account.name}
        </Link>
        {' / '}
        {KIND_LABELS[data().kind] ?? data().kind}
      </nav>
      <div class="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 class="text-[30px] font-semibold tracking-[-0.015em] leading-tight break-all">{data().name}</h1>
        <KindChip kind={data().kind} />
        <Show when={data().deleted}>
          <DeletedPill />
        </Show>
        <span class="ml-auto flex gap-2">
          <Show when={!data().deleted}>
            <a
              href={dashUrl(data().account.id, data().kind, data().id, data().meta)}
              target="_blank"
              rel="noopener noreferrer"
              class="rounded-md border px-2.5 py-1 text-[12.5px] font-medium whitespace-nowrap text-ink-2 hover:bg-wash"
            >
              Open in Cloudflare ↗
            </a>
          </Show>
          <CopyForClaude account={data().account.id} kind={data().kind} id={data().id} />
          <SyncButton account={data().account.id} label="Sync" />
        </span>
      </div>
      <dl class="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-[14px]">
        <Show when={data().summary}>
          <div>
            <dt class="text-[12.5px] text-ink-3">At list price</dt>
            <dd class="readout text-[22px]">{usdSmall(data().summary!.usdMonth)} a month</dd>
          </div>
          <Show when={data().summary!.top}>
            <div>
              <dt class="text-[12.5px] text-ink-3">Largest allowance share</dt>
              <dd class="readout text-[22px]">
                {pct(data().summary!.top!.share)}{' '}
                <span class="text-[13px] font-normal text-ink-2">{data().summary!.top!.label}</span>
              </dd>
            </div>
          </Show>
        </Show>
        <Show when={data().code}>
          <div>
            <dt class="text-[12.5px] text-ink-3">Code</dt>
            <dd class="pt-1">{data().code}</dd>
          </div>
        </Show>
        <For each={meta()}>
          {([k, v]) => (
            <div>
              <dt class="text-[12.5px] text-ink-3">{k.replace(/_/g, ' ')}</dt>
              <dd class="pt-1">{MINUTE.test(String(v)) ? <Time at={isoOf(String(v))} /> : String(v)}</dd>
            </div>
          )}
        </For>
      </dl>

      <Show when={stats().length}>
        <div class="mt-6 grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
          <For each={stats()}>
            {(s) => (
              <div
                class="rounded-lg border bg-surface px-4 py-3 border-l-[3px]"
                style={{ 'border-left-color': color() }}
              >
                <div class="text-[12.5px] text-ink-2">{s.label}</div>
                <div class="readout text-[26px] mt-1">{formatStat(s.d30, s.unit)}</div>
                <div class="mt-1 text-[12px] text-ink-3">
                  30-day average. Last 3 days: <span class="text-ink-2 font-medium">{formatStat(s.d3, s.unit)}</span>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={data().flags.length || data().insights.length}>
        <Section title="Needs attention">
          <Attention insights={data().insights} flags={data().flags} resourceName={() => data().name} />
        </Section>
      </Show>

      <Show when={ratios().length}>
        <Section
          title="Per request, by day"
          note="Daily ratios over 90 days. A jump means each request does more work."
        >
          <div class="grid md:grid-cols-2 gap-x-8 gap-y-6">
            <For each={ratios()}>
              {(r) => (
                <ChartCard title={r.label} value={formatStat(r.d30, r.unit)} caption="over the last 30 days">
                  <DailyArea label={r.label} points={r.points} days={days()} color={color()} format={(v) => num(v)} />
                </ChartCard>
              )}
            </For>
          </div>
        </Section>
      </Show>

      <Section title="Last 7 days, by hour" note="Live from Cloudflare when this page opens.">
        <Show
          when={live()}
          fallback={
            <p class="text-ink-2 text-[14px]">
              {liveError() ? 'Could not load live data.' : 'Loading from Cloudflare…'}
            </p>
          }
        >
          <Show
            when={live()!.hourly.length}
            fallback={<p class="text-ink-2">No hourly data for this kind of resource.</p>}
          >
            <div class="grid md:grid-cols-2 gap-x-8 gap-y-6">
              <For each={live()!.hourly}>
                {(h) => (
                  <ChartCard title={h.label} value={num(avg(h.points))} caption="hourly average">
                    <HourlyLine label={h.label} points={h.points} color={color()} />
                  </ChartCard>
                )}
              </For>
            </div>
          </Show>
          <Show when={live()!.breakdown?.rows.length}>
            <div class="mt-8">
              <h3 class="text-[15.5px] font-semibold">{live()!.breakdown!.title}</h3>
              <p class="text-[13px] text-ink-2">{live()!.breakdown!.note}</p>
              <BarsH rows={live()!.breakdown!.rows} label={live()!.breakdown!.title} color={color()} />
            </div>
          </Show>
        </Show>
      </Section>

      <Section
        title="Last 90 days, by day"
        note="Each metric Cloudflare reports for this resource, in UTC days. The number is the daily average."
      >
        <Show when={metrics().length} fallback={<p class="text-ink-2">No usage recorded in 90 days.</p>}>
          <div class="grid md:grid-cols-2 xl:grid-cols-3 gap-x-8 gap-y-6">
            <For each={metrics()}>
              {(m) => (
                <ChartCard
                  title={metricLabel(m.metric)}
                  value={PRICING[m.metric]?.storage ? num(m.points.at(-1)?.value ?? 0) : num(m.total / days().length)}
                  caption={
                    PRICING[m.metric]?.storage
                      ? 'now'
                      : `a day; ${num(m.total)} in 90 days${m.weight >= 0.005 ? `, ${usd(m.weight)} at list price` : ''}`
                  }
                >
                  <DailyArea label={metricLabel(m.metric)} points={m.points} days={days()} color={color()} />
                </ChartCard>
              )}
            </For>
          </div>
        </Show>
      </Section>
    </Shell>
  )
}

const avg = (points: { value: number }[]) =>
  points.length ? points.reduce((s, p) => s + p.value, 0) / points.length : 0

function ChartCard(props: { title: string; value: string; caption: string; children: JSX.Element }) {
  return (
    <div>
      <h3 class="text-[14px] text-ink-2 truncate">{props.title}</h3>
      <div class="flex items-baseline gap-2">
        <span class="readout text-[22px]">{props.value}</span>
        <span class="text-[12.5px] text-ink-3 truncate">{props.caption}</span>
      </div>
      {props.children}
    </div>
  )
}
