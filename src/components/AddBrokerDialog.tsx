import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { BrokerConfig, DiscoveredRobot } from '@shared/ipc'
import { Button, cx } from '@/components/ui'
import { useI18n } from '@/i18n'

const DEFAULT_PREFIX = 'amphix/v1'

const inputClass =
  'rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:border-accent focus:outline-none'

/**
 * Add the MQTT broker that `amphix_forge_bridge` robots publish to: pick one from a LAN
 * scan (each bridge reports its broker) or type its address. Robots on it then appear
 * in the list by themselves.
 */
export function AddBrokerDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const [scanning, setScanning] = useState(false)
  const [found, setFound] = useState<DiscoveredRobot[]>()
  const [url, setUrl] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [prefix, setPrefix] = useState(DEFAULT_PREFIX)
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

  const add = async (config: BrokerConfig) => {
    setBusy(true)
    setError(undefined)
    try {
      const result = await window.amphix.broker.add(config)
      if (!result.ok) {
        setError(result.message ?? t('addBroker.failed'))
        return
      }
      setUrl('')
      setName('')
      setPassword('')
      onClose()
    } finally {
      setBusy(false)
    }
  }

  /** Fill the form from a scan result, so credentials can be added before saving. */
  const fillFrom = (r: DiscoveredRobot) => {
    setUrl(r.brokerUrl)
    setPrefix(r.topicPrefix)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void add({
      url: url.trim(),
      username: username.trim() || undefined,
      password: password || undefined,
      name: name.trim() || undefined,
      topicPrefix: prefix.trim() || undefined,
    })
  }

  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-labelledby='add-broker-title'
      className='m-auto w-[min(660px,94vw)] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-50 backdrop:bg-black/60'
    >
      <header className='border-b border-ink-800 px-4 py-3'>
        <h2 id='add-broker-title' className='text-sm font-semibold'>
          {t('addBroker.title')}
        </h2>
        <p className='text-xs text-ink-400'>{t('addBroker.subtitle')}</p>
      </header>

      <section className='flex flex-col gap-2 px-4 py-3'>
        <div className='flex items-center justify-between'>
          <h3 className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{t('addBroker.lan')}</h3>
          <Button variant='ghost' disabled={scanning} onClick={() => void scan()}>
            {scanning ? t('addBroker.scanning') : t('addBroker.scan')}
          </Button>
        </div>
        {found && found.length === 0 && !scanning && <p className='text-xs text-ink-400'>{t('addBroker.noneFound')}</p>}
        {found && found.length > 0 && (
          <ul className='divide-y divide-ink-800 rounded-lg border border-ink-800'>
            {found.map((r) => (
              <li key={`${r.address}:${r.id}`} className='flex items-center gap-3 px-3 py-2 text-sm'>
                <div className='min-w-0 flex-1'>
                  <div className='truncate font-medium'>{r.name}</div>
                  <div className='truncate font-mono text-xs text-ink-400'>
                    {r.brokerUrl}
                    {r.topicPrefix !== DEFAULT_PREFIX && ` · ${r.topicPrefix}`}
                    {r.hostname && ` · ${r.hostname}`}
                    {r.rosDistro && ` · ROS 2 ${r.rosDistro}`} · domain {r.domainId}
                  </div>
                </div>
                {r.registeredBrokerId ? (
                  <span className='text-xs text-ink-400'>{t('addBroker.added')}</span>
                ) : (
                  <Button variant='ghost' onClick={() => fillFrom(r)}>
                    {t('addBroker.use')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className='text-[11px] text-ink-400'>{t('addBroker.lanHint')}</p>
      </section>

      <form onSubmit={submit} className='flex flex-col gap-2 border-t border-ink-800 px-4 py-3'>
        <h3 className='text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-400'>{t('addBroker.broker')}</h3>
        <label className='flex flex-col gap-1 text-xs text-ink-200'>
          {t('addBroker.url')}
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder='mqtt://192.168.1.42:1883 · mqtts://broker.example.com:8883'
            spellCheck={false}
            className={inputClass}
          />
        </label>
        <div className='grid grid-cols-2 gap-2'>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addBroker.username')}
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete='off'
              spellCheck={false}
              placeholder={t('addBroker.optional')}
              className={inputClass}
            />
          </label>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addBroker.password')}
            <input
              type='password'
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete='off'
              placeholder={t('addBroker.optional')}
              className={inputClass}
            />
          </label>
        </div>
        <div className='grid grid-cols-2 gap-2'>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addBroker.name')}
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('addBroker.namePlaceholder')}
              className={cx(inputClass, 'font-sans')}
            />
          </label>
          <label className='flex flex-col gap-1 text-xs text-ink-200'>
            {t('addBroker.prefix')}
            <input
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              spellCheck={false}
              placeholder={DEFAULT_PREFIX}
              className={inputClass}
            />
          </label>
        </div>
        <p className='text-[11px] text-ink-400'>{t('addBroker.hint')}</p>
        {error && <p className='text-xs text-danger'>{error}</p>}
        <footer className='mt-1 flex justify-end gap-2'>
          <Button type='button' variant='ghost' onClick={onClose}>
            {t('addBroker.close')}
          </Button>
          <Button type='submit' variant='primary' disabled={busy || !url.trim()}>
            {t('addBroker.add')}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
