import { useEffect, useState } from 'react'
import { api, type Me as MeData } from '../api'
import type { Card } from '../data/books'
import { DEMO } from '../demo'
import { categoryIcon, categoryLabel } from '../lib/categories'
import { parseRupees, rupeesInput } from '../lib/money'
import { getBooks, refreshMe, setLang, signOut, store, toast, useApp, useLive, useT } from '../store'
import { Empty, Icon, Sheet } from './kit'
import { Categories } from './Categories'
import { DemoCta } from './DemoCta'
import { Passkeys } from './Passkeys'
import { QuickAdd } from './QuickAdd'
import { Reminders } from './Reminders'

function CardSheet({ card, onClose }: { card: Card | null; onClose: () => void }) {
  const t = useT()
  const [name, setName] = useState(card?.name ?? '')
  const [aliases, setAliases] = useState((card?.aliases ?? []).join(', '))
  const [billDay, setBillDay] = useState(card?.bill_day ? String(card.bill_day) : '')
  const [dueDay, setDueDay] = useState(card?.due_day ? String(card.due_day) : '')
  const [limit, setLimit] = useState(rupeesInput(card?.limit_paise))
  const day = (s: string) => {
    const n = Number(s)
    return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null
  }

  async function save() {
    if (!name.trim()) return
    const values = {
      name: name.trim().slice(0, 60),
      aliases: aliases.split(',').map((a) => a.trim().toLowerCase()).filter(Boolean).slice(0, 10).map((a) => a.slice(0, 40)),
      bill_day: day(billDay), due_day: day(dueDay), limit_paise: parseRupees(limit),
    }
    const books = getBooks()
    if (card) await books.write('cards', card.id, values)
    else await books.create('cards', values)
    onClose()
  }

  async function remove() {
    if (!card) return
    await getBooks().remove('cards', card.id)
    onClose()
  }

  return (
    <Sheet open onClose={onClose} title={card ? card.name : t('addCard')}>
      <div className="form">
        <label className="field"><span>{t('cardName')}</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Nimbus Card" /></label>
        <label className="field"><span>{t('nicknames')}</span><input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="nimbus, blue card" /></label>
        <div className="two-col">
          <label className="field"><span>{t('billDay')}</span><input value={billDay} onChange={(e) => setBillDay(e.target.value)} inputMode="numeric" placeholder="20" /></label>
          <label className="field"><span>{t('dueDay')}</span><input value={dueDay} onChange={(e) => setDueDay(e.target.value)} inputMode="numeric" placeholder="5" /></label>
        </div>
        <label className="field"><span>{t('limit')}</span><div className="amount-input"><span>₹</span><input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" /></div></label>
        <div className="row-between">
          {card ? <button className="danger-link" onClick={remove}>{t('delete')}</button> : <span />}
          <button className="primary" onClick={save} disabled={!name.trim()}>{t('save')}</button>
        </div>
      </div>
    </Sheet>
  )
}

export function Me() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const me = useApp((s) => s.me)
  const pending = useApp((s) => s.sync.pending)
  const cards = useLive((b) => b.cards()) ?? []
  const words = useLive((b) => b.words()) ?? []
  const [editing, setEditing] = useState<Card | null | 'new'>(null)
  const [name, setName] = useState(me?.name ?? '')
  useEffect(() => setName(me?.name ?? ''), [me?.name])

  async function saveName() {
    if (name === me?.name) return
    if (DEMO) return store.set({ me: me && { ...me, name } })
    try {
      await api.patch('/api/me', { name })
      await refreshMe()
    } catch {
      toast(t('offline'))
    }
  }

  async function changeLang(l: 'en' | 'hi') {
    setLang(l)
    if (!DEMO) api.patch('/api/me', { lang: l }).catch(() => undefined)
  }

  async function removeDevice(d: MeData['devices'][number]) {
    try {
      await api.del(`/api/devices/${d.id}`)
      await refreshMe()
    } catch {
      toast(t('offline'))
    }
  }

  async function out() {
    if (pending > 0 && !confirm(t('signOutPending', { n: pending }))) return
    await signOut()
  }

  return (
    <div className="page">
      <header className="top"><h1>{t('me')}</h1></header>
      <section className="panel">
        <label className="field"><span>{t('name')}</span><input value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} maxLength={60} /></label>
        <div className="field"><span>{t('language')}</span>
          <div className="seg">
            <button className={lang === 'en' ? 'on' : ''} onClick={() => changeLang('en')}>English</button>
            <button className={lang === 'hi' ? 'on' : ''} onClick={() => changeLang('hi')}>हिंदी</button>
          </div>
        </div>
      </section>

      <section>
        <h2 className="section-head"><span>{t('cards')}</span><button className="link small" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> {t('addCard')}</button></h2>
        {cards.length === 0 ? <Empty>{lang === 'hi' ? 'कार्ड जोड़ें ताकि “nimbus card se 500” पहचाना जाए और बिल याद रहें।' : 'Add your cards so “500 on nimbus card” is recognised and bills show on the timeline.'}</Empty> : (
          <div className="card-list">
            {cards.map((c) => (
              <button key={c.id} className="entry" onClick={() => setEditing(c)}>
                <span className="entry-icon" aria-hidden="true">💳</span>
                <span className="entry-text"><span className="entry-title">{c.name}</span>
                  <span className="entry-sub">{[c.aliases.join(', '), c.due_day ? `${t('dueDay')}: ${c.due_day}` : ''].filter(Boolean).join(' · ')}</span></span>
                <Icon name="chevron" size={18} />
              </button>
            ))}
          </div>
        )}
      </section>

      {!DEMO && <Reminders />}
      {!DEMO && <QuickAdd />}

      <Categories />

      <section>
        <h2 className="section-head"><span>{t('words')}</span></h2>
        {words.length === 0 ? <Empty>{t('noWords')}</Empty> : (
          <div className="card-list">
            {words.map((w) => (
              <div key={w.id} className="entry static">
                <span className="entry-icon" aria-hidden="true">{categoryIcon(w.category)}</span>
                <span className="entry-text"><span className="entry-title">{w.word}</span><span className="entry-sub">{categoryLabel(w.category, lang)}</span></span>
                <button className="icon-btn" aria-label={t('remove')} onClick={() => void getBooks().remove('words', w.id)}><Icon name="x" size={18} /></button>
              </div>
            ))}
          </div>
        )}
      </section>

      {!DEMO && <Passkeys />}

      {me && !DEMO && (
        <section>
          <h2 className="section-head"><span>{t('devices')}</span></h2>
          <div className="card-list">
            {me.devices.map((d) => (
              <div key={d.id} className="entry static">
                <span className="entry-icon" aria-hidden="true">📱</span>
                <span className="entry-text"><span className="entry-title">{d.name || '—'}</span>
                  <span className="entry-sub">{d.this ? t('thisDevice') : new Date(d.last_seen).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN')}</span></span>
                {!d.this && <button className="link small" onClick={() => removeDevice(d)}>{t('remove')}</button>}
              </div>
            ))}
          </div>
        </section>
      )}

      {DEMO ? <><DemoCta /><p className="muted small center">{t('demoNote')}</p></> : <button className="secondary wide signout" onClick={out}>{t('signOut')}</button>}
      <p className="muted small center">{store.state.persistent ? '' : t('notPersistent')}</p>
      {editing && <CardSheet card={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  )
}
