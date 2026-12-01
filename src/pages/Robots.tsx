import { Button, Card, ConnectionBadge } from '@/components/ui'
import { useRobots } from '@/state/robots'

export function Robots({ onOpenDashboard }: { onOpenDashboard: () => void }) {
  const { robots, select, connect, disconnect } = useRobots()

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex items-center justify-between'>
        <div>
          <h1 className='text-lg font-semibold'>Vehicles</h1>
          <p className='text-sm text-ink-400'>Registered devices and their transport links.</p>
        </div>
        <Button disabled title='Coming soon: serial / TCP / ROS 2 discovery'>
          + Add robot
        </Button>
      </header>

      <Card>
        <table className='w-full text-left text-sm'>
          <thead className='text-[11px] uppercase tracking-[0.14em] text-ink-400'>
            <tr>
              <th className='pb-2 font-semibold'>Name</th>
              <th className='pb-2 font-semibold'>Model</th>
              <th className='pb-2 font-semibold'>Transport</th>
              <th className='pb-2 font-semibold'>Address</th>
              <th className='pb-2 font-semibold'>Status</th>
              <th className='pb-2' />
            </tr>
          </thead>
          <tbody className='divide-y divide-ink-800'>
            {robots.map(({ descriptor: d, state, message }) => (
              <tr key={d.id}>
                <td className='py-3 font-medium'>{d.name}</td>
                <td className='py-3 text-ink-200'>{d.model}</td>
                <td className='py-3'>
                  <span className='rounded bg-ink-800 px-1.5 py-0.5 font-mono text-xs'>{d.transport}</span>
                </td>
                <td className='py-3 font-mono text-xs text-ink-400'>{d.address}</td>
                <td className='py-3' title={message}>
                  <ConnectionBadge state={state} />
                </td>
                <td className='py-3 text-right'>
                  <div className='inline-flex gap-2'>
                    <Button
                      variant='ghost'
                      onClick={() => {
                        select(d.id)
                        onOpenDashboard()
                      }}
                    >
                      Open
                    </Button>
                    {state === 'connected' ? (
                      <Button onClick={() => disconnect(d.id)}>Disconnect</Button>
                    ) : (
                      <Button variant='primary' disabled={state === 'connecting'} onClick={() => connect(d.id)}>
                        {state === 'connecting' ? 'Connecting…' : 'Connect'}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  )
}
