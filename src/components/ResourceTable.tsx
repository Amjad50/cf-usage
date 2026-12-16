import { Link } from '@tanstack/solid-router'
import {
  createColumnHelper,
  createSortedRowModel,
  createTable,
  rowSortingFeature,
  sortFn_alphanumeric,
  tableFeatures,
} from '@tanstack/solid-table'
import { For, Show, createMemo, createSignal } from 'solid-js'
import { num, pct, usdSmall } from '~/lib/format'
import { kindColor } from '~/lib/pricing'
import { Sparkline } from './Sparkline'
import { KIND_LABELS, KindChip, Segments } from './ui'

export { KIND_LABELS }

export type ResourceRow = {
  account: string
  accountName?: string
  kind: string
  resource: string
  name: string
  usdMonth: number
  top: { metric: string; label: string; share: number } | null
  requests: number
  cpuPerReq: number | null
  errorRate: number | null
  spark: number[]
  flags: number
  code?: string | null
}

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric },
})
const col = createColumnHelper<typeof features, ResourceRow>()

export function ResourceTable(props: { rows: ResourceRow[]; showAccount?: boolean; showCode?: boolean }) {
  const [kind, setKind] = createSignal('all')
  const kinds = createMemo(() => ['all', ...new Set(props.rows.map((r) => r.kind))])
  const rows = createMemo(() => (kind() === 'all' ? props.rows : props.rows.filter((r) => r.kind === kind())))

  const columns = col.columns([
    col.accessor('name', {
      header: 'Resource',
      sortFn: 'alphanumeric',
      cell: (info) => {
        const r = info.row.original
        return (
          <div class="min-w-0">
            <Link
              to="/r/$account/$kind/$id"
              params={{ account: r.account, kind: r.kind, id: r.resource }}
              class="link font-medium break-all"
            >
              {r.name}
            </Link>
            <div class="mt-1 flex flex-wrap gap-1.5">
              <KindChip kind={r.kind} />
              {props.showAccount && r.accountName ? (
                <span class="text-[12px] text-ink-3 self-center">{r.accountName}</span>
              ) : null}
            </div>
          </div>
        )
      },
    }),
    col.accessor('usdMonth', {
      header: 'At list price',
      cell: (info) => <span class="readout text-[16px]">{usdSmall(info.getValue())}</span>,
    }),
    col.accessor((r) => r.top?.share ?? 0, {
      id: 'share',
      header: 'Largest allowance share',
      cell: (info) => {
        const t = info.row.original.top
        return t ? (
          <div class="text-[13px]">
            <span class={t.share >= 1 ? 'text-critical font-medium' : ''}>{pct(t.share)}</span>{' '}
            <span class="text-ink-3">{t.label}</span>
          </div>
        ) : (
          <span class="text-ink-3">–</span>
        )
      },
    }),
    col.accessor('requests', { header: 'Requests a month', cell: (info) => num(Math.round(info.getValue())) }),
    col.accessor((r) => r.cpuPerReq ?? -1, {
      id: 'cpu',
      header: 'CPU per request',
      cell: (info) => {
        const v = info.row.original.cpuPerReq
        return v == null ? <span class="text-ink-3">–</span> : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`
      },
    }),
    col.display({
      id: 'trend',
      header: '30 days',
      cell: (info) => (
        <Sparkline
          values={info.row.original.spark}
          label={`${info.row.original.name}, 30-day trend`}
          color={kindColor(info.row.original.kind)}
        />
      ),
    }),
    col.accessor('flags', {
      header: 'Flags',
      cell: (info) =>
        info.getValue() ? (
          <span class="inline-flex items-center gap-1.5 text-[13px]">
            <span class="size-2 rounded-full bg-critical" aria-hidden="true" />
            {info.getValue()}
          </span>
        ) : (
          ''
        ),
    }),
  ])

  const table = createTable({
    features,
    columns,
    get data() {
      return rows()
    },
    initialState: { sorting: [{ id: 'usdMonth', desc: true }] },
    enableSortingRemoval: false,
  })

  return (
    <div>
      <Show when={kinds().length > 2}>
        <Segments
          label="Kind"
          value={kind()}
          onChange={setKind}
          items={kinds().map((k) => ({ value: k, label: k === 'all' ? 'All' : (KIND_LABELS[k] ?? k) }))}
        />
      </Show>
      <div class="mt-3 overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
        <table class="w-full min-w-[760px] text-[14px]">
          <thead>
            <For each={table.getHeaderGroups()}>
              {(group) => (
                <tr class="border-b text-left text-[12.5px] text-ink-3">
                  <For each={group.headers}>
                    {(header) => (
                      <th class="py-2 pr-4 font-normal whitespace-nowrap">
                        <Show when={header.column.getCanSort()} fallback={<table.FlexRender header={header} />}>
                          <button
                            class="inline-flex items-center gap-1 hover:text-ink"
                            onClick={header.column.getToggleSortingHandler()}
                            aria-sort={
                              header.column.getIsSorted() === 'asc'
                                ? 'ascending'
                                : header.column.getIsSorted() === 'desc'
                                  ? 'descending'
                                  : undefined
                            }
                          >
                            <table.FlexRender header={header} />
                            <span aria-hidden="true" class="text-ink">
                              {header.column.getIsSorted() === 'asc'
                                ? '↑'
                                : header.column.getIsSorted() === 'desc'
                                  ? '↓'
                                  : ''}
                            </span>
                          </button>
                        </Show>
                      </th>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </thead>
          <tbody>
            <For each={table.getRowModel().rows}>
              {(row) => (
                <tr class="border-b align-middle hover:bg-wash/60">
                  <For each={row.getAllCells()}>
                    {(cell) => (
                      <td class="py-2.5 pr-4">
                        <table.FlexRender cell={cell} />
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </div>
  )
}
