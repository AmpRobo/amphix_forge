import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { ConnectionState } from '@shared/ipc'
import { useI18n, type MessageKey } from '@/i18n'

export function cx(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ')
}

export function Card({
  title,
  actions,
  className,
  children,
}: {
  title?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cx('rounded-xl border border-ink-700 bg-ink-900', className)}>
      {(title || actions) && (
        <header className='flex items-center justify-between border-b border-ink-800 px-4 py-2.5'>
          <h2 className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{title}</h2>
          {actions}
        </header>
      )}
      <div className='p-4'>{children}</div>
    </section>
  )
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-ink-950 hover:bg-accent-strong',
  secondary: 'border border-ink-600 bg-ink-800 text-ink-50 hover:border-ink-400',
  ghost: 'text-ink-200 hover:bg-ink-800',
  danger: 'bg-danger text-white hover:bg-red-400',
}

export function Button({
  variant = 'secondary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold transition',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-40',
        variants[variant],
        className,
      )}
    />
  )
}

const stateStyles: Record<ConnectionState, { dot: string; label: MessageKey }> = {
  connected: { dot: 'bg-ok', label: 'conn.connected' },
  connecting: { dot: 'bg-warn animate-pulse', label: 'conn.connecting' },
  disconnected: { dot: 'bg-ink-600', label: 'conn.disconnected' },
  error: { dot: 'bg-danger', label: 'conn.error' },
}

export function ConnectionBadge({ state }: { state: ConnectionState }) {
  const { t } = useI18n()
  const s = stateStyles[state]
  return (
    <span className='inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-ink-700 bg-ink-850 px-2.5 py-0.5 text-xs text-ink-200'>
      <span className={cx('h-1.5 w-1.5 rounded-full', s.dot)} />
      {t(s.label)}
    </span>
  )
}

export function Stat({ label, value, unit, tone }: { label: string; value: ReactNode; unit?: string; tone?: 'ok' | 'warn' | 'danger' }) {
  const toneClass = tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-ink-50'
  return (
    <div className='rounded-xl border border-ink-700 bg-ink-900 px-4 py-3'>
      <div className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{label}</div>
      <div className={cx('mt-1 font-mono text-2xl font-semibold tabular-nums', toneClass)}>
        {value}
        {unit && <span className='ml-1 text-sm font-normal text-ink-400'>{unit}</span>}
      </div>
    </div>
  )
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className='flex h-full flex-col items-center justify-center gap-2 text-center text-ink-400'>
      <div className='text-base font-semibold text-ink-200'>{title}</div>
      {children}
    </div>
  )
}

/** An on/off switch row: the label on the left, the track on the right; the whole row toggles. */
export function Switch({
  checked,
  onChange,
  disabled,
  className,
  children,
}: {
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type='button'
      role='switch'
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-xs text-ink-200 transition hover:bg-ink-800',
        'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
    >
      <span className='min-w-0 truncate'>{children}</span>
      <span
        aria-hidden
        className={cx('relative h-4 w-7 shrink-0 rounded-full transition-colors', checked ? 'bg-accent' : 'bg-ink-700')}
      >
        <span
          className={cx(
            'absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-ink-50 shadow transition-transform',
            checked && 'translate-x-3',
          )}
        />
      </span>
    </button>
  )
}
