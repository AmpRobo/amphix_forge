import { useEffect, useState } from 'react'
import { useI18n } from '@/i18n'
import { useRobots } from '@/state/robots'

export function StatusBar({ version }: { version?: string }) {
  const { robots } = useRobots()
  const { t, lang } = useI18n()
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  const connected = robots.filter((r) => r.state === 'connected').length

  return (
    <footer className='flex h-7 shrink-0 items-center justify-between border-t border-ink-800 bg-ink-900 px-4 font-mono text-[11px] text-ink-400'>
      <span>
        <span className={connected ? 'text-ok' : undefined}>●</span> {t('status.online', { connected, total: robots.length })}
      </span>
      <span>
        {version ? `v${version}` : ''} · {now.toLocaleTimeString(lang)}
      </span>
    </footer>
  )
}
