import { JOINT_COLORS } from './JointChart'

/** Per-joint readout with a position bar inside the joint's limits. */
export function JointTable({
  names,
  limits,
  values,
}: {
  names: string[]
  limits: [number, number][]
  values?: number[]
}) {
  return (
    <ul className='space-y-2.5'>
      {names.map((name, i) => {
        const [min, max] = limits[i] ?? [-180, 180]
        const value = values?.[i]
        const pct = value === undefined ? 50 : ((value - min) / (max - min)) * 100
        const zero = ((0 - min) / (max - min)) * 100
        return (
          <li key={name} className='grid grid-cols-[84px_1fr_72px] items-center gap-3 text-sm'>
            <span className='font-mono text-xs text-ink-200'>{name}</span>
            <div className='relative h-2 rounded-full bg-ink-800'>
              <div className='absolute top-[-3px] h-[14px] w-px bg-ink-600' style={{ left: `${zero}%` }} />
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
