import { useState, type FormEvent } from 'react'
import { api, ApiError, Offline } from '../api'
import { setLang, signedIn, useApp, useT } from '../store'

function deviceName(): string {
  const ua = navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Browser'
  const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : ''
  return browser ? `${os} · ${browser}` : os
}

export function SignIn() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [phone, setPhone] = useState('')
  const [shown, setShown] = useState('')
  const [code, setCode] = useState('')
  const [testCode, setTestCode] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const explain = (e: unknown) => setError(e instanceof Offline ? t('offline') : e instanceof ApiError ? e.message : t('error'))

  async function send(e?: FormEvent) {
    e?.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await api.post<{ phone: string; test_code?: string }>('/api/auth/code', { phone })
      setShown(r.phone)
      setTestCode(r.test_code ?? null)
      setCode('')
      setStep('code')
    } catch (err) {
      explain(err)
    } finally {
      setBusy(false)
    }
  }

  async function verify(value = code, e?: FormEvent) {
    e?.preventDefault()
    if (value.length !== 6 || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await api.post<{ user_id: string; device_id: string }>('/api/auth/verify', { phone: shown, code: value, device: deviceName() })
      await signedIn(r.user_id, r.device_id)
    } catch (err) {
      explain(err)
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="signin">
      <div className="signin-brand">
        <div className="logo" aria-hidden="true">₹</div>
        <h1>{t('appName')}</h1>
        <p>{t('tagline')}</p>
      </div>
      {step === 'phone' ? (
        <form onSubmit={send} className="signin-form">
          <label className="field">
            <span>{t('phone')}</span>
            <div className="phone-input">
              <span className="prefix">+91</span>
              <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel-national"
                placeholder="98765 43210" autoFocus required maxLength={20} />
            </div>
          </label>
          <button className="primary" disabled={busy || phone.replace(/\D/g, '').length < 10}>{t('sendCode')}</button>
        </form>
      ) : (
        <form onSubmit={(e) => verify(code, e)} className="signin-form">
          <p className="muted">{t('codeSent')} {shown}</p>
          {testCode && <p className="notice">{t('testCode')} <strong className="mono">{testCode}</strong></p>}
          <label className="field">
            <span>{t('code')}</span>
            <input className="code-input mono" value={code} inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, '').slice(0, 6)
                setCode(v)
                if (v.length === 6) void verify(v)
              }} />
          </label>
          <button className="primary" disabled={busy || code.length !== 6}>{t('verify')}</button>
          <div className="row-between">
            <button type="button" className="link" onClick={() => setStep('phone')}>{t('changeNumber')}</button>
            <button type="button" className="link" onClick={() => send()} disabled={busy}>{t('resend')}</button>
          </div>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="lang-switch">
        <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>English</button>
        <button className={lang === 'hi' ? 'on' : ''} onClick={() => setLang('hi')}>हिंदी</button>
      </div>
    </main>
  )
}
