export function Sparkline(props: { values: number[]; label: string; color?: string }) {
  const W = 96
  const H = 24
  const path = () => {
    const v = props.values.length > 1 ? props.values : [0, 0]
    const max = Math.max(...v, 1e-9)
    return v
      .map(
        (y, i) =>
          `${i ? 'L' : 'M'}${((i / Math.max(v.length - 1, 1)) * W).toFixed(1)},${(H - 2 - (y / max) * (H - 4)).toFixed(1)}`,
      )
      .join('')
  }
  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={props.label}
      class="block overflow-visible"
    >
      <path d={`${path()}L${W},${H}L0,${H}Z`} fill={props.color ?? 'var(--series-1)'} fill-opacity="0.12" />
      <path
        d={path()}
        fill="none"
        stroke={props.color ?? 'var(--series-1)'}
        stroke-width="1.5"
        stroke-linejoin="round"
      />
    </svg>
  )
}
