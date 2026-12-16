import { APP_URL, DEMO } from '../demo'
import { useT } from '../store'

/** In the portfolio demo only: a clear way from the made-up books to the real app. */
export function DemoCta() {
  const t = useT()
  if (!DEMO) return null
  return (
    <a className="demo-cta" href={APP_URL} target="_blank" rel="noopener">
      <span>{t('likeIt')}</span>
      <b>{t('openApp')} ↗</b>
    </a>
  )
}
