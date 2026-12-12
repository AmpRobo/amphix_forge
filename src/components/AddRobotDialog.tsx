import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { DiscoveredRobot, Ros2BridgeTarget } from '@shared/ipc'
import { Button, cx } from '@/components/ui'
import { useI18n } from '@/i18n'

const DEFAULT_PORT = 47801

const inputClass =
  'rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:border-accent focus:outline-none'

/**
 * Add a ROS 2 robot running `amphix_forge_bridge`: pick one found by a LAN scan,
 * or type its address. Calls `onAdded` with the new robot's id.
 */
export function AddRobotDialog({
  open,
  onClose,
  onAdded,
}: {
  open: boolean
  onClose(): void
  onAdded(robotId: string): void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const [scanning, setScanning] = useState(false)
  const [found, setFound] = useState<DiscoveredRobot[]>()
  const [host, setHost] = useState('')
  const [port, setPort] = useState(String(DEFAULT_PORT))
  const [name, setName] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const scan = async () => {
    setScanning(true)
    setError(undefined)
    try {
      setFound(await window.amphix.robot.discover(1500))
    } catch (err) {
      setError((err as Error).message)
      setFound([])
    } finally {
      setScanning(false)
    }
  }

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (open && !el.open) {
      el.showModal()
      setError(undefined)
      void scan()
    }
    if (!open && el.open) el.close()
  }, [open])

  const add = async (target: Ros2BridgeTarget) => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.amphix.robot.add(target)
      if (!result.ok || !result.robot) {
        setError(result.message ?? t('addRobot.failed'))
        return
      }
      setHost('')
      setName('')
      setToken('')
      onAdded(result.robot.id)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  const submitManual = (e: FormEvent) => {
    e.preventDefault()
    const portNumber = port.trim() === '' ? DEFAULT_PORT : Number(port)
    void add({ host: host.trim(), port: portNumber, name: name.trim() || undefined, token: token || undefined })
  }

  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-labelledby='add-robot-title'
      className='m-auto w-[min(640px,94vw)] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-50 backdrop:bg-black/60'
    >
      <header className='border-b border-ink-800 px-4 py-3'>
        <h2 id='add-robot-title' className='text-sm font-semibold'>
          {t('addRobot.title')}
        </h2>
        <p className='text-xs text-ink-400'>{t('addRobot.subtitle')}</p>
      </header>

      <section className='flex flex-col gap-2 px-4 py-3'>
        <div className='flex items-center justify-between'>
          <h3 className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{t('addRobot.lan')}</h3>
          <Button variant='ghost' disabled={scanning} onClick={() => void scan()}>
            {scanning ? t('addRobot.scanning') : t('addRobot.scan')}
          </Button>
        </div>
        {found && found.length === 0 && !scanning && <p className='text-xs text-ink-400'>{t('addRobot.noneFound')}</p>}
        {found && found.length > 0 && (
          <ul className='divide-y divide-ink-800 rounded-lg border border-ink-800'>
            {found.map((r) => (
              <li key={`${r.host}:${r.port}:${r.id}`} className='flex items-center gap-3 px-3 py-2 text-sm'>
                <div className='min-w-0 flex-1'>
                  <div className='truncate font-medium'>
                    {r.name}
                    {r.auth && (
                      <span className='ml-2 rounded bg-ink-800 px-1.5 py-0.5 text-[10px] font-normal text-warn'>
                        {t('addRobot.tokenRequired')}
                      </span>
                    )}
                  </div>
                  <div className='truncate font-mono text-xs text-ink-400'>
                    {r.host}:{r.port}
                    {r.hostname && ` · ${r.hostname}`}
                    {r.model && ` · ${r.model}`}
                    {r.rosDistro && ` · ROS 2 ${r.rosDistro}`} · domain {r.domainId}
                  </div>
                </div>
                <Button
                  variant={r.registeredId ? 'ghost' : 'primary'}
                  disabled={busy || (r.auth && !token && !r.registeredId)}
                  title={r.auth && !token ? t('addRobot.enterToken') : undefined}
                  onClick={() => void add({ host: r.host, port: r.port, token: token || undefined })}
                >
                  {r.registeredId ? t('addRobot.update') : t('addRobot.add')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p className='text-[11px] text-ink-400'>{t('addRobot.lanHint')}</p>
      </section>

      <form onSubmit={submitManual} className='flex flex-col gap-2 border-t border-ink-800 px-4 py-3'>
        <h3 className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{t('addRobot.manual')}</h3>
        <div className='grid grid-cols-[1fr_96px] gap-2'>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addRobot.host')}
            <input
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder='192.168.1.42'
              spellCheck={false}
              className={inputClass}
            />
          </label>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addRobot.port')}
            <input
              value={port}
              onChange={(e) => setPort(e.target.value)}
              inputMode='numeric'
              placeholder={String(DEFAULT_PORT)}
              className={inputClass}
            />
          </label>
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addRobot.name')}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('addRobot.namePlaceholder')}
              className={cx(inputClass, 'font-sans')}
            />
          </label>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addRobot.token')}
            <input
              type='password'
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete='off'
              placeholder={t('addRobot.tokenPlaceholder')}
              className={inputClass}
            />
          </label>
        </div>
        <p className='text-[11px] text-ink-400'>{t('addRobot.tokenHint')}</p>
        {error && <p className='text-xs text-danger'>{error}</p>}
        <footer className='mt-1 flex justify-end gap-2'>
          <Button type='button' variant='ghost' onClick={onClose}>
            {t('addRobot.close')}
          </Button>
          <Button type='submit' variant='primary' disabled={busy || !host.trim()}>
            {t('addRobot.addManual')}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
