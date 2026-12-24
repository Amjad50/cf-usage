import { createFileRoute } from '@tanstack/solid-router'
import { For, Show, createMemo } from 'solid-js'
import { BurnUp, InvoiceBars, ProductBars } from '~/components/charts'
import { Meter } from '~/components/Meter'
import { KIND_LABELS, ResourceTable } from '~/components/ResourceTable'
import { Section, Shell } from '~/components/Shell'
import { Attention, SpikeList, SyncButton } from '~/components/ui'
import { day, daysBetween, lastDays, num, usd } from '~/lib/format'
import { getAccount } from '~/server/api'

export const Route = createFileRoute('/accounts/$id')({
  loader: ({ params }) => getAccount({ data: params.id }),
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.account.name ?? 'Account'}, Cloudflare usage` }] }),
  component: AccountPage,
})

function AccountPage() {
  const data = Route.useLoaderData()
  const a = () => data().account
  const cycleDays = createMemo(() => daysBetween(a().cycle.start.slice(0, 10), dayBefore(a().cycle.end)))
  const idleByKind = createMemo(() => {
    const out = new Map<string, ReturnType<typeof data>['idle']>()
    for (const r of data().idle) out.set(r.kind, [...(out.get(r.kind) ?? []), r])
    return [...out]
  })
  const meters = createMemo(() => {
    const big = (m: { projected: number; included: number; usd: number }) =>
      m.projected / m.included >= 0.02 || m.usd > 0
    return { main: data().meters.filter(big), small: data().meters.filter((m) => !big(m)) }
  })
  const soon = createMemo(() => {
    const limit = new Date(data().now + 60 * 86_400_000).toISOString().slice(0, 10)
    return data().domains.filter((d) => d.expires && d.expires <= limit)
  })

  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <header class="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-x-10 gap-y-6">
        <div>
          <div class="flex flex-wrap items-center gap-3">
            <h1 class="text-[30px] font-semibold tracking-[-0.015em] leading-tight">{a().name}</h1>
            <SyncButton account={a().id} />
          </div>
          <p class="mt-1 text-[14px] text-ink-2">
            {a()
              .plans.map((p) => `${p.name} ${usd(p.price, 0)}`)
              .join(', ')}
            . Cycle {day(a().cycle.start.slice(0, 10))} to {day(dayBefore(a().cycle.end))}, day{' '}
            {Math.max(1, Math.ceil(a().cycle.elapsed * a().cycle.lengthDays))} of {Math.round(a().cycle.lengthDays)}.
          </p>
          <div class="mt-5 flex flex-wrap items-baseline gap-x-4">
            <span class="readout text-[56px]">{usd(a().bill.total)}</span>
            <span class="text-[15px] text-ink-2">
              projected: {usd(a().bill.base)} plans +{' '}
              <span class={a().bill.usage >= 0.5 ? 'text-critical font-medium' : ''}>{usd(a().bill.usage)} usage</span>,
              before tax
            </span>
          </div>
        </div>
        <Show when={a().invoices.length}>
          <div>
            <h2 class="text-[13px] text-ink-2">Invoices, tax included. Amber: more than the plans.</h2>
            <InvoiceBars invoices={a().invoices} plans={a().bill.base} />
          </div>
        </Show>
      </header>

      <Section title="Needs attention" note="Findings come from reviews. Checks run on every sync.">
        <Attention insights={data().insights} flags={data().flags} resourceName={(i) => data().insightNames[i.id]} />
      </Section>

      <Section
        title="Allowances"
        note="Solid bar: used this cycle. Hatched: where a typical day of the last week (the median) ends the cycle. Tall tick: the allowance. Short tick: where even use would be today."
      >
        <div class="grid md:grid-cols-2 gap-x-12 divide-y md:divide-y-0">
          <For each={meters().main}>{(m) => <Meter m={m} endLabel={day(dayBefore(a().cycle.end))} />}</For>
        </div>
        <Show when={meters().small.length}>
          <details class="mt-2">
            <summary class="cursor-pointer text-[13.5px] text-ink-2 hover:text-ink">
              {meters().small.length} more under 2% of their allowance
            </summary>
            <div class="grid md:grid-cols-2 gap-x-12">
              <For each={meters().small}>{(m) => <Meter m={m} endLabel={day(dayBefore(a().cycle.end))} />}</For>
            </div>
          </details>
        </Show>
      </Section>

      <Show when={data().burn.length}>
        <Section
          title="Through the cycle"
          note="Cumulative use against the allowance (dotted). Dashed: the projection at a typical day of the last week."
        >
          <div class="grid md:grid-cols-2 gap-x-10 gap-y-6">
            <For each={data().burn}>
              {(b) => (
                <div>
                  <h3 class="text-[14px]">{b.label}</h3>
                  <BurnUp
                    label={b.label}
                    points={b.points}
                    cycleDays={cycleDays()}
                    included={b.included}
                    projected={b.projected}
                  />
                </div>
              )}
            </For>
          </div>
        </Section>
      </Show>

      <Section title="Usage at list price" note="What each day would cost with no free allowance.">
        <ProductBars rows={data().productDays} days={lastDays(data().now, 60)} />
      </Section>

      <Section title="Unusual days">
        <SpikeList spikes={data().spikes} />
      </Section>

      <Section title="Resources" note="Monthly usage at list price, from the last 30 days.">
        <ResourceTable rows={data().resources} />
      </Section>

      <Section
        title="Idle"
        note="Deployed, but no traffic in 30 days. Candidates to delete; they cost nothing unless they store data."
      >
        <Show when={data().idle.length} fallback={<p class="text-ink-2">Everything deployed had traffic.</p>}>
          <dl class="grid gap-4">
            <For each={idleByKind()}>
              {([kind, items]) => (
                <div>
                  <dt class="text-[13.5px] text-ink-2">
                    {KIND_LABELS[kind] ?? kind}, {items.length}
                  </dt>
                  <dd class="mt-1 text-[14px] leading-relaxed">
                    <For each={items}>
                      {(r, i) => (
                        <>
                          {i() ? ', ' : ''}
                          <span class="break-all">{r.name}</span>
                          <Show when={r.storedGb >= 0.01}>
                            <span class="text-ink-3"> ({num(r.storedGb)} GB)</span>
                          </Show>
                        </>
                      )}
                    </For>
                  </dd>
                </div>
              )}
            </For>
          </dl>
        </Show>
      </Section>

      <Show when={data().domains.length}>
        <Section title="Domains" note={`${data().domains.length} registered here.`}>
          <Show when={soon().length} fallback={<p class="text-ink-2">None renew in the next 60 days.</p>}>
            <ul class="text-[14px]">
              <For each={soon()}>
                {(d) => (
                  <li>
                    {d.name} renews {day(d.expires)}
                    {d.autoRenew ? '' : ', auto-renew is off'}
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </Section>
      </Show>
    </Shell>
  )
}

// cycle ends are exclusive
const dayBefore = (iso: string) => new Date(Date.parse(iso) - 86_400_000).toISOString().slice(0, 10)
