import { ErrorBoundary, Show, Suspense, createMemo, createSignal, lazy, onMount, type JSX } from 'solid-js'
import {
  areaY,
  barX,
  barY,
  colorLegend,
  defineChart,
  lineY,
  ruleY,
  type ChartPoint,
  type ChartTooltipContentContext,
} from '@tanstack/charts'
import { scaleBand } from '@tanstack/charts/scales/band'
import { scaleLinear } from '@tanstack/charts/scales/linear'
import { scalePoint } from '@tanstack/charts/scales/point'
import { tooltip } from '@tanstack/charts/tooltip'
import { portal } from '@tanstack/charts/tooltip/portal'
import { PRODUCTS } from '~/lib/pricing'
import { day as dayLabel, num, usd } from '~/lib/format'

// @tanstack/charts/solid builds DOM templates at import time, which throws in the Worker, so it's loaded in the browser only.
const Chart = lazy(() => import('@tanstack/charts/solid').then((m) => ({ default: m.Chart })))

function ClientChart(props: { height: number; children: JSX.Element }) {
  const [ready, setReady] = createSignal(false)
  onMount(() => setReady(true))
  return (
    <div style={{ 'min-height': `${props.height}px` }}>
      <Show when={ready()}>
        <ErrorBoundary fallback={(e) => <p class="text-ink-2">This chart failed to load: {String(e?.message ?? e)}</p>}>
          <Suspense>{props.children}</Suspense>
        </ErrorBoundary>
      </Show>
    </div>
  )
}

const quiet = { line: false, ticks: { size: 0 } }
const PRODUCT_LABELS = PRODUCTS.map((p) => p.label)
const PRODUCT_COLORS = PRODUCTS.map((_, i) => `var(--series-${i + 1})`)

const sparseDays = (days: string[], target = 6) => {
  const step = Math.max(1, Math.ceil(days.length / target))
  return days.filter((_, i) => (days.length - 1 - i) % step === 0)
}

const valueAxis = (format: (v: number) => string) => ({
  scale: scaleLinear,
  nice: true,
  grid: true,
  axis: { line: false, ticks: { size: 0, format } },
})

function rowsTooltip<T>(
  value: (d: T) => number,
  format: (v: number) => string,
  skipZero = true,
  label?: string,
  titleOf: (x: string) => string = dayLabel,
) {
  return {
    use: tooltip,
    portal,
    content: (points: readonly ChartPoint[], context: ChartTooltipContentContext) => ({
      title: points[0] ? titleOf(String(context.formatX(points[0].xValue))) : '',
      rows: points
        .filter((p) => !skipZero || value(p.datum as T) > 0)
        .map((p) => ({
          label: (p.datum as { series?: string }).series ?? label ?? p.groupLabel,
          value: format(value(p.datum as T)),
          color: p.color,
          active: p === context.primaryPoint,
        })),
    }),
  }
}

export type ProductDay = { day: string; product: string; usd: number }

export function ProductBars(props: { rows: ProductDay[]; days: string[]; height?: number }) {
  const data = createMemo(() => {
    const byKey = new Map(props.rows.map((r) => [`${r.day}|${r.product}`, r.usd]))
    const present = PRODUCTS.filter((p) => props.rows.some((r) => r.product === p.id))
    return props.days.flatMap((d) =>
      present.map((p) => ({ day: d, product: p.label, usd: byKey.get(`${d}|${p.id}`) ?? 0 })),
    )
  })
  const definition = createMemo(() =>
    defineChart({
      marks: [barY(data(), { x: 'day', y: 'usd', color: 'product', inset: 0.5, maxThickness: 22 })],
      scales: {
        x: {
          scale: () => scaleBand<string>().padding(0.18),
          axis: { ...quiet, ticks: { size: 0, values: sparseDays(props.days), format: dayLabel } },
        },
        y: valueAxis((v) => usd(v, v < 10 ? 2 : 0)),
      },
      color: { domain: PRODUCT_LABELS, range: PRODUCT_COLORS, legend: colorLegend({ placement: 'bottom' }) },
      focus: 'group-x',
      tooltip: rowsTooltip(
        (d: { usd: number }) => d.usd,
        (v) => usd(v),
      ),
    }),
  )
  // a band chart without bars throws
  return (
    <Show
      when={data().length}
      fallback={<p class="text-ink-2">No priced usage in the last {props.days.length} days.</p>}
    >
      <ClientChart height={props.height ?? 280}>
        <Chart
          definition={definition()}
          height={props.height ?? 280}
          ariaLabel="Usage at list price per day, by product"
          class="text-ink-2"
        />
      </ClientChart>
    </Show>
  )
}

export function BurnUp(props: {
  label: string
  points: { day: string; value: number }[]
  cycleDays: string[]
  included: number
  projected: number
}) {
  const definition = createMemo(() => {
    const solid = props.points.map((p) => ({ ...p, series: 'Used' }))
    const last = props.points.at(-1)
    const dashed = last
      ? [
          { ...last, series: 'Projected' },
          { day: props.cycleDays.at(-1)!, value: props.projected, series: 'Projected' },
        ]
      : []
    return defineChart({
      marks: [
        ruleY([props.included], { stroke: 'currentColor', strokeOpacity: 0.55, strokeDasharray: '2 3' }),
        areaY(solid, { x: 'day', y: 'value', fill: 'currentColor', fillOpacity: 0.08 }),
        lineY(solid, { x: 'day', y: 'value', stroke: 'var(--ink)', strokeWidth: 2 }),
        lineY(dashed, {
          x: 'day',
          y: 'value',
          stroke: props.projected > props.included ? 'var(--critical)' : 'var(--ink-3)',
          strokeWidth: 2,
          strokeDasharray: '5 4',
        }),
      ],
      scales: {
        x: {
          scale: scalePoint<string>().domain(props.cycleDays),
          axis: { ...quiet, ticks: { size: 0, values: sparseDays(props.cycleDays, 4), format: dayLabel } },
        },
        y: { ...valueAxis(num), domain: [0, Math.max(props.included, props.projected, last?.value ?? 0) * 1.05] },
      },
      focus: 'nearest-x',
      tooltip: rowsTooltip((d: { value: number }) => d.value, num, false),
    })
  })
  return (
    <ClientChart height={190}>
      <Chart
        definition={definition()}
        height={190}
        ariaLabel={`${props.label} used through the cycle`}
        class="text-ink-2"
      />
    </ClientChart>
  )
}

export function DailyArea(props: {
  label: string
  points: { day: string; value: number }[]
  days: string[]
  format?: (v: number) => string
  color?: string
}) {
  const definition = createMemo(() => {
    const byDay = new Map(props.points.map((p) => [p.day, p.value]))
    const data = props.days.map((d) => ({ day: d, value: byDay.get(d) ?? 0 }))
    const color = props.color ?? 'var(--series-1)'
    return defineChart({
      marks: [
        areaY(data, { x: 'day', y: 'value', fill: color, fillOpacity: 0.16 }),
        lineY(data, { x: 'day', y: 'value', stroke: color, strokeWidth: 1.75 }),
      ],
      scales: {
        x: {
          scale: scalePoint<string>().domain(props.days),
          axis: { ...quiet, ticks: { size: 0, values: sparseDays(props.days, 4), format: dayLabel } },
        },
        y: valueAxis(props.format ?? num),
      },
      focus: 'nearest-x',
      tooltip: rowsTooltip((d: { value: number }) => d.value, props.format ?? num, false, props.label),
    })
  })
  return (
    <ClientChart height={150}>
      <Chart definition={definition()} height={150} ariaLabel={`${props.label} per day`} class="text-ink-2" />
    </ClientChart>
  )
}

export function InvoiceBars(props: { invoices: { date: string; amount: number }[]; plans: number }) {
  const definition = createMemo(() => {
    const data = [...props.invoices]
      .reverse()
      .map((i, n) => ({ key: `${i.date}-${n}`, day: i.date, amount: i.amount, series: 'Invoice' }))
    return defineChart({
      marks: [
        barY(data, {
          x: 'day',
          y: 'amount',
          key: 'key',
          fill: (d) => (d.amount > props.plans * 1.08 + 0.5 ? 'var(--warn)' : 'var(--ink-3)'),
          maxThickness: 18,
          radius: 2,
        }),
      ],
      scales: {
        x: {
          scale: () => scaleBand<string>().padding(0.3),
          axis: {
            ...quiet,
            ticks: {
              size: 0,
              values: sparseDays(
                data.map((d) => d.day),
                4,
              ),
              format: dayLabel,
            },
          },
        },
        y: valueAxis((v) => usd(v, 0)),
      },
      focus: 'nearest-x',
      tooltip: rowsTooltip(
        (d: { amount: number }) => d.amount,
        (v) => usd(v),
        false,
      ),
    })
  })
  return (
    <ClientChart height={150}>
      <Chart definition={definition()} height={150} ariaLabel="Invoices" class="text-ink-2" />
    </ClientChart>
  )
}

const hourLabel = (iso: string) =>
  new Date(iso).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', timeZone: 'UTC' }) + ' UTC'

export function HourlyLine(props: {
  label: string
  points: { hour: string; value: number }[]
  color?: string
  format?: (v: number) => string
}) {
  const definition = createMemo(() => {
    const hours = props.points.map((p) => p.hour)
    const color = props.color ?? 'var(--series-1)'
    return defineChart({
      marks: [
        areaY(props.points, { x: 'hour', y: 'value', fill: color, fillOpacity: 0.12 }),
        lineY(props.points, { x: 'hour', y: 'value', stroke: color, strokeWidth: 1.5 }),
      ],
      scales: {
        x: {
          scale: scalePoint<string>().domain(hours),
          axis: {
            ...quiet,
            ticks: {
              size: 0,
              values: hours.filter((h) => h.includes('T00:00')),
              format: (h: string) => dayLabel(h.slice(0, 10)),
            },
          },
        },
        y: valueAxis(props.format ?? num),
      },
      focus: 'nearest-x',
      tooltip: rowsTooltip((d: { value: number }) => d.value, props.format ?? num, false, props.label, hourLabel),
    })
  })
  return (
    <ClientChart height={170}>
      <Chart
        definition={definition()}
        height={170}
        ariaLabel={`${props.label} per hour, last 7 days`}
        class="text-ink-2"
      />
    </ClientChart>
  )
}

export function BarsH(props: {
  rows: { label: string; value: number; detail: string }[]
  label: string
  color?: string
  format?: (v: number) => string
}) {
  const height = () => Math.max(120, props.rows.length * 30 + 30)
  const definition = createMemo(() =>
    defineChart({
      marks: [
        barX(props.rows, {
          x: 'value',
          y: 'label',
          key: 'label',
          fill: props.color ?? 'var(--series-1)',
          maxThickness: 20,
          radius: 3,
        }),
      ],
      scales: {
        x: {
          ...valueAxis(props.format ?? num),
          axis: { line: false, ticks: { size: 0, format: props.format ?? num } },
        },
        y: {
          scale: () => scaleBand<string>().padding(0.25),
          axis: { ...quiet, ticks: { size: 0, format: (l: string) => (l.length > 34 ? `${l.slice(0, 33)}…` : l) } },
        },
      },
      focus: 'nearest-y',
      tooltip: {
        use: tooltip,
        portal,
        content: (points: readonly ChartPoint[]) => ({
          rows: points.map((p) => {
            const r = p.datum as { label: string; detail: string }
            return { label: r.label, value: r.detail, color: p.color }
          }),
        }),
      },
    }),
  )
  return (
    <ClientChart height={height()}>
      <Chart definition={definition()} height={height()} ariaLabel={props.label} class="text-ink-2" />
    </ClientChart>
  )
}
