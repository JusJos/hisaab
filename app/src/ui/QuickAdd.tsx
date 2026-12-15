/* Siri: an iPhone Shortcut that sends what you say to /api/quick with a key that can only add entries and ask
 * questions. The key is made here, shown once (only its hash is kept on the server) and can be removed any time.
 * Siri can't show the preview, so the server saves only complete sentences and says back what it did. */
import { useEffect, useState } from 'react'
import { api, ApiError, Offline } from '../api'
import { toast, useApp, useT } from '../store'
import { Sheet } from './kit'

interface Key { id: string; name: string; created_at: string; last_used: string | null; expires_at: string }
interface NewKey extends Key { key: string }

function Copy({ text, label }: { text: string; label: string }) {
  const lang = useApp((s) => s.lang)
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      toast(lang === 'hi' ? 'कॉपी हो गया' : 'Copied')
    } catch {
      toast(lang === 'hi' ? 'कॉपी नहीं हुआ: दबाकर रखें और कॉपी करें' : 'Couldn’t copy: press and hold to copy')
    }
  }
  return (
    <div className="copy-row">
      <code className="keybox" aria-label={label}>{text}</code>
      <button className="link small" onClick={copy}>{lang === 'hi' ? 'कॉपी' : 'Copy'}</button>
    </div>
  )
}

function Steps({ made, onClose }: { made: NewKey; onClose: () => void }) {
  const lang = useApp((s) => s.lang)
  const hi = lang === 'hi'
  const url = `${location.origin}/api/quick`
  return (
    <Sheet open onClose={onClose} title={hi ? 'Siri से जोड़ें' : 'Add with Siri'}>
      <div className="form steps">
        <p className="notice">{hi
          ? 'यह चाबी सिर्फ़ एक बार दिखेगी। यह केवल एंट्री जोड़ और सवाल पूछ सकती है; इसे कभी भी हटा सकते हैं।'
          : 'This key is shown only once. It can only add entries and ask questions, and you can remove it any time.'}</p>
        <ol>
          <li>{hi ? 'Shortcuts ऐप खोलें → + → नाम रखें “Hisaab”।' : 'Open the Shortcuts app → + → name it “Hisaab”.'}</li>
          <li>{hi ? '“Dictate Text” जोड़ें (भाषा: English (India) या हिंदी)।' : 'Add “Dictate Text” (language: English (India) or Hindi).'}</li>
          <li>
            {hi ? '“Get Contents of URL” जोड़ें। URL:' : 'Add “Get Contents of URL”. URL:'}
            <Copy text={url} label="URL" />
            {hi ? 'Method: POST। Headers में Authorization:' : 'Method: POST. Under Headers, Authorization:'}
            <Copy text={`Bearer ${made.key}`} label="Authorization" />
            {hi ? 'Request Body: JSON, फ़ील्ड text = Dictated Text।' : 'Request Body: JSON, with a field text = Dictated Text.'}
            <span className="muted small"> {hi
              ? '(चाहें तो header Idempotency-Key = Current Date: दोबारा भेजने पर दो बार नहीं जुड़ेगा।)'
              : '(Optional: header Idempotency-Key = Current Date, so a retry is never added twice.)'}</span>
          </li>
          <li>{hi ? '“Get Dictionary Value” जोड़ें, Key: say। फिर “Speak Text”।' : 'Add “Get Dictionary Value” with Key: say, then “Speak Text”.'}</li>
          <li>{hi ? 'बोलें: “Hey Siri, Hisaab” → “chai 20” या “bank me kitna hai”।' : 'Say “Hey Siri, Hisaab” → “chai 20” or “bank me kitna hai”.'}</li>
        </ol>
        <p className="muted small">{hi
          ? 'Siri पूरी बात होने पर ही जोड़ता है; रक़म, नाम या तारीख़ छूटे तो पूछता है। इसके लिए इंटरनेट चाहिए।'
          : 'Siri adds only what is complete; if the amount, name or date is missing it asks instead. Needs internet.'}</p>
        <button className="primary wide" onClick={onClose}>{hi ? 'हो गया' : 'Done'}</button>
      </div>
    </Sheet>
  )
}

export function QuickAdd() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const hi = lang === 'hi'
  const [keys, setKeys] = useState<Key[] | null>(null)
  const [offline, setOffline] = useState(false)
  const [made, setMade] = useState<NewKey | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      setKeys((await api.get<{ keys: Key[] }>('/api/keys')).keys)
      setOffline(false)
    } catch (e) {
      if (e instanceof Offline) setOffline(true)
    }
  }
  useEffect(() => void load(), [])

  async function create() {
    setBusy(true)
    try {
      setMade(await api.post<NewKey>('/api/keys', { name: 'Siri shortcut' }))
      await load()
    } catch (e) {
      toast(e instanceof Offline ? (hi ? 'इंटरनेट नहीं है' : 'You’re offline') : e instanceof ApiError ? e.message : t('error'))
    } finally {
      setBusy(false)
    }
  }

  async function remove(k: Key) {
    if (!confirm(hi ? 'यह Siri चाबी हटाएँ? वह शॉर्टकट काम करना बंद कर देगा।' : 'Remove this Siri key? That shortcut stops working.')) return
    try {
      await api.del(`/api/keys/${k.id}`)
      await load()
    } catch {
      toast(t('error'))
    }
  }

  const when = (iso: string) => new Date(iso).toLocaleDateString(hi ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short' })
  return (
    <section>
      <h2 className="section-head"><span>{t('quickAdd')}</span></h2>
      <div className="panel">
        <p className="muted small">{hi
          ? '“Hey Siri, Hisaab” बोलें, फिर “chai 20” या “is mahine kitna kharcha hua”। Siri जोड़ देगा या जवाब देगा, और बताएगा क्या किया।'
          : 'Say “Hey Siri, Hisaab”, then “chai 20” or “how much did I spend this month”. Siri adds it or answers, and says what it did.'}</p>
        {offline && <p className="muted small">{hi ? 'सेट करने के लिए इंटरनेट चाहिए।' : 'Setting this up needs internet.'}</p>}
        {keys && keys.length > 0 && (
          <div className="list">
            {keys.map((k) => (
              <div key={k.id} className="list-row">
                <span className="grow">🎙️ {k.name}
                  <span className="muted small"> · {k.last_used ? `${hi ? 'आख़िरी बार' : 'used'} ${when(k.last_used)}` : (hi ? 'अभी इस्तेमाल नहीं' : 'not used yet')}</span></span>
                <button className="link small" onClick={() => remove(k)}>{t('remove')}</button>
              </div>
            ))}
          </div>
        )}
        {keys && <button className="secondary wide" disabled={busy} onClick={create}>{keys.length ? (hi ? 'नई चाबी बनाएँ' : 'Make another key') : (hi ? 'Siri सेट करें' : 'Set up Siri')}</button>}
      </div>
      {made && <Steps made={made} onClose={() => setMade(null)} />}
    </section>
  )
}
