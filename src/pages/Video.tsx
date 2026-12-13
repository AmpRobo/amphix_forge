import { useRef, useState, type ReactNode } from 'react'
import { CameraDialog } from '@/components/CameraDialog'
import { FullscreenIcon, ReloadIcon } from '@/components/icons'
import { Select } from '@/components/Select'
import { StreamView, type StreamState } from '@/components/StreamView'
import { Button, cx, EmptyState } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useCameras, type Camera } from '@/state/cameras'
import { useRobots } from '@/state/robots'

/**
 * Camera streams of one robot, like transAct's Video page: pick a robot at the top,
 * its cameras play below in a grid. Cameras are configured per robot on this computer.
 */
export function Video() {
  const { robots, selected, select } = useRobots()
  const { t } = useI18n()
  const robotId = selected?.descriptor.id
  const { cameras, upsert, remove } = useCameras(robotId)
  const [editing, setEditing] = useState<Camera | 'new'>()

  if (!selected) {
    return <EmptyState title={t('dashboard.empty.title')}>{t('dashboard.empty.body')}</EmptyState>
  }
  const { descriptor } = selected

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-3'>
          <Select
            value={descriptor.id}
            options={robots.map((r) => ({ value: r.descriptor.id, label: r.descriptor.name }))}
            onChange={select}
            className='rounded-lg border border-ink-700 bg-ink-850 px-3 py-1.5 text-base font-semibold'
            listClassName='text-sm'
            aria-label={t('dashboard.activeRobot')}
          />
          {descriptor.online !== undefined && (
            <span className='inline-flex items-center gap-1.5 text-xs text-ink-400'>
              <span className={cx('h-1.5 w-1.5 rounded-full', descriptor.online ? 'bg-ok' : 'bg-ink-600')} />
              {descriptor.online ? t('robots.online') : t('robots.offline')}
            </span>
          )}
          <span className='text-xs text-ink-400'>{t('video.count', { count: cameras.length })}</span>
        </div>
        <Button variant='primary' onClick={() => setEditing('new')}>
          {t('video.add')}
        </Button>
      </header>

      {cameras.length === 0 ? (
        <div className='flex min-h-80 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-ink-700 p-6 text-center'>
          <div className='text-base font-semibold text-ink-200'>{t('video.empty.title')}</div>
          <p className='max-w-md text-sm text-ink-400'>{t('video.empty.body')}</p>
          <div className='flex gap-2'>
            <Button
              variant='ghost'
              onClick={() => upsert({ id: crypto.randomUUID(), name: t('video.kind.test'), kind: 'test', url: '' })}
            >
              {t('video.addTest')}
            </Button>
            <Button variant='primary' onClick={() => setEditing('new')}>
              {t('video.add')}
            </Button>
          </div>
        </div>
      ) : (
        <div className={cx('grid gap-4', cameras.length > 1 && 'xl:grid-cols-2')}>
          {cameras.map((c) => (
            <CameraTile
              key={c.id}
              camera={c}
              robotName={descriptor.name}
              onEdit={() => setEditing(c)}
              onRemove={() => {
                if (window.confirm(t('video.removeConfirm', { name: c.name }))) remove(c.id)
              }}
            />
          ))}
        </div>
      )}

      <CameraDialog
        open={editing !== undefined}
        camera={editing === 'new' ? undefined : editing}
        robotName={descriptor.name}
        onSave={upsert}
        onClose={() => setEditing(undefined)}
      />
    </div>
  )
}

const PHASE_DOT: Record<StreamState['phase'], string> = {
  connecting: 'bg-warn animate-pulse',
  live: 'bg-ok',
  error: 'bg-danger',
}

function CameraTile({
  camera,
  robotName,
  onEdit,
  onRemove,
}: {
  camera: Camera
  robotName: string
  onEdit(): void
  onRemove(): void
}) {
  const { t } = useI18n()
  const [state, setState] = useState<StreamState>({ phase: 'connecting' })
  // Bumping the key remounts the player, which reconnects it.
  const [attempt, setAttempt] = useState(0)
  const frame = useRef<HTMLDivElement>(null)

  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void frame.current?.requestFullscreen()
  }

  return (
    <section className='overflow-hidden rounded-xl border border-ink-700 bg-ink-900'>
      <header className='flex items-center gap-3 border-b border-ink-800 px-4 py-2'>
        <span className={cx('h-2 w-2 shrink-0 rounded-full', PHASE_DOT[state.phase])} title={t(`video.phase.${state.phase}`)} />
        <h2 className='min-w-0 truncate text-sm font-semibold'>{camera.name}</h2>
        <span className='rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[11px] text-ink-400'>{camera.kind}</span>
        <span className='min-w-0 flex-1 truncate font-mono text-[11px] text-ink-600' title={camera.url}>
          {camera.url}
        </span>
        <div className='flex shrink-0 items-center gap-1'>
          <IconButton label={t('video.reload')} onClick={() => setAttempt((n) => n + 1)}>
            <ReloadIcon />
          </IconButton>
          <IconButton label={t('video.fullscreen')} onClick={fullscreen}>
            <FullscreenIcon />
          </IconButton>
          <Button variant='ghost' className='px-2 py-1 text-xs' onClick={onEdit}>
            {t('video.edit')}
          </Button>
          <Button variant='ghost' className='px-2 py-1 text-xs' onClick={onRemove}>
            {t('video.remove')}
          </Button>
        </div>
      </header>
      <div ref={frame} className='relative aspect-video bg-black'>
        <StreamView key={attempt} camera={camera} label={`${robotName} · ${camera.name}`} onState={setState} />
        {state.phase !== 'live' && (
          <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/60 text-center'>
            <span className={cx('text-sm font-semibold', state.phase === 'error' ? 'text-danger' : 'text-ink-200')}>
              {t(`video.phase.${state.phase}`)}
            </span>
            {state.phase === 'error' && state.message && (
              <span className='max-w-[80%] font-mono text-xs text-ink-400'>{state.message}</span>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick(): void; children: ReactNode }) {
  return (
    <button
      type='button'
      onClick={onClick}
      title={label}
      aria-label={label}
      className='rounded-md p-1.5 text-ink-400 transition hover:bg-ink-800 hover:text-ink-50'
    >
      {children}
    </button>
  )
}
