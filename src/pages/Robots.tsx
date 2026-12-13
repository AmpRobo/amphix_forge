import { useEffect, useState } from 'react'
import type { BrokerInfo, RobotDescriptor } from '@shared/ipc'
import { AddBrokerDialog } from '@/components/AddBrokerDialog'
import { Button, Card, ConnectionBadge, cx } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useRobots } from '@/state/robots'

function useBrokers() {
  const [brokers, setBrokers] = useState<BrokerInfo[]>([])
  useEffect(() => {
    let cancelled = false
    void window.amphix.broker.list().then((list) => !cancelled && setBrokers(list))
    const off = window.amphix.broker.onChanged(setBrokers)
    return () => {
      cancelled = true
      off()
    }
  }, [])
  return brokers
}

/** MQTT robots: presence and last retained state; simulated ones have neither. */
function Presence({ d }: { d: RobotDescriptor }) {
  const { t } = useI18n()
  if (d.online === undefined) return <span className='text-ink-600'>—</span>
  const last = d.lastState
  return (
    <span className='inline-flex flex-col gap-0.5'>
      <span className='inline-flex items-center gap-1.5 text-xs'>
        <span className={cx('h-1.5 w-1.5 rounded-full', d.online ? 'bg-ok' : 'bg-ink-600')} />
        {d.online ? t('robots.online') : t('robots.offline')}
      </span>
      {last && (
        <span className='font-mono text-[11px] text-ink-400' title={new Date(last.timestamp).toLocaleString()}>
          {t(`mode.${last.mode}`)}
          {last.battery !== undefined && ` · ${last.battery.toFixed(0)}%`}
        </span>
      )}
    </span>
  )
}

export function Robots({ onOpenDashboard }: { onOpenDashboard: () => void }) {
  const { robots, select, connect, disconnect } = useRobots()
  const brokers = useBrokers()
  const { t } = useI18n()
  const [adding, setAdding] = useState(false)
  const [feedback, setFeedback] = useState<string>()

  const removeBroker = async (b: BrokerInfo) => {
    if (!window.confirm(t('brokers.removeConfirm', { name: b.name, count: b.robotCount }))) return
    const result = await window.amphix.broker.remove(b.id)
    setFeedback(result.ok ? undefined : result.message)
  }

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex items-center justify-between'>
        <div>
          <h1 className='text-lg font-semibold'>{t('nav.dashboard')}</h1>
          <p className='text-sm text-ink-400'>{t('robots.subtitle')}</p>
        </div>
        <Button onClick={() => setAdding(true)}>{t('brokers.add')}</Button>
      </header>
      <AddBrokerDialog open={adding} onClose={() => setAdding(false)} />
      {feedback && <p className='text-sm text-warn'>{feedback}</p>}

      <Card title={t('brokers.title')}>
        {brokers.length === 0 ? (
          <p className='text-sm text-ink-400'>{t('brokers.empty')}</p>
        ) : (
          <table className='w-full text-left text-sm'>
            <thead className='text-[11px] uppercase tracking-[0.14em] text-ink-400'>
              <tr>
                <th className='pb-2 font-semibold'>{t('robots.col.name')}</th>
                <th className='pb-2 font-semibold'>{t('brokers.col.url')}</th>
                <th className='pb-2 font-semibold'>{t('brokers.col.robots')}</th>
                <th className='pb-2 font-semibold'>{t('robots.col.status')}</th>
                <th className='pb-2' />
              </tr>
            </thead>
            <tbody className='divide-y divide-ink-800'>
              {brokers.map((b) => (
                <tr key={b.id}>
                  <td className='py-3 font-medium'>{b.name}</td>
                  <td className='py-3 font-mono text-xs text-ink-400'>
                    {b.url}
                    {b.username && ` · ${b.username}`}
                    <div className='text-ink-600'>{b.topicPrefix}</div>
                  </td>
                  <td className='py-3 font-mono text-xs'>{b.robotCount}</td>
                  <td className='py-3'>
                    <ConnectionBadge state={b.state} />
                    {b.state === 'connected' && (
                      <div className='mt-1 text-xs text-ink-400'>
                        {t('brokers.onlineCount', {
                          count: robots.filter((r) => r.descriptor.brokerId === b.id && r.descriptor.online).length,
                        })}
                      </div>
                    )}
                    {b.state !== 'connected' && b.message && (
                      <div className='mt-1 max-w-72 text-xs text-danger' title={b.message}>
                        {b.message}
                      </div>
                    )}
                  </td>
                  <td className='py-3 text-right'>
                    <Button variant='ghost' onClick={() => void removeBroker(b)}>
                      {t('brokers.remove')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={t('robots.listTitle')}>
        <table className='w-full text-left text-sm'>
          <thead className='text-[11px] uppercase tracking-[0.14em] text-ink-400'>
            <tr>
              <th className='pb-2 font-semibold'>{t('robots.col.name')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.model')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.transport')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.address')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.presence')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.status')}</th>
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
                <td className='py-3'>
                  <Presence d={d} />
                </td>
                <td className='py-3'>
                  <ConnectionBadge state={state} />
                  {state === 'error' && message && (
                    <div className='mt-1 max-w-72 text-xs text-danger' title={message}>
                      {message}
                    </div>
                  )}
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
                      {t('robots.open')}
                    </Button>
                    {state === 'connected' ? (
                      <Button onClick={() => disconnect(d.id)}>{t('common.disconnect')}</Button>
                    ) : (
                      <Button
                        variant='primary'
                        disabled={state === 'connecting' || d.online === false}
                        onClick={() => connect(d.id)}
                      >
                        {state === 'connecting' ? t('common.connecting') : t('common.connect')}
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
