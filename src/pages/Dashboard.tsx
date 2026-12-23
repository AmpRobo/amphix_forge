import { lazy, Suspense, useState } from 'react'
import type { RobotCommand } from '@shared/ipc'
import { JointChart } from '@/components/JointChart'
import { JointTable } from '@/components/JointTable'
import { Select } from '@/components/Select'
import { VideoPanel } from '@/components/VideoPanel'
import { Button, Card, ConnectionBadge, EmptyState, Stat } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useRobots } from '@/state/robots'

// Three.js is large: load it only once a robot is connected and the view is shown.
const PointCloudView = lazy(() => import('@/components/PointCloudView'))

export function Dashboard({ onOpenRobots }: { onOpenRobots: () => void }) {
  const { robots, selected, select, connect, disconnect, command } = useRobots()
  const [feedback, setFeedback] = useState<string>()
  const { t } = useI18n()

  if (!selected) {
    return <EmptyState title={t('dashboard.empty.title')}>{t('dashboard.empty.body')}</EmptyState>
  }

  const { descriptor, state, message, latest, history } = selected
  const online = state === 'connected'

  const send = async (cmd: RobotCommand) => {
    const result = await command(descriptor.id, cmd)
    setFeedback(result.ok ? undefined : result.message)
  }

  const temp = latest?.temperature
  const battery = latest?.battery
  const cpu = latest?.cpu
  const memory = latest?.memory

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex flex-col items-start gap-2'>
          <Select
            value={descriptor.id}
            options={robots.map((r) => ({ value: r.descriptor.id, label: r.descriptor.name }))}
            onChange={select}
            className='rounded-lg border border-ink-700 bg-ink-850 px-3 py-1.5 text-base font-semibold'
            listClassName='text-sm'
            aria-label={t('dashboard.activeRobot')}
          />
          <div className='flex flex-wrap items-center gap-3'>
            <ConnectionBadge state={state} />
            <span className='font-mono text-xs text-ink-400'>{descriptor.address}</span>
            {state === 'error' && message && <span className='text-xs text-danger'>{message}</span>}
          </div>
        </div>
        {online ? (
          <Button onClick={() => disconnect(descriptor.id)}>{t('common.disconnect')}</Button>
        ) : (
          <div className='flex gap-2'>
            <Button variant='ghost' onClick={onOpenRobots}>
              {t('dashboard.manageRobots')}
            </Button>
            <Button variant='primary' disabled={state === 'connecting'} onClick={() => connect(descriptor.id)}>
              {state === 'connecting' ? t('common.connecting') : t('common.connect')}
            </Button>
          </div>
        )}
      </header>

      <div className='grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6'>
        <Stat
          label={t('dashboard.mode')}
          value={latest ? t(`mode.${latest.mode}`) : '—'}
          tone={latest?.mode === 'estop' ? 'danger' : undefined}
        />
        <Stat
          label={t('dashboard.battery')}
          value={battery === undefined ? '—' : battery.toFixed(1)}
          unit={battery === undefined ? undefined : '%'}
          tone={battery !== undefined && battery < 20 ? 'warn' : undefined}
        />
        <Stat
          label={descriptor.temperatureLabel ?? t('dashboard.motorTemp')}
          value={temp === undefined ? '—' : temp.toFixed(1)}
          unit={temp === undefined ? undefined : '°C'}
          tone={temp !== undefined && temp > 55 ? 'warn' : undefined}
        />
        <Stat
          label={t('dashboard.cpu')}
          value={cpu === undefined ? '—' : cpu.toFixed(0)}
          unit={cpu === undefined ? undefined : '%'}
          tone={cpu !== undefined && cpu > 90 ? 'warn' : undefined}
        />
        <Stat
          label={t('dashboard.memory')}
          value={memory === undefined ? '—' : memory.toFixed(0)}
          unit={memory === undefined ? undefined : '%'}
          tone={memory !== undefined && memory > 90 ? 'warn' : undefined}
        />
        <Stat
          label={t('dashboard.telemetry')}
          value={online ? String(descriptor.telemetryHz ?? 20) : '—'}
          unit={online ? 'Hz' : undefined}
        />
      </div>

      <Card title={t('cloud.title')}>
        {online ? (
          <Suspense fallback={<div className='h-[28rem] rounded-lg border border-ink-800 bg-ink-950' />}>
            <PointCloudView
              key={descriptor.id}
              robotId={descriptor.id}
              arm={descriptor.transport === 'simulated'}
              modelRev={descriptor.modelRev}
              jointNames={descriptor.jointNames}
            />
          </Suspense>
        ) : (
          <div className='grid h-52 place-items-center text-sm text-ink-400'>{t('cloud.connect')}</div>
        )}
      </Card>

      <VideoPanel key={descriptor.id} robotId={descriptor.id} robotName={descriptor.name} />

      <div className='grid gap-4 xl:grid-cols-[1.4fr_1fr]'>
        <Card title={t('dashboard.jointTrajectories')}>
          {online ? (
            <JointChart history={history} jointNames={descriptor.jointNames} />
          ) : (
            <div className='grid h-52 place-items-center text-sm text-ink-400'>{t('dashboard.connectToStream')}</div>
          )}
        </Card>
        <Card title={t('dashboard.jointPositions')}>
          {descriptor.jointNames.length === 0 && (
            <p className='text-sm text-ink-400'>{online ? t('dashboard.noJoints') : t('dashboard.jointsAfterConnect')}</p>
          )}
          <JointTable names={descriptor.jointNames} limits={descriptor.jointLimits} values={latest?.joints} />
        </Card>
      </div>

      <Card title={t('dashboard.control')}>
        <div className='flex flex-wrap items-center gap-2'>
          <Button disabled={!online} onClick={() => send({ type: 'home' })}>
            {t('dashboard.home')}
          </Button>
          <Button variant='primary' disabled={!online} onClick={() => send({ type: 'run' })}>
            {descriptor.transport === 'simulated' ? t('dashboard.runDemo') : t('dashboard.run')}
          </Button>
          <Button disabled={!online} onClick={() => send({ type: 'stop' })}>
            {t('dashboard.stop')}
          </Button>
          <div className='flex-1' />
          {online && feedback && <span className='text-sm text-warn'>{feedback}</span>}
          <Button variant='danger' disabled={!online} onClick={() => send({ type: 'estop' })} className='px-6'>
            {t('dashboard.estop')}
          </Button>
        </div>
      </Card>
    </div>
  )
}
