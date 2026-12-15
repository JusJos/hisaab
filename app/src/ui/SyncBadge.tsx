import { DEMO } from '../demo'
import { getEngine, useApp, useT } from '../store'

/** One honest line about where your data is: on this phone, on its way, or synced. */
export function SyncBadge() {
  const t = useT()
  const sync = useApp((s) => s.sync)
  const persistent = useApp((s) => s.persistent)
  if (DEMO) return <span className="sync ok" title={t('demoNote')}><span className="dot" aria-hidden="true" /><span>{t('demo')}</span></span>
  const label = sync.status === 'syncing' ? t('syncing')
    : sync.status === 'offline' ? t('offline')
    : sync.status === 'signed-out' ? t('signedOutSync')
    : sync.status === 'error' ? t('error')
    : sync.pending > 0 ? `${sync.pending} ${t('waiting')}` : t('synced')
  const tone = sync.status === 'idle' && sync.pending === 0 ? 'ok' : sync.status === 'error' ? 'bad' : 'wait'
  return (
    <button className={`sync ${tone}`} onClick={() => void getEngine()?.sync()} title={persistent ? undefined : t('notPersistent')}>
      <span className="dot" aria-hidden="true" />
      <span>{label}</span>
      {!persistent && <span aria-label={t('notPersistent')}> ⚠︎</span>}
    </button>
  )
}
