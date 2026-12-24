import { Link } from '@tanstack/solid-router'
import { For, Show, type JSX } from 'solid-js'
import { ago, usd } from '~/lib/format'
import { logoMark } from '~/lib/logo'
import { ZoneProvider } from './Time'
import { SyncButton } from './ui'

export type RailAccount = {
  id: string
  name: string
  bill: { base: number; usage: number; total: number }
  cycle: { elapsed: number; end: string; lengthDays: number }
}
export type LastRun = { finished_at: string; errors: string } | null

export function Shell(props: {
  accounts: RailAccount[]
  lastRun: LastRun
  now: number
  openAlerts?: number
  zone: string
  children: JSX.Element
}) {
  const errors = () => (props.lastRun ? (JSON.parse(props.lastRun.errors) as string[]) : [])
  return (
    <div class="min-h-screen lg:grid lg:grid-cols-[256px_minmax(0,1fr)]">
      <aside class="border-b lg:border-b-0 lg:border-r bg-surface lg:sticky lg:top-0 lg:h-screen flex flex-col">
        <div class="px-5 pt-5 pb-3">
          <Link to="/" class="inline-flex items-center gap-2 font-semibold text-[17px] tracking-[-0.01em]">
            <svg
              width="26"
              height="26"
              viewBox="0 0 64 64"
              aria-hidden="true"
              innerHTML={logoMark('currentColor', 'none', 'rail')}
            />
            Cloudflare usage
          </Link>
          <nav class="-mx-2 mt-3 flex gap-1 overflow-x-auto text-[14px] lg:mt-4 lg:flex-col">
            <NavItem to="/" label="Overview" />
            <NavItem to="/insights" label="Insights" />
            <NavItem to="/hotspots" label="Hotspots" />
            <NavItem to="/alerts" label="Alerts" badge={props.openAlerts} />
            <NavItem to="/settings" label="Settings" />
          </nav>
        </div>
        <h2 class="hidden lg:block px-5 mt-4 mb-1 text-[13px] text-ink-3">Accounts this cycle</h2>
        <ul class="px-3 pb-3 flex lg:flex-col gap-1 overflow-x-auto">
          <For each={props.accounts}>
            {(a) => (
              <li class="min-w-[180px] lg:min-w-0">
                <Link
                  to="/accounts/$id"
                  params={{ id: a.id }}
                  class="block rounded-md px-2.5 py-2 hover:bg-wash"
                  activeProps={{ class: 'bg-wash' }}
                >
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="truncate text-[14px]">{a.name}</span>
                    <span class="readout text-[17px]">{usd(a.bill.total)}</span>
                  </div>
                  <div class="mt-2 flex items-center gap-2" title="How far the billing cycle has run">
                    <div class="h-[5px] flex-1 rounded-full bg-rule overflow-hidden">
                      <div class="h-full rounded-full bg-ink-3" style={{ width: `${a.cycle.elapsed * 100}%` }} />
                    </div>
                    <span class="text-[11.5px] text-ink-2 whitespace-nowrap">
                      Day {Math.max(1, Math.ceil(a.cycle.elapsed * a.cycle.lengthDays))} of{' '}
                      {Math.round(a.cycle.lengthDays)}
                    </span>
                  </div>
                  <div class="mt-1 text-[12px] text-ink-3">
                    <Show when={a.bill.usage >= 0.005} fallback="Plans only so far">
                      <span class="text-critical font-medium">+{usd(a.bill.usage)} usage</span>
                    </Show>
                    , renews{' '}
                    {new Date(a.cycle.end).toLocaleDateString('en', {
                      month: 'short',
                      day: 'numeric',
                      timeZone: 'UTC',
                    })}
                  </div>
                </Link>
              </li>
            )}
          </For>
        </ul>
        <div class="hidden lg:block mt-auto px-5 py-4 text-[12px] text-ink-3 border-t">
          <div class="flex items-center justify-between gap-2">
            <span>Data read {ago(props.lastRun?.finished_at, props.now)}</span>
            <SyncButton label="Sync" />
          </div>
          <Show when={errors().length}>
            <details class="mt-1 text-critical">
              <summary class="cursor-pointer">{errors().length} errors in the last sync</summary>
              <ul class="mt-1 text-ink-2 break-words">
                <For each={errors()}>{(e) => <li class="mt-1">{e}</li>}</For>
              </ul>
            </details>
          </Show>
        </div>
      </aside>
      <main class="min-w-0 px-4 sm:px-8 xl:px-12 pt-7 pb-16 max-w-[1240px]">
        <ZoneProvider zone={props.zone}>{props.children}</ZoneProvider>
      </main>
    </div>
  )
}

function NavItem(props: {
  to: '/' | '/insights' | '/hotspots' | '/alerts' | '/settings'
  label: string
  badge?: number
}) {
  return (
    <Link
      to={props.to}
      class="rounded-md px-2 py-1 whitespace-nowrap text-ink-2 hover:text-ink hover:bg-wash"
      activeProps={{ class: 'text-ink font-medium bg-wash' }}
      activeOptions={{ exact: true }}
    >
      {props.label}
      <Show when={props.badge}>
        <span class="ml-1.5 rounded-full bg-critical px-1.5 text-[11.5px] font-medium text-white" title="Open alerts">
          {props.badge}
        </span>
      </Show>
    </Link>
  )
}

export function Section(props: {
  id?: string
  title: string
  note?: JSX.Element
  aside?: JSX.Element
  children: JSX.Element
  class?: string
}) {
  return (
    <section id={props.id} class={`mt-12 scroll-mt-6 ${props.class ?? ''}`}>
      <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b pb-2 mb-5">
        <div>
          <h2 class="text-[19px] font-semibold tracking-[-0.01em]">{props.title}</h2>
          <Show when={props.note}>
            <p class="text-[13.5px] text-ink-2 max-w-[70ch]">{props.note}</p>
          </Show>
        </div>
        {props.aside}
      </div>
      {props.children}
    </section>
  )
}
