import { Link, createFileRoute } from '@tanstack/solid-router'
import { For, Show, createMemo, createSignal } from 'solid-js'
import { ProductBars } from '~/components/charts'
import { Meter } from '~/components/Meter'
import { ResourceTable } from '~/components/ResourceTable'
import { Section, Shell } from '~/components/Shell'
import { Attention, Segments, SpikeList, Stat, SyncButton } from '~/components/ui'
import { day, lastDays, usd } from '~/lib/format'
import { getOverview } from '~/server/api'

export const Route = createFileRoute('/')({
  loader: () => getOverview(),
  head: () => ({ meta: [{ title: 'Overview, Cloudflare usage' }] }),
  component: Overview,
})

function Overview() {
  const data = Route.useLoaderData()
  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <Show when={data().accounts.length} fallback={<FirstSync />}>
        <Dashboard />
      </Show>
    </Shell>
  )
}

function FirstSync() {
  return (
    <>
      <h1 class="text-[30px] font-semibold tracking-[-0.015em]">No usage yet</h1>
      <p class="mt-1 mb-4 max-w-[60ch] text-[14.5px] text-ink-2">
        The first sync reads the last 90 days of every account your API token can read. It runs by itself within the
        hour, or now; it takes about a minute.
      </p>
      <SyncButton label="Sync now" />
    </>
  )
}

function Dashboard() {
  const data = Route.useLoaderData()
  const [account, setAccount] = createSignal('all')
  const name = (id: string) => data().accounts.find((a) => a.id === id)?.name ?? id
  const totals = createMemo(() =>
    data().accounts.reduce((t, a) => ({ base: t.base + a.bill.base, usage: t.usage + a.bill.usage }), {
      base: 0,
      usage: 0,
    }),
  )
  const live_ = createMemo(() => data().flags.filter((f) => f.status !== 'stopped'))
  const pressured = createMemo(() =>
    data()
      .meters.filter((m) => m.projected / m.included >= 0.25 || m.usd > 0)
      .sort((a, b) => b.projected / b.included - a.projected / a.included),
  )
  const days = createMemo(() => lastDays(data().now, 60))
  const stats = createMemo(() => {
    const live = new Set(live_().map((f) => `${f.account}|${f.kind}|${f.resource}`)).size
    const over = data().meters.filter((m) => m.projected > m.included || m.usd >= 0.005)
    const week = new Date(data().now - 7 * 86_400_000).toISOString().slice(0, 10)
    const recent = new Set(
      data()
        .spikes.filter((s) => s.day >= week)
        .map((s) => `${s.account}|${s.day}|${s.culprit?.resource}`),
    ).size
    const open = data().insights.filter((i) => i.status !== 'fixed')
    return { live, over, recent, open }
  })
  const productRows = createMemo(() => {
    const acc = new Map<string, { day: string; product: string; usd: number }>()
    for (const r of data().productDays) {
      if (account() !== 'all' && r.account !== account()) continue
      const k = `${r.day}|${r.product}`
      const cur = acc.get(k)
      if (cur) cur.usd += r.usd
      else acc.set(k, { day: r.day, product: r.product, usd: r.usd })
    }
    return [...acc.values()]
  })

  return (
    <>
      <header>
        <div class="flex items-center justify-between gap-3">
          <h1 class="text-[15px] text-ink-2">
            This cycle across {data().accounts.length} {data().accounts.length === 1 ? 'account' : 'accounts'}
          </h1>
          <SyncButton />
        </div>
        <div class="mt-2 flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <span class="readout text-[64px] sm:text-[76px] tracking-[-0.02em]">
            {usd(totals().base + totals().usage)}
          </span>
          <span class="text-[17px] text-ink-2">
            = <span class="readout text-[22px] text-ink">{usd(totals().base)}</span> plans +{' '}
            <span class={`readout text-[22px] ${totals().usage >= 0.5 ? 'text-critical' : 'text-ink'}`}>
              {usd(totals().usage)}
            </span>{' '}
            usage, before tax
          </span>
        </div>
        <div class="mt-6 grid grid-cols-2 md:grid-cols-[repeat(auto-fit,minmax(190px,1fr))] border-t">
          <For each={data().accounts}>
            {(a) => (
              <Link
                to="/accounts/$id"
                params={{ id: a.id }}
                class="group block pt-3 pb-1 pr-4 border-b md:border-b-0 md:[&:not(:first-child)]:border-l md:[&:not(:first-child)]:pl-4"
              >
                <div class="text-[13.5px] text-ink-2 group-hover:text-ink truncate">{a.name}</div>
                <div class="readout text-[30px] mt-1">{usd(a.bill.total)}</div>
                <div class="mt-1.5 text-[12.5px] text-ink-3 leading-snug">
                  Day {Math.max(1, Math.ceil(a.cycle.elapsed * a.cycle.lengthDays))} of {Math.round(a.cycle.lengthDays)}
                  <Show when={a.invoices[0]}>
                    <br />
                    Last bill {usd(a.invoices[0].amount)} on {day(a.invoices[0].date)}
                  </Show>
                </div>
              </Link>
            )}
          </For>
        </div>
      </header>

      <div class="mt-8 grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat
          tone={stats().live ? 'red' : 'green'}
          value={stats().live}
          label={stats().live === 1 ? 'resource wasting right now' : 'resources wasting right now'}
          href="#attention"
        />
        <Stat
          tone={stats().over.length ? 'orange' : 'green'}
          value={stats().over.length ? usd(stats().over.reduce((t, m) => t + m.usd, 0)) : '0'}
          label={
            stats().over.length
              ? `from ${stats().over.length} allowance${stats().over.length > 1 ? 's' : ''} going over`
              : 'allowances going over'
          }
          href="#allowances"
        />
        <Stat
          tone={stats().recent ? 'amber' : 'green'}
          value={stats().recent}
          label={stats().recent === 1 ? 'unusual day this week' : 'unusual days this week'}
          href="#unusual"
        />
        <Stat
          tone="blue"
          value={stats().open.length}
          label={(() => {
            const atStake = stats().open.reduce((t, i) => t + (i.impact_usd_month ?? 0), 0)
            return `insights open or watched${atStake ? `, ${usd(atStake, 0)} a month at stake` : ''}`
          })()}
          href="/insights"
        />
      </div>

      <Section
        id="attention"
        title="Needs attention"
        note="Findings come from reviews. Checks run on every sync, over the last 30 days and the last 3."
      >
        <Attention
          insights={data().insights}
          flags={data().flags}
          accountName={name}
          resourceName={(i) => data().insightNames[i.id]}
          compact
        />
      </Section>

      <Section
        id="allowances"
        title="Allowances"
        note="Solid bar: used this cycle. Hatched: where a typical day of the last week (the median) ends the cycle. Tall tick: the allowance. Short tick: where even use would be today."
      >
        <Show when={pressured().length} fallback={<p class="text-ink-2">Every allowance is projected under 25%.</p>}>
          <div class="grid md:grid-cols-2 gap-x-12 divide-y md:divide-y-0">
            <For each={pressured()}>
              {(m) => {
                const a = data().accounts.find((x) => x.id === m.account)
                return <Meter m={m} account={a?.name} endLabel={a ? day(a.cycle.end.slice(0, 10)) : undefined} />
              }}
            </For>
          </div>
        </Show>
      </Section>

      <Section
        title="Usage at list price"
        note="What each day would cost with no free allowance."
        aside={
          <Segments
            label="Account"
            value={account()}
            onChange={setAccount}
            items={[{ value: 'all', label: 'All' }, ...data().accounts.map((a) => ({ value: a.id, label: a.name }))]}
          />
        }
      >
        <ProductBars rows={productRows()} days={days()} />
      </Section>

      <Section
        id="unusual"
        title="Unusual days"
        note="Days in the last two weeks when a metric ran at 3× its usual level or more."
      >
        <SpikeList spikes={data().spikes} accountName={name} />
      </Section>

      <Section
        title="Resources"
        note="The 40 resources whose usage is worth the most at list price, from the last 30 days."
      >
        <ResourceTable rows={data().resources.map((r) => ({ ...r, accountName: name(r.account) }))} showAccount />
      </Section>
    </>
  )
}
