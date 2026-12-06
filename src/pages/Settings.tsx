import { useEffect, useState } from 'react'
import type { AppInfo, UpdateAvailability, UpdateProgress } from '@shared/ipc'
import { Button, Card } from '@/components/ui'
import { LANGUAGES, useI18n, type Lang, type MessageKey, type Params } from '@/i18n'
import { isWeb } from '@/platform'

/** A status message kept untranslated so it follows language changes. */
type Msg = { key: MessageKey; params?: Params }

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
  const { t } = useI18n()
  const [status, setStatus] = useState<Msg>({ key: 'updater.idle' })
  const [available, setAvailable] = useState<UpdateAvailability>()
  const [progress, setProgress] = useState<UpdateProgress>()
  const [downloaded, setDownloaded] = useState(false)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    const offs = [
      window.amphix.updater.onAvailable((info) => {
        setAvailable(info)
        setStatus(info.update ? { key: 'updater.available', params: { version: info.newVersion } } : { key: 'updater.latest' })
      }),
      window.amphix.updater.onProgress(setProgress),
      window.amphix.updater.onError((message) => setStatus({ key: 'updater.error', params: { message } })),
      window.amphix.updater.onDownloaded(() => {
        setDownloaded(true)
        setStatus({ key: 'updater.downloaded' })
      }),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const check = async () => {
    setChecking(true)
    const result = await window.amphix.updater.check()
    setChecking(false)
    if (!result.ok) setStatus(result.message ? { key: 'updater.error', params: { message: result.message } } : { key: 'updater.checkFailed' })
    else setStatus({ key: 'updater.checking' })
  }

  return (
    <Card title={t('updater.title')}>
      <p className='mb-3 text-sm text-ink-200'>{t(status.key, status.params)}</p>
      {progress && !downloaded && (
        <div className='mb-3 h-1.5 overflow-hidden rounded-full bg-ink-800'>
          <div className='h-full bg-accent transition-all' style={{ width: `${progress.percent}%` }} />
        </div>
      )}
      <div className='flex gap-2'>
        <Button onClick={check} disabled={checking}>
          {checking ? t('updater.checking') : t('updater.check')}
        </Button>
        {available?.update && !downloaded && (
          <Button variant='primary' onClick={() => window.amphix.updater.download()}>
            {t('updater.download')}
          </Button>
        )}
        {downloaded && (
          <Button variant='primary' onClick={() => window.amphix.updater.install()}>
            {t('updater.install')}
          </Button>
        )}
      </div>
    </Card>
  )
}

function LanguagePicker() {
  const { t, lang, setLang } = useI18n()
  return (
    <Card title={t('settings.language')}>
      <div className='flex items-center justify-between gap-4'>
        <span className='text-sm text-ink-400'>{t('settings.languageHint')}</span>
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as Lang)}
          aria-label={t('settings.language')}
          className='rounded-lg border border-ink-700 bg-ink-850 px-3 py-1.5 text-sm'
        >
          {LANGUAGES.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
    </Card>
  )
}

export function Settings({ info }: { info?: AppInfo }) {
  const { t } = useI18n()
  return (
    <div className='flex max-w-3xl flex-col gap-4'>
      <header>
        <h1 className='text-lg font-semibold'>{t('settings.title')}</h1>
        <p className='text-sm text-ink-400'>{t('settings.subtitle')}</p>
      </header>
      <LanguagePicker />
      <Card title={t('settings.about')}>
        {info ? (
          <div className='divide-y divide-ink-800'>
            <Row label={t('settings.application')} value={`${info.name} ${info.version}`} />
            <Row label={t('settings.build')} value={info.isPackaged ? t('settings.packaged') : t('settings.development')} />
            <Row label={t('settings.platform')} value={`${info.platform} / ${info.arch}`} />
            {info.versions.electron && <Row label='Electron' value={info.versions.electron} />}
            {info.versions.chrome && <Row label='Chromium' value={info.versions.chrome} />}
            <Row label='Node.js' value={info.versions.node} />
            <Row label={t('settings.userData')} value={info.userDataPath} />
          </div>
        ) : (
          <p className='text-sm text-ink-400'>{t('common.loading')}</p>
        )}
      </Card>
      {/* The web version is updated by redeploying the server. */}
      {!isWeb && <Updater />}
    </div>
  )
}
