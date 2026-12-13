import type { ReactNode } from 'react'
import { useI18n, type MessageKey } from '@/i18n'
import { cx } from './ui'
import { DashboardIcon, LogoIcon, LogsIcon, ProvisionIcon, RobotIcon, SettingsIcon, VideoIcon } from './icons'

export type PageId = 'dashboard' | 'robots' | 'video' | 'logs' | 'provision' | 'settings'

const NAV: Array<{ id: PageId; label: MessageKey; icon: ReactNode }> = [
  { id: 'dashboard', label: 'nav.dashboard', icon: <DashboardIcon /> },
  { id: 'robots', label: 'nav.robots', icon: <RobotIcon /> },
  { id: 'video', label: 'nav.video', icon: <VideoIcon /> },
  { id: 'logs', label: 'nav.logs', icon: <LogsIcon /> },
  { id: 'provision', label: 'nav.provision', icon: <ProvisionIcon /> },
  { id: 'settings', label: 'nav.settings', icon: <SettingsIcon /> },
]

export function Sidebar({ page, onNavigate }: { page: PageId; onNavigate: (page: PageId) => void }) {
  const { t } = useI18n()
  return (
    <nav className='flex w-56 shrink-0 flex-col border-r border-ink-800 bg-ink-900'>
      <div className='flex items-center gap-2.5 px-5 py-5'>
        <LogoIcon className='h-8 w-8 shrink-0 text-accent' />
        <div className='leading-tight'>
          <div className='text-sm font-semibold'>AmphiX Forge</div>
          <div className='text-[11px] text-ink-400'>{t('app.subtitle')}</div>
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
                {t(item.label)}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
