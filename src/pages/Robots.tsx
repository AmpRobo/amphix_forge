import { Button, Card, ConnectionBadge } from '@/components/ui'
import { useI18n } from '@/i18n'
import { useRobots } from '@/state/robots'

export function Robots({ onOpenDashboard }: { onOpenDashboard: () => void }) {
  const { robots, select, connect, disconnect } = useRobots()
  const { t } = useI18n()

  return (
    <div className='flex flex-col gap-4'>
      <header className='flex items-center justify-between'>
        <div>
          <h1 className='text-lg font-semibold'>{t('robots.title')}</h1>
          <p className='text-sm text-ink-400'>{t('robots.subtitle')}</p>
        </div>
        <Button disabled title={t('robots.addSoon')}>
          {t('robots.add')}
        </Button>
      </header>

      <Card>
        <table className='w-full text-left text-sm'>
          <thead className='text-[11px] uppercase tracking-[0.14em] text-ink-400'>
            <tr>
              <th className='pb-2 font-semibold'>{t('robots.col.name')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.model')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.transport')}</th>
              <th className='pb-2 font-semibold'>{t('robots.col.address')}</th>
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
                      {t('robots.open')}
                    </Button>
                    {state === 'connected' ? (
                      <Button onClick={() => disconnect(d.id)}>{t('common.disconnect')}</Button>
                    ) : (
                      <Button variant='primary' disabled={state === 'connecting'} onClick={() => connect(d.id)}>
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
