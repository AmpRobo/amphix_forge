import { useEffect, useState } from 'react'
import { useRobots } from '@/state/robots'

export function StatusBar({ version }: { version?: string }) {
  const { robots } = useRobots()
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  const connected = robots.filter((r) => r.state === 'connected').length

  return (
    <footer className='flex h-7 shrink-0 items-center justify-between border-t border-ink-800 bg-ink-900 px-4 font-mono text-[11px] text-ink-400'>
      <span>
        <span className={connected ? 'text-ok' : undefined}>●</span> {connected}/{robots.length} robots online
      </span>
      <span>
        {version ? `v${version}` : ''} · {now.toLocaleTimeString()}
      </span>
    </footer>
  )
}
