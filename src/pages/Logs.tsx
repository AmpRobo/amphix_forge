import { useEffect, useRef, useState } from 'react'
import type { LogEntry, LogLevel } from '@shared/ipc'
import { Button, cx } from '@/components/ui'
import { useI18n } from '@/i18n'

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']
const LEVEL_CLASS: Record<LogLevel, string> = {
  debug: 'text-ink-400',
  info: 'text-sky-400',
  warn: 'text-warn',
  error: 'text-danger',
}

export function Logs() {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [minLevel, setMinLevel] = useState<LogLevel>('debug')
  const bottom = useRef<HTMLDivElement>(null)
  const { t, lang } = useI18n()

  useEffect(() => {
    let cancelled = false
    window.amphix.log.history().then((h) => !cancelled && setEntries(h))
    const off = window.amphix.log.onEntry((entry) => setEntries((prev) => [...prev.slice(-999), entry]))
    return () => {
      cancelled = true
      off()
    }
  }, [])

  const visible = entries.filter((e) => LEVELS.indexOf(e.level) >= LEVELS.indexOf(minLevel))

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' })
  }, [visible.length])

  return (
    <div className='flex h-full flex-col gap-4'>
      <header className='flex items-center justify-between'>
        <div>
          <h1 className='text-lg font-semibold'>{t('logs.title')}</h1>
          <p className='text-sm text-ink-400'>{t('logs.subtitle')}</p>
        </div>
        <div className='flex items-center gap-1 rounded-lg border border-ink-700 bg-ink-900 p-1'>
          {LEVELS.map((level) => (
            <Button
              key={level}
              variant='ghost'
              onClick={() => setMinLevel(level)}
              className={cx('px-2.5 py-1 text-xs uppercase', minLevel === level && 'bg-ink-800 text-ink-50')}
            >
              {level}+
            </Button>
          ))}
        </div>
      </header>

      <div className='min-h-0 flex-1 overflow-auto rounded-xl border border-ink-700 bg-ink-900 p-3 font-mono text-xs leading-6'>
        {visible.length === 0 && <div className='text-ink-400'>{t('logs.empty')}</div>}
        {visible.map((e) => (
          <div key={e.id} className='grid grid-cols-[92px_56px_80px_1fr] gap-2'>
            <span className='text-ink-600'>{new Date(e.timestamp).toLocaleTimeString(lang)}</span>
            <span className={cx('uppercase', LEVEL_CLASS[e.level])}>{e.level}</span>
            <span className='text-ink-400'>{e.source}</span>
            <span className='text-ink-200'>{e.message}</span>
          </div>
        ))}
        <div ref={bottom} />
      </div>
    </div>
  )
}
