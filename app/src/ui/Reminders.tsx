/* Turning reminders on: notification permission, a push subscription signed for the server's VAPID key, and a
 * test push. iPhone only allows web push for apps added to the Home Screen (iOS 16.4+), so that's explained
 * instead of showing a switch that can't work. */
import { useEffect, useState } from 'react'
import { api } from '../api'
import { toast, useApp, useT } from '../store'

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

type Support = 'yes' | 'install-first' | 'no'

function support(): Support {
  const push = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  const ios = /iPhone|iPad/.test(navigator.userAgent)
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
  if (ios && !installed) return 'install-first'
  return push ? 'yes' : 'no'
}

export function Reminders() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const can = support()
  const hi = lang === 'hi'

  useEffect(() => {
    if (can !== 'yes') return
    navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()).then((s) => setOn(!!s), () => setOn(false))
  }, [can])

  async function enable() {
    setBusy(true)
    try {
      if ((await Notification.requestPermission()) !== 'granted') {
        toast(hi ? 'सूचनाएँ बंद हैं: सेटिंग्स में चालू करें' : 'Notifications are blocked: allow them in Settings')
        return
      }
      const reg = await navigator.serviceWorker.ready
      const { key } = await api.get<{ key: string }>('/api/push/key')
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) })
      const json = sub.toJSON()
      await api.post('/api/push/subscribe', { endpoint: json.endpoint, keys: json.keys })
      await api.post('/api/push/test')
      setOn(true)
    } catch (e) {
      toast(`${t('error')}: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  async function disable() {
    setBusy(true)
    try {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
      if (sub) {
        await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => undefined)
        await sub.unsubscribe()
      }
      setOn(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2 className="section-head"><span>{hi ? 'रिमाइंडर' : 'Reminders'}</span></h2>
      <div className="panel">
        <p className="muted small">{hi
          ? 'बिल, कार्ड और उधार की तारीख़ से एक दिन पहले और उस दिन सुबह 9 बजे सूचना।'
          : 'A notification at 9 am the day before and on the day a bill, card or loan is due.'}</p>
        {can === 'install-first' && <p className="notice">{hi
          ? 'iPhone पर: Safari में शेयर → “होम स्क्रीन में जोड़ें”, फिर होम स्क्रीन से हिसाब खोलकर यहाँ चालू करें।'
          : 'On iPhone: in Safari tap Share → “Add to Home Screen”, open Hisaab from the Home Screen, then turn this on.'}</p>}
        {can === 'no' && <p className="muted small">{hi ? 'यह ब्राउज़र सूचनाएँ नहीं भेज सकता।' : 'This browser can’t receive reminders.'}</p>}
        {can === 'yes' && on !== null && (
          on
            ? <div className="row-between"><span>✓ {hi ? 'चालू' : 'On'}</span><button className="link" disabled={busy} onClick={disable}>{hi ? 'बंद करें' : 'Turn off'}</button></div>
            : <button className="primary wide" disabled={busy} onClick={enable}>{hi ? 'रिमाइंडर चालू करें' : 'Turn on reminders'}</button>
        )}
      </div>
    </section>
  )
}
