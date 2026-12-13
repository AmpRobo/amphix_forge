import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { PasswordPrompt } from '@/components/PasswordPrompt'
import { Sidebar, type PageId } from '@/components/Sidebar'
import { StatusBar } from '@/components/StatusBar'
import { Dashboard } from '@/pages/Dashboard'
import { Logs } from '@/pages/Logs'
import { Provision } from '@/pages/Provision'
import { Robots } from '@/pages/Robots'
import { Settings } from '@/pages/Settings'

export default function App() {
  const [page, setPage] = useState<PageId>('dashboard')
  const [info, setInfo] = useState<AppInfo>()

  useEffect(() => {
    window.amphix.app.getInfo().then(setInfo)
  }, [])

  return (
    <div className='flex h-full flex-col'>
      <div className='flex min-h-0 flex-1'>
        <Sidebar page={page} onNavigate={setPage} />
        <main className='min-w-0 flex-1 overflow-auto p-6'>
          {/* The Dashboard tab lists brokers and robots; the Robots tab shows the selected robot. */}
          {page === 'dashboard' && <Robots onOpenDashboard={() => setPage('robots')} />}
          {page === 'robots' && <Dashboard onOpenRobots={() => setPage('dashboard')} />}
          {page === 'logs' && <Logs />}
          {/* Kept mounted so a running script's output survives page switches. */}
          <div className={page === 'provision' ? 'h-full' : 'hidden'}>
            <Provision />
          </div>
          {page === 'settings' && <Settings info={info} />}
        </main>
      </div>
      <StatusBar version={info?.version} />
      {/* sudo password prompts from provision scripts, shown over any page. */}
      <PasswordPrompt />
    </div>
  )
}
