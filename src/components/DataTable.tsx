import { For, Show, createMemo, createSignal, type JSX } from 'solid-js'

export type Col<T> = {
  id: string
  header: string
  cell: (row: T) => JSX.Element
  sort?: (row: T) => number | string
  num?: boolean
  class?: string
}

export function DataTable<T>(props: {
  rows: T[]
  cols: Col<T>[]
  sort: { id: string; desc: boolean }
  // leave out to hide the filter box
  search?: (row: T) => string
  placeholder?: string
}) {
  const [sort, setSort] = createSignal(props.sort)
  const [q, setQ] = createSignal('')

  const rows = createMemo(() => {
    const words = q().toLowerCase().split(/\s+/).filter(Boolean)
    const list = words.length
      ? props.rows.filter((r) => {
          const text = props.search!(r).toLowerCase()
          return words.every((w) => text.includes(w))
        })
      : [...props.rows]
    const key = props.cols.find((c) => c.id === sort().id)?.sort
    if (key) {
      const dir = sort().desc ? -1 : 1
      list.sort((a, b) => {
        const x = key(a)
        const y = key(b)
        return (typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)) * dir
      })
    }
    return list
  })

  const toggle = (c: Col<T>) =>
    setSort((s) => (s.id === c.id ? { id: c.id, desc: !s.desc } : { id: c.id, desc: !!c.num }))

  return (
    <div>
      <Show when={props.search}>
        <div class="flex flex-wrap items-center gap-3 mb-2">
          <input
            type="search"
            value={q()}
            onInput={(e) => setQ(e.currentTarget.value)}
            placeholder={props.placeholder ?? 'Filter'}
            aria-label={props.placeholder ?? 'Filter'}
            class="w-full max-w-[420px] rounded-md border bg-surface px-3 py-1.5 text-[14px] placeholder:text-ink-3"
          />
          <span class="text-[13px] text-ink-3">
            {rows().length === props.rows.length ? `${rows().length} rows` : `${rows().length} of ${props.rows.length}`}
          </span>
        </div>
      </Show>
      <div class="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
        <table class="w-full min-w-[720px] text-[14px]">
          <thead>
            <tr class="border-b text-[12.5px] text-ink-3">
              <For each={props.cols}>
                {(c) => (
                  <th
                    class={`py-2 pr-4 font-normal whitespace-nowrap ${c.num ? 'text-right' : 'text-left'}`}
                    aria-sort={sort().id === c.id ? (sort().desc ? 'descending' : 'ascending') : undefined}
                  >
                    <Show when={c.sort} fallback={c.header}>
                      <button
                        type="button"
                        onClick={() => toggle(c)}
                        class={`inline-flex items-center gap-1 hover:text-ink ${sort().id === c.id ? 'text-ink font-medium' : ''}`}
                      >
                        {c.header}
                        <span aria-hidden="true" class={sort().id === c.id ? '' : 'opacity-0'}>
                          {sort().id === c.id && !sort().desc ? '↑' : '↓'}
                        </span>
                      </button>
                    </Show>
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <For
              each={rows()}
              fallback={
                <tr>
                  <td class="py-4 text-ink-2" colSpan={props.cols.length}>
                    No rows match.
                  </td>
                </tr>
              }
            >
              {(row) => (
                <tr class="border-b align-top hover:bg-wash/60">
                  <For each={props.cols}>
                    {(c) => (
                      <td class={`py-2.5 pr-4 ${c.num ? 'text-right whitespace-nowrap' : ''} ${c.class ?? ''}`}>
                        {c.cell(row)}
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
