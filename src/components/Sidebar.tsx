import { useState, type ReactNode } from 'react'
import { useI18n, type MessageKey } from '@/i18n'
import { cx } from './ui'
import { DashboardIcon, LogoIcon, LogsIcon, ProvisionIcon, RobotIcon, SettingsIcon, SidebarToggleIcon } from './icons'

export type PageId = 'dashboard' | 'robots' | 'logs' | 'provision' | 'settings'

const NAV: Array<{ id: PageId; label: MessageKey; icon: ReactNode }> = [
  { id: 'dashboard', label: 'nav.dashboard', icon: <DashboardIcon /> },
  { id: 'robots', label: 'nav.robots', icon: <RobotIcon /> },
  { id: 'logs', label: 'nav.logs', icon: <LogsIcon /> },
  { id: 'provision', label: 'nav.provision', icon: <ProvisionIcon /> },
  { id: 'settings', label: 'nav.settings', icon: <SettingsIcon /> },
]

const COLLAPSED_STORAGE_KEY = 'amphix.sidebarCollapsed'

export function Sidebar({ page, onNavigate }: { page: PageId; onNavigate: (page: PageId) => void }) {
  const { t } = useI18n()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_STORAGE_KEY) === '1')
  const toggle = () => {
    setCollapsed(!collapsed)
    localStorage.setItem(COLLAPSED_STORAGE_KEY, collapsed ? '0' : '1')
  }
  const toggleLabel = t(collapsed ? 'nav.expand' : 'nav.collapse')
  return (
    <nav
      className={cx(
        'flex shrink-0 flex-col border-r border-ink-800 bg-ink-900 transition-[width] duration-150',
        collapsed ? 'w-16' : 'w-56',
      )}
    >
      <div className={cx('flex items-center gap-2.5 py-5', collapsed ? 'justify-center px-2' : 'px-5')}>
        <LogoIcon className='h-8 w-8 shrink-0 text-accent' />
        {!collapsed && (
          <div className='leading-tight'>
            <div className='text-sm font-semibold'>AmphiX Forge</div>
            <div className='text-[11px] text-ink-400'>{t('app.subtitle')}</div>
          </div>
        )}
      </div>
      <ul className='flex flex-col gap-0.5 px-3'>
        {NAV.map((item) => {
          const active = item.id === page
          return (
            <li key={item.id}>
              <button
                onClick={() => onNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                aria-label={collapsed ? t(item.label) : undefined}
                title={collapsed ? t(item.label) : undefined}
                className={cx(
                  'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition',
                  collapsed && 'justify-center',
                  active ? 'bg-ink-800 text-ink-50' : 'text-ink-400 hover:bg-ink-850 hover:text-ink-200',
                )}
              >
                <span className={active ? 'text-accent' : undefined}>{item.icon}</span>
                {!collapsed && t(item.label)}
              </button>
            </li>
          )
        })}
      </ul>
      <div className='mt-auto px-3 py-3'>
        <button
          onClick={toggle}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          title={toggleLabel}
          className={cx(
            'flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-ink-400 transition hover:bg-ink-850 hover:text-ink-200',
            collapsed && 'justify-center',
          )}
        >
          <SidebarToggleIcon collapsed={collapsed} />
          {!collapsed && toggleLabel}
        </button>
      </div>
    </nav>
  )
}
