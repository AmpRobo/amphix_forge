import { useState } from 'react'
import type { RobotCommand } from '@shared/ipc'
import { JointChart } from '@/components/JointChart'
import { JointTable } from '@/components/JointTable'
import { Button, Card, ConnectionBadge, EmptyState, Stat } from '@/components/ui'
import { useRobots } from '@/state/robots'

const MODE_LABEL = { idle: 'IDLE', running: 'RUNNING', homing: 'HOMING', estop: 'E-STOP' } as const

export function Dashboard({ onOpenRobots }: { onOpenRobots: () => void }) {
  const { robots, selected, select, connect, disconnect, command } = useRobots()
  const [feedback, setFeedback] = useState<string>()

  if (!selected) {
    return <EmptyState title='No robots registered'>Add a driver in electron/main/robots/manager.ts.</EmptyState>
  }

  const { descriptor, state, latest, history } = selected
  const online = state === 'connected'

  const send = async (cmd: RobotCommand) => {
    const result = await command(descriptor.id, cmd)
    setFeedback(result.ok ? undefined : result.message)
  }

  const temp = latest?.temperature
  const battery = latest?.battery

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <div className='flex items-center gap-3'>
          <select
            value={descriptor.id}
            onChange={(e) => select(e.target.value)}
            className='rounded-lg border border-ink-700 bg-ink-850 px-3 py-1.5 text-base font-semibold'
            aria-label='Active robot'
          >
            {robots.map((r) => (
              <option key={r.descriptor.id} value={r.descriptor.id}>
                {r.descriptor.name}
              </option>
            ))}
          </select>
          <ConnectionBadge state={state} />
          <span className='font-mono text-xs text-ink-400'>{descriptor.address}</span>
        </div>
        {online ? (
          <Button onClick={() => disconnect(descriptor.id)}>Disconnect</Button>
        ) : (
          <div className='flex gap-2'>
            <Button variant='ghost' onClick={onOpenRobots}>
              Manage robots
            </Button>
            <Button variant='primary' disabled={state === 'connecting'} onClick={() => connect(descriptor.id)}>
              {state === 'connecting' ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
        )}
      </header>

      <div className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
        <Stat
          label='Mode'
          value={latest ? MODE_LABEL[latest.mode] : '—'}
          tone={latest?.mode === 'estop' ? 'danger' : undefined}
        />
        <Stat
          label='Battery'
          value={battery === undefined ? '—' : battery.toFixed(1)}
          unit={battery === undefined ? undefined : '%'}
          tone={battery !== undefined && battery < 20 ? 'warn' : undefined}
        />
        <Stat
          label='Motor temp'
          value={temp === undefined ? '—' : temp.toFixed(1)}
          unit={temp === undefined ? undefined : '°C'}
          tone={temp !== undefined && temp > 55 ? 'warn' : undefined}
        />
        <Stat label='Telemetry' value={online ? '20' : '—'} unit={online ? 'Hz' : undefined} />
      </div>

      <div className='grid gap-4 xl:grid-cols-[1.4fr_1fr]'>
        <Card title='Joint trajectories'>
          {online ? (
            <JointChart history={history} jointNames={descriptor.jointNames} />
          ) : (
            <div className='grid h-52 place-items-center text-sm text-ink-400'>Connect to stream telemetry.</div>
          )}
        </Card>
        <Card title='Joint positions'>
          <JointTable names={descriptor.jointNames} limits={descriptor.jointLimits} values={latest?.joints} />
        </Card>
      </div>

      <Card title='Control'>
        <div className='flex flex-wrap items-center gap-2'>
          <Button disabled={!online} onClick={() => send({ type: 'home' })}>
            Home
          </Button>
          <Button variant='primary' disabled={!online} onClick={() => send({ type: 'run' })}>
            Run demo trajectory
          </Button>
          <Button disabled={!online} onClick={() => send({ type: 'stop' })}>
            Stop
          </Button>
          <div className='flex-1' />
          {feedback && <span className='text-sm text-warn'>{feedback}</span>}
          <Button variant='danger' disabled={!online} onClick={() => send({ type: 'estop' })} className='px-6'>
            E-STOP
          </Button>
        </div>
      </Card>
    </div>
  )
}
