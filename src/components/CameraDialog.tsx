import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Select } from '@/components/Select'
import { Button, cx } from '@/components/ui'
import { useI18n } from '@/i18n'
import { CAMERA_KINDS, newCameraId, type Camera, type CameraKind } from '@/state/cameras'

const inputClass =
  'rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-ink-50 placeholder:text-ink-600 focus:border-accent focus:outline-none'

const PLACEHOLDER: Record<CameraKind, string> = {
  whep: 'http://robot.local:8889/cam/whep',
  mjpeg: 'http://robot.local:8080/stream?topic=/camera/image_raw',
  video: 'http://robot.local/clip.mp4',
  test: '',
}

/** Add a camera to a robot, or edit one (`camera` set). */
export function CameraDialog({
  open,
  camera,
  robotName,
  onSave,
  onClose,
}: {
  open: boolean
  camera?: Camera
  robotName: string
  onSave(camera: Camera): void
  onClose(): void
}) {
  const { t } = useI18n()
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<CameraKind>('whep')
  const [url, setUrl] = useState('')
  const [error, setError] = useState<string>()

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (open && !el.open) {
      setName(camera?.name ?? '')
      setKind(camera?.kind ?? 'whep')
      setUrl(camera?.url ?? '')
      setError(undefined)
      el.showModal()
    }
    if (!open && el.open) el.close()
  }, [open, camera])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = url.trim()
    if (kind !== 'test') {
      try {
        const parsed = new URL(trimmed)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error()
      } catch {
        setError(t('video.dialog.badUrl'))
        return
      }
    }
    onSave({
      id: camera?.id ?? newCameraId(),
      name: name.trim() || t(`video.kind.${kind}`),
      kind,
      url: kind === 'test' ? '' : trimmed,
    })
    onClose()
  }

  return (
    <dialog
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      aria-labelledby='camera-dialog-title'
      className='m-auto w-[min(560px,94vw)] rounded-xl border border-ink-700 bg-ink-900 p-0 text-ink-50 backdrop:bg-black/60'
    >
      <form onSubmit={submit} className='flex flex-col'>
        <header className='border-b border-ink-800 px-4 py-3'>
          <h2 id='camera-dialog-title' className='text-sm font-semibold'>
            {camera ? t('video.dialog.editTitle') : t('video.dialog.addTitle')}
          </h2>
          <p className='text-xs text-ink-400'>{t('video.dialog.subtitle', { robot: robotName })}</p>
        </header>
        <div className='flex flex-col gap-2 px-4 py-3'>
          <div className='grid grid-cols-2 gap-2'>
            <label className='flex flex-col gap-1 text-xs text-ink-200'>
              {t('video.dialog.name')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t(`video.kind.${kind}`)}
                className={cx(inputClass, 'font-sans')}
              />
            </label>
            <div className='flex flex-col gap-1 text-xs text-ink-200'>
              <span>{t('video.dialog.kind')}</span>
              <Select
                value={kind}
                options={CAMERA_KINDS.map((k) => ({ value: k, label: t(`video.kind.${k}`) }))}
                onChange={(v) => setKind(v as CameraKind)}
                className='rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 text-xs'
                listClassName='text-xs'
                aria-label={t('video.dialog.kind')}
              />
            </div>
          </div>
          {kind !== 'test' && (
            <label className='flex flex-col gap-1 text-xs text-ink-200'>
              {t('video.dialog.url')}
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={PLACEHOLDER[kind]}
                required
                className={inputClass}
              />
            </label>
          )}
          <p className='text-[11px] text-ink-400'>{t(`video.hint.${kind}`)}</p>
          {error && <p className='text-xs text-danger'>{error}</p>}
        </div>
        <footer className='flex justify-end gap-2 border-t border-ink-800 px-4 py-3'>
          <Button type='button' variant='ghost' onClick={onClose}>
            {t('video.dialog.cancel')}
          </Button>
          <Button type='submit' variant='primary'>
            {camera ? t('video.dialog.save') : t('video.dialog.add')}
          </Button>
        </footer>
      </form>
    </dialog>
  )
}
