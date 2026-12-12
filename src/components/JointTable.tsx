import { JOINT_COLORS } from './JointChart'

/** Per-joint readout with a position bar inside the joint's limits. */
export function JointTable({
  names,
  limits,
  values,
}: {
  names: string[]
  limits: [number, number][]
  values?: (number | null)[]
}) {
  // Name column sized to the longest name (monospace), so long URDF joint names stay aligned.
  const nameWidth = `${Math.min(30, Math.max(10, ...names.map((n) => n.length)))}ch`
  return (
    <ul className='space-y-2.5'>
      {names.map((name, i) => {
        const [min, max] = limits[i] ?? [-180, 180]
        const value = values?.[i] ?? undefined
        const pct = value === undefined ? 50 : Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100))
        const zero = ((0 - min) / (max - min)) * 100
        return (
          <li
            key={`${i}:${name}`}
            className='grid items-center gap-3 text-sm'
            style={{ gridTemplateColumns: `${nameWidth} 1fr 72px` }}
          >
            <span className='truncate font-mono text-xs text-ink-200' title={name}>
              {name}
            </span>
            <div className='relative h-2 rounded-full bg-ink-800'>
              {zero >= 0 && zero <= 100 && (
                <div className='absolute top-[-3px] h-[14px] w-px bg-ink-600' style={{ left: `${zero}%` }} />
              )}
              {value !== undefined && (
                <div
                  className='absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-ink-900'
                  style={{ left: `${pct}%`, background: JOINT_COLORS[i % JOINT_COLORS.length] }}
                />
              )}
            </div>
            <span className='text-right font-mono text-xs tabular-nums text-ink-50'>
              {value === undefined ? '—' : `${value.toFixed(1)}°`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
