import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { Sidebar, type PageId } from '@/components/Sidebar'
import { StatusBar } from '@/components/StatusBar'
import { Dashboard } from '@/pages/Dashboard'
import { Logs } from '@/pages/Logs'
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
          {page === 'dashboard' && <Dashboard onOpenRobots={() => setPage('robots')} />}
          {page === 'robots' && <Robots onOpenDashboard={() => setPage('dashboard')} />}
          {page === 'logs' && <Logs />}
          {page === 'settings' && <Settings info={info} />}
        </main>
      </div>
      <StatusBar version={info?.version} />
    </div>
  )
}
