import { useState } from 'react'
import type { Card, Entry } from '../data/books'
import { InvalidEntry } from '../data/books'
import { accountName } from '../lib/accounts'
import { categoryIcon, categoryLabel } from '../lib/categories'
import { addedTime, clock, dayLabel, iso, shortDate } from '../lib/dates'
import type { EntryKind } from '../lib/drafts'
import type { Key } from '../lib/i18n'
import { parseRupees, rupees, rupeesInput } from '../lib/money'
import { getBooks, toast, useApp, useLive, useT } from '../store'
import { Icon, Sheet } from './kit'
import { AccountPicker, CategoryPicker } from './Pickers'

const KIND_ICON: Record<string, string> = { transfer: '🔁', lend: '🤝', borrow: '🤝', repay: '↗️', collect: '↙️' }

export function entryTitle(e: Entry, lang: 'en' | 'hi', t: (k: Key) => string): string {
  if (e.note) return e.note
  if (e.person) return e.person
  if (e.kind === 'expense' || e.kind === 'income') return categoryLabel(e.category, lang)
  return t(e.kind as Key)
}

export function EntryRow({ e, cards, onOpen }: { e: Entry; cards: Card[]; onOpen: (e: Entry) => void }) {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const icon = e.kind === 'expense' || e.kind === 'income' ? categoryIcon(e.category) : KIND_ICON[e.kind]
  const parts: string[] = []
  if (e.kind === 'expense' || e.kind === 'income') {
    const label = categoryLabel(e.category, lang)
    if ((e.note || e.person) && label.toLowerCase() !== e.note.toLowerCase()) parts.push(label)
  } else {
    parts.push(t(e.kind as Key))
  }
  if (e.person && (e.note || e.kind === 'expense' || e.kind === 'income')) parts.push(e.person)
  const where = e.kind === 'transfer' ? `${accountName(e.from_account, cards, lang)} → ${accountName(e.to_account, cards, lang)}`
    : accountName(e.from_account ?? e.to_account, cards, lang)
  if (where) parts.push(where)
  const incoming = e.kind === 'income' || e.kind === 'borrow' || e.kind === 'collect'
  const time = addedTime(e.created_at, e.occurred_on)
  return (
    <button className="entry" onClick={() => onOpen(e)}>
      <span className="entry-icon" aria-hidden="true">{icon}</span>
      <span className="entry-text">
        <span className="entry-title">{entryTitle(e, lang, t)}</span>
        <span className="entry-sub">{parts.join(' · ')}</span>
      </span>
      <span className="entry-end">
        <span className={`entry-amount ${incoming ? 'in' : e.kind === 'transfer' ? 'moved' : ''}`}>
          {incoming ? '+' : ''}{rupees(e.amount_paise)}
        </span>
        {time && <time className="entry-time" dateTime={e.created_at}>{time}</time>}
      </span>
    </button>
  )
}

export function EntryList({ entries, cards }: { entries: Entry[]; cards: Card[] }) {
  const lang = useApp((s) => s.lang)
  const [open, setOpen] = useState<Entry | null>(null)
  const days: [string, Entry[]][] = []
  for (const e of entries) {
    const last = days[days.length - 1]
    if (last && last[0] === e.occurred_on) last[1].push(e)
    else days.push([e.occurred_on, [e]])
  }
  return (
    <>
      {days.map(([day, list]) => {
        const spent = list.filter((e) => e.kind === 'expense').reduce((s, e) => s + e.amount_paise, 0)
        return (
          <section key={day} className="day">
            <h3 className="day-head"><span>{dayLabel(day, lang)}</span>{spent > 0 && <span className="muted">{rupees(spent)}</span>}</h3>
            <div className="card-list">
              {list.map((e) => <EntryRow key={e.id} e={e} cards={cards} onOpen={setOpen} />)}
            </div>
          </section>
        )
      })}
      {open && <EntrySheet entry={open} cards={cards} onClose={() => setOpen(null)} />}
    </>
  )
}

const KINDS: EntryKind[] = ['expense', 'income', 'transfer', 'lend', 'borrow', 'repay', 'collect']

export function EntrySheet({ entry, cards, onClose }: { entry: Entry; cards: Card[]; onClose: () => void }) {
  const t = useT()
  const [e, setE] = useState<Entry>(entry)
  const [amount, setAmount] = useState(rupeesInput(entry.amount_paise))
  const [pick, setPick] = useState<'category' | 'from' | 'to' | null>(null)
  const [error, setError] = useState('')
  const live = useLive((b) => b.entry(entry.id), [entry.id])
  const lang = useApp((s) => s.lang)
  const outgoing = e.kind === 'expense' || e.kind === 'lend' || e.kind === 'repay' || e.kind === 'transfer'
  const incoming = e.kind === 'income' || e.kind === 'borrow' || e.kind === 'collect' || e.kind === 'transfer'
  const person = ['lend', 'borrow', 'repay', 'collect'].includes(e.kind)

  function setKind(kind: EntryKind) {
    const money = (outgoing ? e.from_account : e.to_account) ?? 'bank'
    setE({
      ...e, kind,
      category: kind === 'expense' ? (e.kind === 'expense' ? e.category : 'other') : kind === 'income' ? (e.kind === 'income' ? e.category : 'income_other') : null,
      from_account: kind === 'transfer' ? 'bank' : ['expense', 'lend', 'repay'].includes(kind) ? money : null,
      to_account: kind === 'transfer' ? 'cash' : ['income', 'borrow', 'collect'].includes(kind) ? (money.startsWith('card') ? 'bank' : money) : null,
    })
  }

  async function save() {
    const paise = parseRupees(amount)
    if (!paise) return setError(t('needsAmount'))
    const changes: Record<string, unknown> = {}
    const next = { ...e, amount_paise: paise }
    for (const k of ['kind', 'amount_paise', 'occurred_on', 'category', 'note', 'person', 'from_account', 'to_account'] as const) {
      if (next[k] !== entry[k]) changes[k] = next[k] === '' && k === 'person' ? null : next[k]
    }
    try {
      if (Object.keys(changes).length) await getBooks().write('entries', entry.id, changes)
      onClose()
    } catch (err) {
      setError(err instanceof InvalidEntry ? t('error') + ': ' + err.message : t('error'))
    }
  }

  async function remove() {
    const books = getBooks()
    await books.remove('entries', entry.id)
    onClose()
    toast(t('deleted'), { label: t('undo'), run: () => void books.restore('entries', entry.id) })
  }

  if (live === null) return null // deleted elsewhere meanwhile
  return (
    <Sheet open onClose={onClose} title={t('editEntry')}>
      <div className="form">
        <div className="seg" role="radiogroup">
          {KINDS.map((k) => (
            <button key={k} role="radio" aria-checked={e.kind === k} className={e.kind === k ? 'on' : ''} onClick={() => setKind(k)}>{t(k as Key)}</button>
          ))}
        </div>
        <label className="field">
          <span>{t('amount')}</span>
          <div className="amount-input"><span>₹</span><input value={amount} onChange={(x) => setAmount(x.target.value)} inputMode="decimal" /></div>
        </label>
        {(e.kind === 'expense' || e.kind === 'income') && (
          <button className="field-btn" onClick={() => setPick('category')}>
            <span className="muted">{t('category')}</span>
            <span>{categoryIcon(e.category)} {categoryLabel(e.category, lang)}</span>
          </button>
        )}
        {outgoing && (
          <button className="field-btn" onClick={() => setPick('from')}>
            <span className="muted">{t('account')}</span><span>{accountName(e.from_account, cards, lang)}</span>
          </button>
        )}
        {incoming && (
          <button className="field-btn" onClick={() => setPick('to')}>
            <span className="muted">{t('receivedIn')}</span><span>{accountName(e.to_account, cards, lang)}</span>
          </button>
        )}
        <label className="field">
          <span>{t('date')}</span>
          <input type="date" value={e.occurred_on} onChange={(x) => x.target.value && setE({ ...e, occurred_on: x.target.value })} />
        </label>
        {(person || e.person) && (
          <label className="field">
            <span>{t('person')}</span>
            <input value={e.person ?? ''} maxLength={60} onChange={(x) => setE({ ...e, person: x.target.value })} />
          </label>
        )}
        <label className="field">
          <span>{t('note')}</span>
          <input value={e.note} maxLength={200} onChange={(x) => setE({ ...e, note: x.target.value })} />
        </label>
        {entry.said && <p className="muted small">{t('youSaid')}: “{entry.said}”</p>}
        {entry.created_at && clock(entry.created_at) && (
          <p className="muted small">{t('addedOn')}: {shortDate(iso(new Date(entry.created_at)), lang)}, {clock(entry.created_at)}</p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row-between">
          <button className="danger-link" onClick={remove}><Icon name="x" size={18} /> {t('delete')}</button>
          <button className="primary" onClick={save}>{t('save')}</button>
        </div>
      </div>
      <CategoryPicker open={pick === 'category'} income={e.kind === 'income'} value={e.category}
        onPick={(c) => setE({ ...e, category: c })} onClose={() => setPick(null)} />
      <AccountPicker open={pick === 'from' || pick === 'to'} cards={cards} title={pick === 'to' ? t('receivedIn') : t('account')}
        allowCards={pick === 'from' || e.kind === 'transfer'} value={pick === 'to' ? e.to_account : e.from_account}
        onPick={(a) => setE(pick === 'to' ? { ...e, to_account: a } : { ...e, from_account: a })} onClose={() => setPick(null)} />
    </Sheet>
  )
}
