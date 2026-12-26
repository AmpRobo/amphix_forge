import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ImageTopicsResult } from '@shared/ipc'
import { FullscreenIcon, ReloadIcon, RotateIcon, SaveIcon } from '@/components/icons'
import { ImageView, NO_IMAGE, type ImageState } from '@/components/ImageView'
import { Select } from '@/components/Select'
import { Card, cx } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useVideoView } from '@/state/videoView'

const PHASE_DOT: Record<ImageState['phase'], string> = {
  waiting: 'bg-warn animate-pulse',
  live: 'bg-ok',
  stale: 'bg-warn',
  error: 'bg-danger',
}

/**
 * The robot's ROS image topics, after rqt_image_view: pick one from the list, scan for them again,
 * turn the picture, save it. Remount it (change its `key`) for another robot.
 */
export function VideoPanel({ robotId, online }: { robotId: string; online: boolean }) {
  const { t } = useI18n()
  return (
    <Card title={t('nav.video')}>
      {online ? (
        <ImageTopicView robotId={robotId} />
      ) : (
        <div className='grid h-52 place-items-center text-sm text-ink-400'>{t('video.connect')}</div>
      )}
    </Card>
  )
}

function ImageTopicView({ robotId }: { robotId: string }) {
  const { t } = useI18n()
  const [{ topic, turns }, change] = useVideoView(robotId)
  const [found, setFound] = useState<ImageTopicsResult>()
  const [scanning, setScanning] = useState(false)
  const [state, setState] = useState<ImageState>(NO_IMAGE)
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  const scan = useCallback(async () => {
    setScanning(true)
    try {
      setFound(await window.amphix.robot.imageTopics(robotId))
    } catch (err) {
      setFound({ ok: false, topics: [], message: (err as Error).message })
    } finally {
      setScanning(false)
    }
  }, [robotId])
  useEffect(() => void scan(), [scan])

  // Like rqt, keep showing the chosen topic when a scan does not find it: it may come back.
  const names = found?.topics.map((entry) => entry.topic) ?? []
  const missing = !!topic && !!found?.ok && !names.includes(topic)
  const options = [
    { value: '', label: t('video.none') },
    ...names.map((name) => ({ value: name })),
    ...(topic && !names.includes(topic) ? [{ value: topic, label: missing ? t('video.missing', { topic }) : topic }] : []),
  ]
  const hasPicture = !!topic && state.width > 0

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void frame.current?.requestFullscreen()
  }
  const save = () =>
    canvas.current?.toBlob((blob) => {
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      const time = new Date().toISOString().replace(/[:.]/g, '-')
      link.download = `${topic.slice(1).replaceAll('/', '_')}_${time}.png`
      link.click()
      URL.revokeObjectURL(url)
    })

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <Select
          value={topic}
          options={options}
          onChange={(value) => {
            setState(NO_IMAGE)
            change({ topic: value })
          }}
          className='min-w-0 max-w-full flex-1 basis-64 rounded-lg border border-ink-700 bg-ink-850 px-3 py-1.5 font-mono text-xs'
          listClassName='font-mono text-xs'
          aria-label={t('video.topic')}
        />
        <IconButton label={scanning ? t('video.scanning') : t('video.refresh')} disabled={scanning} onClick={() => void scan()}>
          <span className={cx(scanning && 'animate-spin')}>
            <ReloadIcon />
          </span>
        </IconButton>
        <IconButton label={t('video.rotate')} disabled={!topic} onClick={() => change({ turns: (turns + 1) % 4 })}>
          <RotateIcon />
        </IconButton>
        <IconButton label={t('video.save')} disabled={!hasPicture} onClick={save}>
          <SaveIcon />
        </IconButton>
        <IconButton label={t('video.fullscreen')} disabled={!topic} onClick={fullscreen}>
          <FullscreenIcon />
        </IconButton>
      </div>

      {found && !found.ok && (
        <p className='text-xs text-warn'>
          {found.unsupported ? t('video.unsupported') : t('video.scanFailed', { message: found.message })}
        </p>
      )}
      {found?.ok && names.length === 0 && <p className='text-xs text-ink-400'>{t('video.noTopics')}</p>}

      {topic ? (
        <div ref={frame} className='relative h-[28rem] overflow-hidden rounded-lg border border-ink-800 bg-black'>
          <ImageView canvas={canvas} robotId={robotId} topic={topic} turns={turns} onState={setState} />
          <div className='absolute top-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-2 rounded-md bg-black/60 px-2 py-1 font-mono text-[11px] text-ink-200'>
            <span className={cx('h-2 w-2 shrink-0 rounded-full', PHASE_DOT[state.phase])} />
            <span className='truncate'>
              {state.phase === 'live' && hasPicture
                ? `${state.width}×${state.height} · ${state.encoding} · ${state.fps.toFixed(1)} fps`
                : t(`video.phase.${state.phase}`)}
            </span>
          </div>
          {state.phase === 'error' && state.message && (
            <div className='absolute inset-0 grid place-items-center bg-black/60 p-6 text-center font-mono text-xs text-danger'>
              {state.message}
            </div>
          )}
        </div>
      ) : (
        <div className='grid h-52 place-items-center rounded-lg border border-dashed border-ink-700 text-sm text-ink-400'>
          {t('video.choose')}
        </div>
      )}
    </div>
  )
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick(): void
  children: ReactNode
}) {
  return (
    <button
      type='button'
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className='rounded-lg border border-ink-700 bg-ink-850 p-2 text-ink-200 transition hover:border-ink-400 disabled:cursor-not-allowed disabled:opacity-40'
    >
      {children}
    </button>
  )
}
