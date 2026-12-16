/* Sign in. Passkeys first: Face ID, a fingerprint or the screen lock, free and with nothing to type or remember.
 * A new account gets a recovery code (shown once) for a lost phone. Phone number + SMS code appears only when
 * the server has an SMS sender (GET /api/auth/methods), since every SMS costs money. When sign-up is by invite
 * only, a new account needs a code; asking for one emails it to the owner, never to the asker. */
import { useEffect, useState, type FormEvent } from 'react'
import { api, ApiError, Offline } from '../api'
import { createPasskey, passkeyTrouble, passkeysWork, signWithPasskey, type Json } from '../lib/passkey'
import { setLang, signedIn, toast, useApp, useT } from '../store'
import { Copy, FoldMark } from './kit'

export function deviceName(): string {
  const ua = navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Browser'
  const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : ''
  return browser ? `${os} · ${browser}` : os
}

interface Methods { passkey: boolean; phone: boolean; phone_test: boolean; invite?: boolean }
interface Done { user_id: string; device_id: string; new: boolean; recovery_code?: string }
type Step = 'start' | 'new' | 'recover' | 'saved' | 'phone' | 'code'

export function SignIn() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const [methods, setMethods] = useState<Methods>({ passkey: true, phone: false, phone_test: false })
  const [step, setStep] = useState<Step>('start')
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const [asked, setAsked] = useState(false)
  const [recovery, setRecovery] = useState('')
  const [done, setDone] = useState<Done | null>(null)
  const [added, setAdded] = useState(false)
  const [phone, setPhone] = useState('')
  const [shown, setShown] = useState('')
  const [code, setCode] = useState('')
  const [testCode, setTestCode] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const canPasskey = passkeysWork()

  useEffect(() => {
    api.get<Methods>('/api/auth/methods').then(setMethods).catch(() => undefined)
  }, [])

  function go(next: Step) {
    setError('')
    setStep(next)
  }

  /** Runs one sign-in action with the busy flag and turns every failure into one line on screen. */
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      const trouble = passkeyTrouble(e)
      setError(trouble === 'cancelled' ? t('passkeyCancelled') : trouble === 'exists' ? t('passkeyExists')
        : trouble === 'address' ? t('noPasskeys') : e instanceof Offline ? t('offline')
        : e instanceof ApiError ? e.message : t('error'))
    } finally {
      setBusy(false)
    }
  }

  const passkeyIn = () => run(async () => {
    const start = await api.post<{ ticket: string; options: Json }>('/api/auth/passkey/options')
    const credential = await signWithPasskey(start.options)
    const r = await api.post<Done>('/api/auth/passkey', { ticket: start.ticket, credential, device: deviceName() })
    await signedIn(r.user_id, r.device_id)
  })

  const create = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      const start = await api.post<{ ticket: string; options: Json }>('/api/auth/passkey/new-options',
        { name: name.trim(), ...(methods.invite ? { invite } : {}) })
      const credential = await createPasskey(start.options)
      const r = await api.post<Done>('/api/auth/passkey/new', { ticket: start.ticket, credential, device: deviceName() })
      setDone(r)
      setAdded(true) // this phone holds the passkey it just made
      setStep('saved')
    })
  }

  const askInvite = () => run(async () => {
    await api.post('/api/auth/invite')
    setAsked(true)
  })

  const recover = (e: FormEvent) => {
    e.preventDefault()
    void run(async () => {
      const r = await api.post<Done>('/api/auth/recover', { code: recovery, device: deviceName() })
      setDone(r)
      setAdded(false)
      setStep('saved')
    })
  }

  /** After a recovery code: a passkey on this phone, so next time needs no code. The session cookie is already set. */
  const addHere = () => run(async () => {
    const start = await api.post<{ ticket: string; options: Json }>('/api/passkeys/options')
    const credential = await createPasskey(start.options)
    await api.post('/api/passkeys', { ticket: start.ticket, credential, device: deviceName() })
    setAdded(true)
    toast(lang === 'hi' ? 'पासकी जुड़ गई' : 'Passkey added')
  })

  const finish = () => run(async () => {
    if (done) await signedIn(done.user_id, done.device_id)
  })

  async function send(e?: FormEvent) {
    e?.preventDefault()
    await run(async () => {
      const r = await api.post<{ phone: string; test_code?: string }>('/api/auth/code', { phone })
      setShown(r.phone)
      setTestCode(r.test_code ?? null)
      setCode('')
      setStep('code')
    })
  }

  async function verify(value = code, e?: FormEvent) {
    e?.preventDefault()
    if (value.length !== 6) return
    await run(async () => {
      try {
        const r = await api.post<Done>('/api/auth/verify', { phone: shown, code: value, device: deviceName() })
        await signedIn(r.user_id, r.device_id)
      } catch (err) {
        setCode('')
        throw err
      }
    })
  }

  const back = <button type="button" className="link" onClick={() => go('start')}>{t('back')}</button>

  return (
    <main className="signin">
      <div className="signin-brand">
        <span className="logo"><FoldMark size={76} /></span>
        <h1>{t('appName')}</h1>
        <p>{t('tagline')}</p>
      </div>

      {step === 'start' && (
        <div className="signin-form">
          {canPasskey ? (
            <>
              <button className="primary" onClick={passkeyIn} disabled={busy}>{t('passkeyIn')}</button>
              <p className="muted small center">{t('passkeyHint')}</p>
              <button className="secondary" onClick={() => go('new')} disabled={busy}>{t('newAccount')}</button>
            </>
          ) : <p className="notice">{t('noPasskeys')}</p>}
          <div className="signin-links">
            <button className="link" onClick={() => go('recover')}>{t('useRecovery')}</button>
            {methods.phone && <button className="link" onClick={() => go('phone')}>{t('usePhone')}</button>}
          </div>
        </div>
      )}

      {step === 'new' && (
        <form onSubmit={create} className="signin-form">
          <label className="field">
            <span>{t('yourName')}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" autoFocus required maxLength={60} />
          </label>
          {methods.invite && (
            <>
              <label className="field">
                <span>{t('inviteCode')}</span>
                <input className="mono" value={invite} onChange={(e) => setInvite(e.target.value.toUpperCase())} required
                  autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20} placeholder="XXXX-XXXX" />
              </label>
              {asked ? <p className="notice">{t('inviteSent')}</p>
                : <button type="button" className="link" onClick={askInvite} disabled={busy}>{t('askInvite')}</button>}
            </>
          )}
          <p className="muted small">{t('newHint')}</p>
          <button className="primary" disabled={busy || !name.trim() || (!!methods.invite && invite.replace(/[^0-9A-Z]/gi, '').length < 8)}>
            {t('createPasskey')}
          </button>
          {back}
        </form>
      )}

      {step === 'recover' && (
        <form onSubmit={recover} className="signin-form">
          <label className="field">
            <span>{t('recoveryCode')}</span>
            <input className="mono" value={recovery} onChange={(e) => setRecovery(e.target.value.toUpperCase())} autoFocus required
              autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={40} placeholder="XXXX-XXXX-XXXX-XXXX" />
          </label>
          <button className="primary" disabled={busy || recovery.replace(/[^0-9A-Z]/gi, '').length < 16}>{t('verify')}</button>
          {back}
        </form>
      )}

      {step === 'saved' && done?.recovery_code && (
        <div className="signin-form">
          <h2>{t('saveCode')}</h2>
          {!done.new && <p className="muted">{t('newCodeHint')}</p>}
          <Copy text={done.recovery_code} label={t('recoveryCode')} />
          <p className="notice">{t('saveCodeHint')}</p>
          {!added && canPasskey && <button className="secondary" onClick={addHere} disabled={busy}>{t('addPasskeyHere')}</button>}
          <button className="primary" onClick={finish} disabled={busy}>{t('savedIt')}</button>
        </div>
      )}

      {step === 'phone' && (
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
          {back}
        </form>
      )}

      {step === 'code' && (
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
            <button type="button" className="link" onClick={() => go('phone')}>{t('changeNumber')}</button>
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
