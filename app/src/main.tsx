import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { DEMO } from './demo'
import { boot, store } from './store'
import { App } from './ui/App'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'

document.documentElement.lang = store.state.lang

if ('serviceWorker' in navigator && import.meta.env.PROD && !DEMO) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker', e))
}
// ask the browser not to clear this site's storage under pressure (the books live here)
if (!DEMO) navigator.storage?.persist?.().catch(() => undefined)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
void boot()
