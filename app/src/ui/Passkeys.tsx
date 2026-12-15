/* Me → Sign-in: the account's passkeys (add one on this phone, remove one) and the recovery code. */
import { useEffect, useState } from 'react'
import { api, ApiError, Offline } from '../api'
import { createPasskey, passkeyTrouble, passkeysWork, type Json } from '../lib/passkey'
import { refreshMe, toast, useApp, useT } from '../store'
import { Copy, Sheet } from './kit'
import { deviceName } from './SignIn'

interface Passkey { id: string; name: string; synced: boolean; created_at: string; last_used: string | null }

export function Passkeys() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const me = useApp((s) => s.me)
  const hi = lang === 'hi'
  const [keys, setKeys] = useState<Passkey[] | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const day = (iso: string) => new Date(iso).toLocaleDateString(hi ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short' })

  useEffect(() => {
    api.get<Passkey[]>('/api/passkeys').then(setKeys).catch(() => setKeys(null))
  }, [])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (e) {
      const trouble = passkeyTrouble(e)
      toast(trouble === 'cancelled' ? t('passkeyCancelled') : trouble === 'exists' ? t('passkeyExists')
        : trouble === 'address' ? t('noPasskeys') : e instanceof Offline ? t('offline')
        : e instanceof ApiError ? e.message : t('error'))
    } finally {
      setBusy(false)
    }
  }

  const add = () => run(async () => {
    const start = await api.post<{ ticket: string; options: Json }>('/api/passkeys/options')
    const credential = await createPasskey(start.options)
    setKeys(await api.post<Passkey[]>('/api/passkeys', { ticket: start.ticket, credential, device: deviceName() }))
    toast(hi ? 'पासकी जुड़ गई' : 'Passkey added')
    await refreshMe()
  })

  const remove = (k: Passkey) => run(async () => {
    if (!confirm(hi ? `“${k.name}” की पासकी हटाएँ? उससे फिर साइन इन नहीं होगा।` : `Remove the passkey “${k.name}”? It won’t sign in any more.`)) return
    await api.del(`/api/passkeys/${encodeURIComponent(k.id)}`)
    setKeys((ks) => (ks ?? []).filter((x) => x.id !== k.id))
    await refreshMe()
  })

  const newCode = () => run(async () => {
    if (me?.has_recovery_code && !confirm(hi ? 'नया रिकवरी कोड बनाएँ? पुराना कोड बंद हो जाएगा।' : 'Make a new recovery code? The old one will stop working.')) return
    setCode((await api.post<{ recovery_code: string }>('/api/recovery-code')).recovery_code)
    await refreshMe()
  })

  return (
    <section>
      <h2 className="section-head"><span>{hi ? 'साइन इन' : 'Sign-in'}</span>
        {passkeysWork() && <button className="link small" onClick={add} disabled={busy}>{hi ? '+ इस फ़ोन पर पासकी' : '+ Passkey on this phone'}</button>}
      </h2>
      <div className="card-list">
        {(keys ?? []).map((k) => (
          <div key={k.id} className="entry static">
            <span className="entry-icon" aria-hidden="true">🔑</span>
            <span className="entry-text"><span className="entry-title">{k.name || (hi ? 'पासकी' : 'Passkey')}</span>
              <span className="entry-sub">{[
                k.synced ? (hi ? 'सभी डिवाइस पर (iCloud/Google)' : 'Synced (iCloud/Google)') : (hi ? 'एक ही डिवाइस पर' : 'One device only'),
                k.last_used ? `${hi ? 'इस्तेमाल' : 'used'} ${day(k.last_used)}` : `${hi ? 'बनी' : 'added'} ${day(k.created_at)}`,
              ].join(' · ')}</span></span>
            <button className="link small" onClick={() => remove(k)} disabled={busy}>{t('remove')}</button>
          </div>
        ))}
        {me?.phone && (
          <div className="entry static">
            <span className="entry-icon" aria-hidden="true">📞</span>
            <span className="entry-text"><span className="entry-title">{me.phone}</span>
              <span className="entry-sub">{hi ? 'फ़ोन नंबर + SMS कोड' : 'Phone number + SMS code'}</span></span>
          </div>
        )}
        <div className="entry static">
          <span className="entry-icon" aria-hidden="true">🛟</span>
          <span className="entry-text"><span className="entry-title">{t('recoveryCode')}</span>
            <span className="entry-sub">{me?.has_recovery_code ? (hi ? 'बना हुआ है, एक बार चलता है' : 'Made, works once') : (hi ? 'अभी नहीं बना' : 'Not made yet')}</span></span>
          <button className="link small" onClick={newCode} disabled={busy}>{me?.has_recovery_code ? (hi ? 'नया बनाएँ' : 'New code') : (hi ? 'बनाएँ' : 'Make one')}</button>
        </div>
      </div>
      {code && (
        <Sheet open onClose={() => setCode(null)} title={t('saveCode')}>
          <div className="form">
            <Copy text={code} label={t('recoveryCode')} />
            <p className="notice">{t('saveCodeHint')}</p>
            <button className="primary wide" onClick={() => setCode(null)}>{t('savedIt')}</button>
          </div>
        </Sheet>
      )}
    </section>
  )
}
