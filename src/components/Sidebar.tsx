import type { ReactNode } from 'react'
import { cx } from './ui'
import { DashboardIcon, LogsIcon, ProvisionIcon, RobotIcon, SettingsIcon } from './icons'

export type PageId = 'dashboard' | 'robots' | 'logs' | 'provision' | 'settings'

const NAV: Array<{ id: PageId; label: string; icon: ReactNode }> = [
  { id: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { id: 'robots', label: 'Vehicles', icon: <RobotIcon /> },
  { id: 'logs', label: 'Logs', icon: <LogsIcon /> },
  { id: 'provision', label: 'Provision', icon: <ProvisionIcon /> },
  { id: 'settings', label: 'Settings', icon: <SettingsIcon /> },
]

export function Sidebar({ page, onNavigate }: { page: PageId; onNavigate: (page: PageId) => void }) {
  return (
    <nav className='flex w-56 shrink-0 flex-col border-r border-ink-800 bg-ink-900'>
      <div className='flex items-center gap-2.5 px-5 py-5'>
        <div className='grid h-8 w-8 place-items-center rounded-lg border-2 border-accent font-mono text-sm font-bold text-accent'>
          AX
        </div>
        <div className='leading-tight'>
          <div className='text-sm font-semibold'>AmphiX Forge</div>
          <div className='text-[11px] text-ink-400'>Robotics Toolkit</div>
        </div>
      </div>
      <ul className='flex flex-col gap-0.5 px-3'>
        {NAV.map((item) => {
          const active = item.id === page
          return (
            <li key={item.id}>
              <button
                onClick={() => onNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition',
                  active ? 'bg-ink-800 text-ink-50' : 'text-ink-400 hover:bg-ink-850 hover:text-ink-200',
                )}
              >
                <span className={active ? 'text-accent' : undefined}>{item.icon}</span>
                {item.label}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
