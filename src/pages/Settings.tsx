import { useEffect, useState } from 'react'
import type { AppInfo, UpdateAvailability, UpdateProgress } from '@shared/ipc'
import { Button, Card } from '@/components/ui'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className='flex justify-between gap-4 py-1.5 text-sm'>
      <span className='text-ink-400'>{label}</span>
      <span className='truncate font-mono text-xs text-ink-200' title={value}>
        {value}
      </span>
    </div>
  )
}

function Updater() {
  const [status, setStatus] = useState<string>('Idle')
  const [available, setAvailable] = useState<UpdateAvailability>()
  const [progress, setProgress] = useState<UpdateProgress>()
  const [downloaded, setDownloaded] = useState(false)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    const offs = [
      window.amphix.updater.onAvailable((info) => {
        setAvailable(info)
        setStatus(info.update ? `v${info.newVersion} available` : 'You are on the latest version')
      }),
      window.amphix.updater.onProgress(setProgress),
      window.amphix.updater.onError((message) => setStatus(`Error: ${message}`)),
      window.amphix.updater.onDownloaded(() => {
        setDownloaded(true)
        setStatus('Update downloaded — restart to install')
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const check = async () => {
    setChecking(true)
    const result = await window.amphix.updater.check()
    setChecking(false)
    if (!result.ok) setStatus(result.message ?? 'Update check failed')
    else setStatus('Checking…')
  }

  return (
    <Card title='Updates'>
      <p className='mb-3 text-sm text-ink-200'>{status}</p>
      {progress && !downloaded && (
        <div className='mb-3 h-1.5 overflow-hidden rounded-full bg-ink-800'>
          <div className='h-full bg-accent transition-all' style={{ width: `${progress.percent}%` }} />
        </div>
      )}
      <div className='flex gap-2'>
        <Button onClick={check} disabled={checking}>
          {checking ? 'Checking…' : 'Check for updates'}
        </Button>
        {available?.update && !downloaded && (
          <Button variant='primary' onClick={() => window.amphix.updater.download()}>
            Download
          </Button>
        )}
        {downloaded && (
          <Button variant='primary' onClick={() => window.amphix.updater.install()}>
            Restart &amp; install
          </Button>
        )}
      </div>
    </Card>
  )
}

export function Settings({ info }: { info?: AppInfo }) {
  return (
    <div className='flex max-w-3xl flex-col gap-4'>
      <header>
        <h1 className='text-lg font-semibold'>Settings</h1>
        <p className='text-sm text-ink-400'>Application and runtime information.</p>
      </header>
      <Card title='About'>
        {info ? (
          <div className='divide-y divide-ink-800'>
            <Row label='Application' value={`${info.name} ${info.version}`} />
            <Row label='Build' value={info.isPackaged ? 'packaged' : 'development'} />
            <Row label='Platform' value={`${info.platform} / ${info.arch}`} />
            <Row label='Electron' value={info.versions.electron} />
            <Row label='Chromium' value={info.versions.chrome} />
            <Row label='Node.js' value={info.versions.node} />
            <Row label='User data' value={info.userDataPath} />
          </div>
        ) : (
          <p className='text-sm text-ink-400'>Loading…</p>
        )}
      </Card>
      <Updater />
    </div>
  )
}
