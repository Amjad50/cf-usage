import { createFileRoute } from '@tanstack/solid-router'
import { For, Show } from 'solid-js'
import { Section, Shell } from '~/components/Shell'
import { AccountChip, InsightCard, Pill } from '~/components/ui'
import { getInsights } from '~/server/api'

export const Route = createFileRoute('/insights')({
  loader: () => getInsights(),
  head: () => ({ meta: [{ title: 'Insights, Cloudflare usage' }] }),
  component: InsightsPage,
})

const GROUPS = [
  { status: 'open', title: 'Open', note: 'Costs money now, or will as usage grows.' },
  { status: 'watching', title: 'Watching', note: 'Fixed or quiet for now; check it does not come back.' },
  { status: 'fixed', title: 'Fixed', note: 'Confirmed fixed in the data.' },
] as const

function InsightsPage() {
  const data = Route.useLoaderData()
  const name = (id: string | null) => data().accounts.find((a) => a.id === id)?.name
  return (
    <Shell accounts={data().accounts} lastRun={data().lastRun} now={data().now} openAlerts={data().openAlerts}>
      <h1 class="text-[30px] font-semibold tracking-[-0.015em]">Insights</h1>
      <p class="mt-1 text-[14.5px] text-ink-2 max-w-[70ch]">
        Findings from reviews of the usage data and the code, with the cause and the fix.
      </p>
      <Section title="Reviews" note="Started with the start_review MCP tool. Each one covers the time since the last.">
        <Show
          when={data().reviews.length}
          fallback={
            <p class="text-ink-2">No reviews yet. Connect Claude to /mcp and ask it to run the review prompt.</p>
          }
        >
          <ul class="divide-y">
            <For each={data().reviews}>
              {(r) => (
                <li class="py-3 grid gap-1">
                  <div class="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
                    <Pill tone={r.finished_at ? 'green' : 'amber'}>{r.finished_at ? 'Finished' : 'Not finished'}</Pill>
                    <span>
                      {new Date(r.started_at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}
                    </span>
                    <AccountChip name={r.client} />
                  </div>
                  <Show when={r.summary}>
                    <p class="text-[14px] max-w-[80ch] whitespace-pre-line">{r.summary}</p>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Section>

      <For each={GROUPS}>
        {(g) => {
          const items = () => data().insights.filter((i) => i.status === g.status)
          return (
            <Show when={items().length}>
              <Section title={g.title} note={g.note}>
                <div class="divide-y">
                  <For each={items()}>
                    {(i) => <InsightCard i={i} accountName={name(i.account_id)} resourceName={data().names[i.id]} />}
                  </For>
                </div>
              </Section>
            </Show>
          )
        }}
      </For>
      <Section title="MCP calls" note="Every MCP tool call, newest first.">
        <Show when={data().calls.length} fallback={<p class="text-ink-2">No MCP calls yet.</p>}>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[640px] text-[13px]">
              <thead>
                <tr class="border-b text-left text-ink-3">
                  <th class="py-1.5 pr-4 font-normal">When</th>
                  <th class="py-1.5 pr-4 font-normal">Client</th>
                  <th class="py-1.5 pr-4 font-normal">Tool</th>
                  <th class="py-1.5 font-normal">Arguments</th>
                </tr>
              </thead>
              <tbody>
                <For each={data().calls}>
                  {(c) => (
                    <tr class="border-b align-top">
                      <td class="py-1.5 pr-4 whitespace-nowrap text-ink-2">
                        {new Date(c.at).toLocaleString('en', { dateStyle: 'short', timeStyle: 'short' })}
                      </td>
                      <td class="py-1.5 pr-4 whitespace-nowrap">{c.client}</td>
                      <td class="py-1.5 pr-4 whitespace-nowrap">
                        {c.tool}
                        <Show when={!c.ok}>
                          {' '}
                          <Pill tone="red">failed</Pill>
                        </Show>
                      </td>
                      <td class="py-1.5 text-ink-2 break-all">{c.args}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </Section>

      <Show when={!data().insights.length}>
        <p class="mt-8 text-ink-2">No insights yet. Reviews over MCP add them.</p>
      </Show>
    </Shell>
  )
}
