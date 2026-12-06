import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import type { ProvisionListResult } from '@shared/ipc'
import { FolderIcon, ScriptIcon, UpIcon } from '@/components/icons'
import { Button } from '@/components/ui'
import { useI18n } from '@/i18n'

/**
 * Folder browser for the web version, standing in for the desktop's native
 * "choose folder" dialog. It lists folders on the machine running the backend
 * (the same machine as the browser when the server runs on localhost), since
 * that is where provision scripts run.
 */
export function FolderPicker({
  initialDir,
  onSelect,
  onClose,
}: {
  initialDir: string
  onSelect: (dir: string) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const [listing, setListing] = useState<ProvisionListResult>()
  const [input, setInput] = useState(initialDir)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  /** List `path`; on failure keep the previous listing and show why. */
  const go = useCallback(async (path: string) => {
    if (!path) return
    setLoading(true)
    try {
      const result = await window.amphix.provision.list(path)
      if (result.ok) {
        setListing(result)
        setInput(result.dir)
        setError(undefined)
      } else {
        setError(result.message ?? path)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (initialDir) void go(initialDir)
    else window.amphix.provision.defaultDir().then(go)
  }, [initialDir, go])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void go(input.trim())
  }

  const goDefault = async () => go(await window.amphix.provision.defaultDir())

  const rowClass =
    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition hover:bg-ink-850 disabled:cursor-not-allowed'

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby='folder-picker-title'
      className='m-auto w-[min(640px,92vw)] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-50 backdrop:bg-black/60'
    >
      <div className='flex max-h-[80vh] flex-col'>
        <header className='border-b border-ink-800 px-4 py-3'>
          <h2 id='folder-picker-title' className='text-sm font-semibold'>
            {t('folderPicker.title')}
          </h2>
          <p className='text-xs text-ink-400'>{t('folderPicker.hint')}</p>
        </header>

        <form onSubmit={submit} className='flex gap-2 border-b border-ink-800 px-4 py-3'>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label={t('folderPicker.path')}
            spellCheck={false}
            className='min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 focus:border-accent focus:outline-none'
          />
          <Button type='submit' disabled={loading || !input.trim()}>
            {t('folderPicker.go')}
          </Button>
          <Button type='button' variant='ghost' onClick={() => void goDefault()} disabled={loading}>
            {t('folderPicker.default')}
          </Button>
        </form>

        {error && <p className='px-4 pt-3 text-sm text-danger'>{error}</p>}

        <ul className='min-h-48 flex-1 overflow-auto p-2' aria-busy={loading}>
          {!listing && <li className='p-2 text-sm text-ink-400'>{t('common.loading')}</li>}
          {listing?.parent && (
            <li>
              <button
                onClick={() => void go(listing.parent!)}
                disabled={loading}
                title={listing.parent}
                className={`${rowClass} text-ink-400`}
              >
                <UpIcon className='shrink-0' />
                <span className='font-mono text-xs'>..</span>
              </button>
            </li>
          )}
          {listing?.folders.map((f) => (
            <li key={f.path}>
              <button onClick={() => void go(f.path)} disabled={loading} title={f.path} className={`${rowClass} text-ink-200`}>
                <FolderIcon className='shrink-0 text-accent' />
                <span className='truncate font-mono text-xs'>{f.name}/</span>
              </button>
            </li>
          ))}
          {/* Scripts are shown (not selectable) so you can tell when you have found the right folder. */}
          {listing?.scripts.map((s) => (
            <li key={s.path} className='flex items-center gap-2 px-3 py-2 text-sm text-ink-400'>
              <ScriptIcon className='shrink-0' />
              <span className='truncate font-mono text-xs'>{s.name}</span>
            </li>
          ))}
          {listing && listing.folders.length === 0 && listing.scripts.length === 0 && (
            <li className='p-2 text-sm text-ink-400'>{t('provision.emptyFolder')}</li>
          )}
        </ul>

        <footer className='flex items-center justify-between gap-3 border-t border-ink-800 px-4 py-3'>
          <span className='text-xs text-ink-400'>
            {listing && t('provision.listTitle', { folders: listing.folders.length, scripts: listing.scripts.length })}
          </span>
          <div className='flex gap-2'>
            <Button variant='ghost' onClick={() => dialog.current?.close()}>
              {t('folderPicker.cancel')}
            </Button>
            <Button variant='primary' onClick={() => listing && onSelect(listing.dir)} disabled={!listing || loading}>
              {t('folderPicker.select')}
            </Button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
