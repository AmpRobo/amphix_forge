import type { TelemetryFrame } from '@shared/ipc'
import { useI18n } from '@/i18n'
import { HISTORY_LENGTH } from '@/state/robots'

/** Distinct hues for up to 6 joints, tuned for the dark surface. */
export const JOINT_COLORS = ['#f59e0b', '#38bdf8', '#a78bfa', '#34d399', '#f472b6', '#e2e8f0']

const W = 600
const H = 180
const RANGE = 180 // ±deg shown on the y axis

/** Rolling line chart of joint positions over the telemetry history window. */
export function JointChart({ history, jointNames }: { history: TelemetryFrame[]; jointNames: string[] }) {
  const { t } = useI18n()
  const x = (i: number) => (i / (HISTORY_LENGTH - 1)) * W
  const y = (deg: number) => H / 2 - (Math.max(-RANGE, Math.min(RANGE, deg)) / RANGE) * (H / 2 - 4)
  const offset = HISTORY_LENGTH - history.length

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className='h-44 w-full' preserveAspectRatio='none' role='img' aria-label={t('dashboard.jointHistory')}>
        {[-90, 0, 90].map((deg) => (
          <line key={deg} x1={0} x2={W} y1={y(deg)} y2={y(deg)} stroke='#263140' strokeDasharray={deg === 0 ? undefined : '4 6'} vectorEffect='non-scaling-stroke' />
        ))}
        {jointNames.map((_, j) => (
          <polyline
            key={j}
            fill='none'
            stroke={JOINT_COLORS[j % JOINT_COLORS.length]}
            strokeWidth={1.6}
            strokeLinejoin='round'
            vectorEffect='non-scaling-stroke'
            points={history
              .flatMap((f, i) => {
                const v = f.joints[j]
                return typeof v === 'number' ? [`${x(i + offset).toFixed(1)},${y(v).toFixed(1)}`] : []
              })
              .join(' ')}
          />
        ))}
      </svg>
      <div className='mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-400'>
        {jointNames.map((name, j) => (
          <span key={`${j}:${name}`} className='inline-flex items-center gap-1.5'>
            <span className='h-0.5 w-3 rounded' style={{ background: JOINT_COLORS[j % JOINT_COLORS.length] }} />
            {name}
          </span>
        ))}
      </div>
    </div>
  )
}
