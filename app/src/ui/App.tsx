import { useEffect, useState } from 'react'
import type { Key } from '../lib/i18n'
import { store, useApp, useT } from '../store'
import { Composer } from './Composer'
import { Home } from './Home'
import { Insights } from './Insights'
import { FoldMark, Icon } from './kit'
import { Me } from './Me'
import { SignIn } from './SignIn'
import { Timeline } from './Timeline'

const TABS: { id: string; icon: string; label: Key }[] = [
  { id: 'home', icon: 'home', label: 'today' },
  { id: 'timeline', icon: 'calendar', label: 'timeline' },
  { id: 'insights', icon: 'chart', label: 'insights' },
  { id: 'me', icon: 'user', label: 'me' },
]

function useTab(): string {
  const read = () => location.hash.replace(/^#\/?/, '').split('?')[0] || 'home'
  const [tab, setTab] = useState(read)
  useEffect(() => {
    const on = () => {
      setTab(read())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return TABS.some((t) => t.id === tab) ? tab : 'home'
}

function ToastHost() {
  const toast = useApp((s) => s.toast)
  if (!toast) return null
  return (
    <div className="toast" role="status">
      <span>{toast.text}</span>
      {toast.action && (
        <button onClick={() => { toast.action!.run(); store.set({ toast: null }) }}>{toast.action.label}</button>
      )}
    </div>
  )
}

function Shell() {
  const t = useT()
  const tab = useTab()
  return (
    <>
      <main className="main">
        {tab === 'home' && <Home />}
        {tab === 'timeline' && <Timeline />}
        {tab === 'insights' && <Insights />}
        {tab === 'me' && <Me />}
      </main>
      <div className="dock">
        {tab !== 'me' && <Composer />}
        <nav className="tabs" aria-label="Sections">
          {TABS.map((x) => (
            <a key={x.id} href={`#/${x.id}`} className={tab === x.id ? 'on' : ''} aria-current={tab === x.id ? 'page' : undefined}>
              <Icon name={x.icon} />
              <span>{t(x.label)}</span>
            </a>
          ))}
        </nav>
      </div>
    </>
  )
}

export function App() {
  const phase = useApp((s) => s.phase)
  const error = useApp((s) => s.error)
  if (phase === 'loading') return <div className="splash" aria-busy="true"><span className="logo"><FoldMark size={76} /></span></div>
  if (phase === 'failed') {
    return (
      <div className="splash">
        <p className="error">Fold couldn’t start: {error}</p>
        <button className="secondary" onClick={() => location.reload()}>Reload</button>
      </div>
    )
  }
  return (
    <>
      {phase === 'signed-out' ? <SignIn /> : <Shell />}
      <ToastHost />
    </>
  )
}
