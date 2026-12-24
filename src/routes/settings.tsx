import { createFileRoute, useRouter } from '@tanstack/solid-router'
import { For, Show, createMemo, createSignal, onMount, type JSX } from 'solid-js'
import { createStore } from 'solid-js/store'
import { Section, Shell } from '~/components/Shell'
import { browserZone } from '~/components/Time'
import { ActionButton, Pill, SyncButton } from '~/components/ui'
import { ago } from '~/lib/format'
import { PERMISSIONS, tokenUrl } from '~/lib/permissions'
import { getSettingsPage, getTokenCheck, saveAccounts, saveAlertSettings, saveZone, sendTestEmail } from '~/server/api'
import type { AccountConfig } from '~/server/settings'

export const Route = createFileRoute('/settings')({
  loader: () => getSettingsPage(),
  head: () => ({ meta: [{ title: 'Settings, Cloudflare usage' }] }),
  component: SettingsPage,
})

const SYNC_OPTIONS = [
  [1, 'Every hour'],
  [3, 'Every 3 hours'],
  [6, 'Every 6 hours'],
  [12, 'Every 12 hours'],
  [24, 'Once a day'],
  [0, 'Only when I click Sync'],
] as const

const FIELD = 'block w-full rounded-md border bg-surface px-2.5 py-1.5 text-[14px]'

function SettingsPage() {
  const data = Route.useLoaderData()
  return (
    <Shell
      accounts={data().accounts}
      lastRun={data().lastRun}
      now={data().now}
      openAlerts={data().openAlerts}
      zone={data().zone}
    >
      <h1 class="text-[30px] font-semibold tracking-[-0.015em]">Settings</h1>
      <Accounts />
      <TimeZone />
      <Alerts />
      <Token />
      <Claude />
    </Shell>
  )
}

function SaveForm(props: { save: () => Promise<unknown>; extra?: JSX.Element; children: JSX.Element }) {
  const router = useRouter()
  const [status, setStatus] = createSignal<{ ok: boolean; text: string } | null>(null)
  const submit = async (e: SubmitEvent) => {
    e.preventDefault()
    setStatus(null)
    try {
      await props.save()
      await router.invalidate()
      setStatus({ ok: true, text: 'Saved' })
    } catch (err) {
      setStatus({ ok: false, text: err instanceof Error ? err.message : String(err) })
    }
  }
  return (
    <form onSubmit={submit} onInput={() => setStatus(null)} class="grid gap-4 text-[14px]">
      {props.children}
      <div class="flex flex-wrap items-center gap-3">
        <button type="submit" class="rounded-md bg-ink px-3.5 py-1.5 font-medium text-surface hover:opacity-90">
          Save
        </button>
        {props.extra}
        <Show when={status()}>{(s) => <span class={s().ok ? 'text-good' : 'text-critical'}>{s().text}</span>}</Show>
      </div>
    </form>
  )
}

function Accounts() {
  const data = Route.useLoaderData()
  const [form, setForm] = createStore<Record<string, AccountConfig>>(
    Object.fromEntries(data().syncs.map((s) => [s.id, { name: s.name, syncHours: s.syncHours, alerts: s.alerts }])),
  )
  return (
    <Section
      title="Accounts"
      note="Every account the API token can read. A new one appears after its first sync, which reads the last 90 days."
      aside={<SyncButton />}
    >
      <Show when={data().syncs.length} fallback={<p class="text-ink-2">Nothing synced yet.</p>}>
        <SaveForm save={() => saveAccounts({ data: { ...form } })}>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[640px]">
              <thead class="text-left text-[12.5px] text-ink-3">
                <tr>
                  <th class="pb-1.5 pr-4 font-normal">Name shown here</th>
                  <th class="pb-1.5 pr-4 font-normal">Auto sync</th>
                  <th class="pb-1.5 pr-4 font-normal">Alerts</th>
                  <th class="pb-1.5 font-normal">Last sync</th>
                </tr>
              </thead>
              <tbody>
                <For each={data().syncs}>
                  {(s) => (
                    <tr class="border-t">
                      <td class="py-2 pr-4">
                        <input
                          class={FIELD}
                          aria-label={`Name of ${s.cloudflareName}`}
                          value={form[s.id].name}
                          placeholder={s.cloudflareName}
                          maxlength="60"
                          onInput={(e) => setForm(s.id, 'name', e.currentTarget.value)}
                        />
                      </td>
                      <td class="py-2 pr-4">
                        <select
                          class={FIELD}
                          aria-label={`Auto sync of ${s.cloudflareName}`}
                          onChange={(e) => setForm(s.id, 'syncHours', Number(e.currentTarget.value))}
                        >
                          <For each={SYNC_OPTIONS}>
                            {([hours, label]) => (
                              <option value={hours} selected={form[s.id].syncHours === hours}>
                                {label}
                              </option>
                            )}
                          </For>
                        </select>
                      </td>
                      <td class="py-2 pr-4">
                        <input
                          type="checkbox"
                          class="size-4 align-middle"
                          aria-label={`Alerts for ${s.cloudflareName}`}
                          checked={form[s.id].alerts}
                          onChange={(e) => setForm(s.id, 'alerts', e.currentTarget.checked)}
                        />
                      </td>
                      <td class="py-2 whitespace-nowrap text-ink-2">
                        <span class="mr-3">{ago(s.synced, data().now)}</span>
                        <SyncButton account={s.id} label="Sync" />
                      </td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </SaveForm>
      </Show>
    </Section>
  )
}

function TimeZone() {
  const data = Route.useLoaderData()
  const [zone, setZone] = createSignal(data().zone)
  return (
    <Section
      title="Time zone"
      note="For times on the pages and in emails. Daily totals and billing cycles stay in UTC days, as Cloudflare counts them."
    >
      <SaveForm save={() => saveZone({ data: zone() })}>
        <select
          class={`${FIELD} max-w-[360px]`}
          aria-label="Time zone"
          onChange={(e) => setZone(e.currentTarget.value)}
        >
          <option value="" selected={!zone()}>
            Automatic: {browserZone()} here, UTC in emails
          </option>
          <For each={data().zones}>
            {(z) => (
              <option value={z} selected={zone() === z}>
                {z.replaceAll('_', ' ')}
              </option>
            )}
          </For>
        </select>
      </SaveForm>
    </Section>
  )
}

function Alerts() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const saved = data().alerts
  const [form, setForm] = createStore({
    recipients: saved.recipients.join(', '),
    from: saved.from,
    floorUsd: String(saved.floorUsd),
    containerHours: String(saved.containerHours),
    dailyCap: String(saved.dailyCap),
  })
  const save = () =>
    saveAlertSettings({
      data: {
        recipients: form.recipients.split(/[\s,;]+/).filter(Boolean),
        from: form.from,
        floorUsd: Number(form.floorUsd),
        containerHours: Number(form.containerHours),
        dailyCap: Number(form.dailyCap),
      },
    })
  const field = (
    key: keyof typeof form,
    label: string,
    note: string,
    input: JSX.InputHTMLAttributes<HTMLInputElement>,
  ) => (
    <label>
      <span class="font-medium">{label}</span>
      <span class="mb-1 block text-[12.5px] text-ink-3">{note}</span>
      <input {...input} class={FIELD} value={form[key]} onInput={(e) => setForm(key, e.currentTarget.value)} />
    </label>
  )
  return (
    <Section
      id="alerts"
      title="Email alerts"
      note="Only the addresses here are emailed. Without any, alerts only show on the Alerts page."
    >
      <SaveForm
        save={save}
        extra={
          <ActionButton
            label="Send test email"
            busy="Sending…"
            title="Sends to the saved recipients"
            run={async () => {
              const errors = await sendTestEmail()
              await router.invalidate()
              return errors.length ? `Failed: ${errors.join('; ')}` : 'Sent'
            }}
          />
        }
      >
        <div class="grid gap-4 sm:grid-cols-2">
          {field('recipients', 'Recipients', 'Separate several addresses with commas.', {
            type: 'email',
            multiple: true,
            placeholder: 'you@example.com',
          })}
          {field('from', 'Sender', 'On your own domain, added under Email Service, Email Sending.', {
            type: 'email',
            placeholder: 'alerts@example.com',
          })}
        </div>
        <div class="grid gap-4 sm:grid-cols-3">
          {field('floorUsd', 'Minimum ($)', 'No email below this cost a cycle.', {
            type: 'number',
            min: '0',
            max: '1000',
            step: '0.5',
          })}
          {field('containerHours', 'Container hours', 'A run longer than this is left running.', {
            type: 'number',
            min: '1',
            max: '72',
          })}
          {field('dailyCap', 'Emails a day', 'At most; $50+ and health alerts always go.', {
            type: 'number',
            min: '1',
            max: '24',
          })}
        </div>
      </SaveForm>
    </Section>
  )
}

function Token() {
  const data = Route.useLoaderData()
  const [check, setCheck] = createSignal<Awaited<ReturnType<typeof getTokenCheck>>>()
  const [failed, setFailed] = createSignal(false)
  onMount(() => getTokenCheck().then(setCheck, () => setFailed(true)))
  const lacking = (id: string) => check()?.accounts.filter((a) => a.missing.includes(id)) ?? []
  const state = createMemo(() => {
    const c = check()
    return failed() ? 'The check failed. Reload to try again.' : !c ? 'Checking…' : c.error
  })
  return (
    <Section
      id="token"
      title="Cloudflare API token"
      note="It should be able to read what is listed here, and nothing else."
    >
      <p class="max-w-[74ch] text-[14px] text-ink-2">
        To replace it,{' '}
        <a class="link" href={tokenUrl()} target="_blank" rel="noreferrer">
          create a token with these permissions
        </a>
        , then save it as the secret <code class="text-[13px]">CF_API_TOKEN</code> in{' '}
        <a class="link" href={data().workerUrl} target="_blank" rel="noreferrer">
          this Worker
        </a>
        's settings, under Variables and Secrets.
      </p>
      <Show when={state()}>{(text) => <p class="mt-3 text-[14px] text-ink-2">{text()}</p>}</Show>
      <div class="mt-4 overflow-x-auto">
        <table class="w-full min-w-[560px] text-[13.5px]">
          <thead class="text-left text-[12.5px] text-ink-3">
            <tr>
              <th class="pb-1.5 pr-4 font-normal">Permission (Account, Read)</th>
              <th class="pb-1.5 pr-4 font-normal">Used for</th>
              <th class="pb-1.5 font-normal">Token has it</th>
            </tr>
          </thead>
          <tbody>
            <For each={PERMISSIONS}>
              {(p) => (
                <tr class="border-t align-top">
                  <td class="py-1.5 pr-4">
                    {p.name}
                    <Show when={!p.required}>
                      <span class="text-ink-3"> (optional)</span>
                    </Show>
                  </td>
                  <td class="py-1.5 pr-4 text-ink-2">{p.use}</td>
                  <td class="py-1.5">
                    <Show when={check() && !check()!.error}>
                      <Show
                        when={lacking(p.id).length}
                        fallback={
                          <Pill tone="green" dot>
                            Yes
                          </Pill>
                        }
                      >
                        <Pill
                          tone={p.required ? 'red' : 'slate'}
                          dot
                          title={lacking(p.id)
                            .map((a) => a.name)
                            .join(', ')}
                        >
                          {lacking(p.id).length === check()!.accounts.length
                            ? 'No'
                            : `Not on ${lacking(p.id).length} of ${check()!.accounts.length}`}
                        </Pill>
                      </Show>
                    </Show>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </Section>
  )
}

function Claude() {
  const data = Route.useLoaderData()
  const host = () => new URL(data().origin).host
  return (
    <Section
      id="claude"
      title="Connect Claude"
      note="An MCP server for asking questions, and for reviews whose findings show here."
    >
      <ol class="grid max-w-[74ch] list-decimal gap-2 pl-5 text-[14px] text-ink-2">
        <li>
          The MCP endpoints have to bypass Access; they check their own sign-in. If you didn't use the script for
          sign-in, run it from a clone of the repo:{' '}
          <code class="text-[13px] text-ink">bun scripts/access.ts {host()} you@example.com</code>
        </li>
        <li>
          In Claude, add a custom connector with the URL <code class="text-[13px] text-ink">{data().origin}/mcp</code>{' '}
          and sign in through Access.
        </li>
      </ol>
    </Section>
  )
}
