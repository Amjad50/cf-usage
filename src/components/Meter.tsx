import { Link } from '@tanstack/solid-router'
import { For, Show } from 'solid-js'
import { num, pct, usd } from '~/lib/format'
import { PRODUCTS, metricColor, productOf } from '~/lib/pricing'
import { AccountChip, Pill } from './ui'

export type MeterData = {
  account: string
  metric: string
  label: string
  used: number
  projected: number
  included: number
  elapsed: number | null
  perDay: boolean
  usd: number
  top: { kind: string; resource: string; name: string; share: number }[]
}

const TRACK_MAX = 3

// Solid: used. Hatched: projected. Tall tick: allowance. Short tick: even use up to today.
export function Meter(props: { m: MeterData; account?: string; endLabel?: string }) {
  const span = () => Math.min(TRACK_MAX, Math.max(1, props.m.projected / props.m.included))
  const at = (x: number) => `${Math.min(100, (x / (props.m.included * span())) * 100)}%`
  const over = () => props.m.projected > props.m.included || props.m.usd >= 0.005
  const ratio = () => props.m.used / props.m.included
  const projectedRatio = () => props.m.projected / props.m.included
  const ahead = () => props.m.elapsed != null && ratio() > props.m.elapsed * 1.1
  const color = () => metricColor(props.m.metric)
  const product = () => PRODUCTS.find((p) => p.id === productOf(props.m.metric))!.label

  return (
    <div class="grid gap-1.5 py-3">
      <div class="flex items-baseline justify-between gap-4">
        <div class="min-w-0 grid gap-1">
          <div class="text-[14.5px] font-medium leading-tight truncate">{props.m.label}</div>
          <div class="flex flex-wrap gap-1.5">
            <Pill tone={color()}>{product()}</Pill>
            <Show when={props.account}>
              <AccountChip name={props.account!} />
            </Show>
          </div>
        </div>
        <div class={`readout text-[28px] shrink-0 ${over() ? 'text-critical' : ''}`}>
          {ratio() >= 10 ? `${num(ratio())}×` : pct(ratio())}
        </div>
      </div>

      <div
        class="relative h-[14px]"
        role="img"
        aria-label={`${props.m.label}: ${pct(ratio())} used, ${pct(projectedRatio())} projected`}
      >
        <div class="absolute inset-x-0 top-[3px] h-2 rounded-[2px] bg-wash overflow-hidden">
          <div
            class="absolute inset-y-0 left-0 hatch"
            style={{ width: at(props.m.projected), color: over() ? 'var(--critical)' : color() }}
          />
          <div class="absolute inset-y-0 left-0" style={{ width: at(props.m.used), background: color() }} />
        </div>
        <div
          class="absolute top-0 bottom-0 w-[2px] -ml-px bg-ink"
          style={{ left: at(props.m.included) }}
          title="The allowance"
        />
        <Show when={props.m.elapsed != null}>
          <div
            class={`absolute top-[11px] h-[6px] w-[2px] -ml-px ${ahead() ? 'bg-critical' : 'bg-ink-2'}`}
            style={{ left: at(props.m.elapsed! * props.m.included) }}
            title="Where even use would be today"
          />
        </Show>
      </div>

      <div class="flex flex-wrap items-baseline justify-between gap-x-4 text-[12.5px] text-ink-2">
        <span>
          {num(props.m.used)} of {num(props.m.included)}
          {props.m.perDay ? ' this cycle (10K a day, pooled)' : ''}
        </span>
        <span class={over() ? 'text-critical font-medium' : ''}>
          <Show
            when={props.m.elapsed != null}
            fallback={props.m.usd >= 0.005 ? `bills about ${usd(props.m.usd)}` : 'within the allowance'}
          >
            {projectedRatio() >= 10 ? `${num(projectedRatio())}×` : pct(projectedRatio())} by{' '}
            {props.endLabel ?? 'cycle end'}
            <Show when={over()}>, bills about {usd(props.m.usd)}</Show>
          </Show>
        </span>
      </div>

      <Show when={props.m.top.length}>
        <div class="text-[12.5px] text-ink-3 truncate">
          Most from{' '}
          <For each={props.m.top}>
            {(t, i) => (
              <>
                {i() ? ', ' : ''}
                <Link
                  to="/r/$account/$kind/$id"
                  params={{ account: props.m.account, kind: t.kind, id: t.resource }}
                  class="link text-ink-2"
                >
                  {t.name}
                </Link>{' '}
                {pct(t.share)}
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}
