import { Link, createFileRoute, useRouter } from '@tanstack/solid-router'
import { For, Show } from 'solid-js'
import { Section, Shell } from '~/components/Shell'
import { Time } from '~/components/Time'
import { AccountChip, ActionButton, DeletedPill, Pill } from '~/components/ui'
import { ago } from '~/lib/format'
import { factsOf } from '~/server/alert-email'
import { money, type Incident } from '~/server/alert-rules'
import { checkNow, getAlerts, muteIncident } from '~/server/api'

export const Route = createFileRoute('/alerts')({
  loader: () => getAlerts(),
  head: () => ({ meta: [{ title: 'Alerts, Cloudflare usage' }] }),
  component: AlertsPage,
})

const SEV = { high: 'red', medium: 'orange', low: 'slate' } as const
const RULE: Record<Incident['rule'], string> = {
  runaway: 'Runaway',
  running: 'Left running',
  billed: 'Billed',
  projected: 'Projected',
  health: 'Alerts health',
}

function AlertsPage() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const accountName = (id: string) => data().accounts.find((a) => a.id === id)?.name
  const live = () => data().incidents.filter((i) => i.status !== 'closed')
  const closed = () => data().incidents.filter((i) => i.status === 'closed')
  const s = () => data().settings

  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <h1 class="text-[30px] font-semibold tracking-[-0.015em]">Alerts</h1>
      <p class="mt-1 text-[14.5px] text-ink-2 max-w-[74ch]">
        Checked every hour. An email goes out when usage starts to cost money: something runs away (the bigger the
        possible bill, the sooner it fires), a container runs longer than {s().containerHours} hours, Cloudflare starts
        billing, or the cycle is projected past the minimum. One email per incident, again only if its cost doubles; it
        closes quietly once it stops for 6 hours.
      </p>

      <div class="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px] text-ink-2">
        <span>
          Last check {ago(data().check?.at, data().now)}
          <Show when={data().check}>
            {(c) => (
              <>
                , {c().firing} firing
                <Show when={c().errors.length}>
                  , <span class="text-critical">{c().errors.length} errors</span>
                </Show>
              </>
            )}
          </Show>
        </span>
        <ActionButton
          label="Check now"
          busy="Checking…"
          title="Run the hourly check now: reads the last day from Cloudflare (10 to 20 seconds)"
          run={async () => {
            const r = await checkNow()
            await router.invalidate()
            return r.errors.length ? `Checked with ${r.errors.length} errors` : `Checked, ${r.emailed} emailed`
          }}
        />
      </div>
      <Show when={data().check?.errors.length}>
        <details class="mt-2 text-[13px] text-critical">
          <summary class="cursor-pointer">Errors in the last check</summary>
          <ul class="mt-1 text-ink-2 break-words">
            <For each={data().check!.errors}>{(e) => <li class="mt-1">{e}</li>}</For>
          </ul>
        </details>
      </Show>
      <Show when={!s().recipients.length}>
        <p class="mt-4 rounded-md border border-warn bg-wash px-3 py-2 text-[14px]">
          No recipients yet: alerts show on this page but nobody is emailed. Add an address in{' '}
          <Link to="/settings" hash="alerts" class="link">
            Settings
          </Link>
          .
        </p>
      </Show>

      <Section title="Firing now" note="Open and muted incidents. Mute stops the emails, not the check.">
        <Show when={live().length} fallback={<p class="text-[14px] text-ink-2">Nothing is firing.</p>}>
          <ul class="grid gap-3">
            <For each={live()}>
              {(i) => <IncidentCard i={i} account={accountName(i.account_id)} now={data().now} />}
            </For>
          </ul>
        </Show>
      </Section>

      <Section title="Closed" note="Incidents of the last 30 days that stopped.">
        <Show when={closed().length} fallback={<p class="text-[14px] text-ink-2">None yet.</p>}>
          <table class="w-full text-[13.5px]">
            <thead class="text-left text-ink-3 text-[12.5px]">
              <tr>
                <th class="py-1.5 font-normal">Incident</th>
                <th class="py-1.5 font-normal">Opened</th>
                <th class="py-1.5 font-normal">Closed</th>
                <th class="py-1.5 font-normal">Emailed</th>
              </tr>
            </thead>
            <tbody>
              <For each={closed()}>
                {(i) => (
                  <tr id={`incident-${i.id}`} class="border-t align-top">
                    <td class="py-2 pr-4">
                      <IncidentTitle i={i} /> {i.deleted && <DeletedPill />}
                    </td>
                    <td class="py-2 pr-4 whitespace-nowrap">
                      <Time at={i.opened_at} />
                    </td>
                    <td class="py-2 pr-4 whitespace-nowrap">{i.closed_at && <Time at={i.closed_at} />}</td>
                    <td class="py-2 whitespace-nowrap">{i.emailed_at ? 'Yes' : 'No'}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </Section>

      <Section title="Emails sent" note="The last 20.">
        <Show when={data().emails.length} fallback={<p class="text-[14px] text-ink-2">None yet.</p>}>
          <ul class="grid gap-2 text-[13.5px]">
            <For each={data().emails}>
              {(e) => (
                <li class="flex flex-wrap gap-x-3">
                  <span class="text-ink-3 whitespace-nowrap">{ago(e.at, data().now)}</span>
                  <span>{e.subject}</span>
                  <span class="text-ink-3">to {e.recipients}</span>
                  <Show when={!e.ok}>
                    <span class="text-critical">failed: {e.error}</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Section>
    </Shell>
  )
}

// to the resource, or the account when the alert has none; health alerts have neither
function IncidentTitle(props: { i: Incident }) {
  return (
    <Show when={props.i.account_id !== '-'} fallback={props.i.title}>
      <Show
        when={props.i.kind && props.i.resource}
        fallback={
          <Link to="/accounts/$id" params={{ id: props.i.account_id }} class="link">
            {props.i.title}
          </Link>
        }
      >
        <Link
          to="/r/$account/$kind/$id"
          params={{ account: props.i.account_id, kind: props.i.kind!, id: props.i.resource! }}
          class="link"
        >
          {props.i.title}
        </Link>
      </Show>
    </Show>
  )
}

function IncidentCard(props: { i: Incident & { deleted: boolean }; account?: string; now: number }) {
  const router = useRouter()
  const mute = async (mode: 'cycle' | 'double' | 'unmute') => {
    await muteIncident({ data: { id: props.i.id!, mode } })
    await router.invalidate()
  }
  const btn = 'rounded-md border px-2.5 py-1 text-[12.5px] font-medium text-ink-2 hover:bg-wash'
  return (
    <li id={`incident-${props.i.id}`} class="rounded-lg border bg-surface p-4 scroll-mt-6 target:border-ink">
      <div class="flex flex-wrap items-center gap-2">
        <Pill tone={SEV[props.i.severity]} dot>
          {RULE[props.i.rule]}
        </Pill>
        <Show when={props.account}>{(a) => <AccountChip name={a()} />}</Show>
        <Show when={props.i.deleted}>
          <DeletedPill />
        </Show>
        <Show when={props.i.status === 'muted'}>
          <Pill tone="slate">
            <Show when={props.i.mute_until} fallback={`Muted unless it reaches ${money(props.i.mute_below ?? 0)}`}>
              {(at) => (
                <>
                  Muted until <Time at={at()} day />
                </>
              )}
            </Show>
          </Pill>
        </Show>
      </div>
      <h3 class="mt-2 text-[16px] font-semibold">
        <IncidentTitle i={props.i} />
      </h3>
      <Show when={factsOf(props.i).length}>
        <dl class="mt-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
          <For each={factsOf(props.i)}>
            {([label, value]) => (
              <div class="rounded-md bg-wash px-3 py-2">
                <dt class="text-[12px] text-ink-3">{label}</dt>
                <dd class="readout text-[17px] mt-0.5">{value}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
      <p class="mt-3 text-[14px] text-ink-2 max-w-[80ch]">{props.i.body}</p>
      <div class="mt-3 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
        <span>
          Opened {ago(props.i.opened_at, props.now)},{' '}
          {props.i.emailed_at ? `emailed ${ago(props.i.emailed_at, props.now)}` : 'not emailed'}
        </span>
        <span class="grow" />
        <Show
          when={props.i.status === 'open'}
          fallback={
            <button type="button" class={btn} onClick={() => mute('unmute')}>
              Unmute
            </button>
          }
        >
          <button type="button" class={btn} onClick={() => mute('double')} title="Email again only if the cost doubles">
            Mute unless it doubles
          </button>
          <Show when={props.i.rule !== 'health'}>
            <button
              type="button"
              class={btn}
              onClick={() => mute('cycle')}
              title="No emails until this billing cycle ends"
            >
              Mute for this cycle
            </button>
          </Show>
        </Show>
      </div>
    </li>
  )
}
