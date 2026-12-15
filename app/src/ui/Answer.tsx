/* The answer to a question typed (or said) in the input bar. The C++ core reads the question into a Query
 * (what, which days, which filters); lib/ask.ts computes it from the books on this phone. The card shows
 * the number and also what was understood (the days and filters), so a wrong reading is visible at once:
 * nothing here is generated text, every figure comes from the entries. */
import { Amount } from './num'
import { useCallback, useEffect, useState } from 'react'
import type { ParseContext, Query } from '../core/hisaab'
import type { Card, Entry } from '../data/books'
import { accountName } from '../lib/accounts'
import { run, type Result } from '../lib/ask'
import { categoryIcon, categoryLabel } from '../lib/categories'
import { dayLabel, rangeLabel, shortDate, today } from '../lib/dates'
import { rupees } from '../lib/money'
import { getBooks, useApp, useLive } from '../store'
import { Sheet } from './kit'
import { PersonCard } from './Person'

type Lang = 'en' | 'hi'

const PERIOD: Record<string, [string, string]> = {
  today: ['Today', 'आज'],
  yesterday: ['Yesterday', 'कल'],
  this_week: ['This week', 'इस हफ़्ते'],
  last_week: ['Last week', 'पिछले हफ़्ते'],
  next_week: ['Next week', 'अगले हफ़्ते'],
  this_month: ['This month', 'इस महीने'],
  last_month: ['Last month', 'पिछले महीने'],
  next_month: ['Next month', 'अगले महीने'],
  this_year: ['This year', 'इस साल'],
  last_year: ['Last year', 'पिछले साल'],
  upcoming: ['Next 30 days', 'अगले 30 दिन'],
}

const HEAD: Record<Query['kind'], [string, string]> = {
  spent: ['Spent', 'ख़र्च'],
  list: ['Spent', 'ख़र्च'],
  earned: ['Received', 'आमदनी'],
  average: ['Average a day', 'रोज़ का औसत'],
  top: ['Where it went', 'कहाँ गया'],
  compare: ['Spent', 'ख़र्च'],
  balance: ['Balance', 'बैलेंस'],
  due: ['To pay', 'देना है'],
  owed: ['People', 'लोग'],
  afford: ['Can you afford it?', 'क्या ले सकते हैं?'],
}

/** What was understood, as chips: the days, then each filter. */
function understood(q: Query, cards: Card[], lang: Lang): string[] {
  const out: string[] = []
  if (q.kind !== 'balance' && q.kind !== 'owed' && q.kind !== 'afford') {
    const name = PERIOD[q.period]?.[lang === 'hi' ? 1 : 0]
    const days = rangeLabel(q.from, q.to, lang)
    out.push(name && name !== days ? `${name} · ${days}` : days)
  }
  if (q.category) out.push(`${categoryIcon(q.category)} ${categoryLabel(q.category, lang)}`)
  if (q.person) out.push(q.person)
  if (q.account) {
    const a = q.account
    out.push(a.kind === 'cash' ? accountName('cash', cards, lang)
      : a.kind === 'card' ? (a.card_id ? accountName(`card:${a.card_id}`, cards, lang) : lang === 'hi' ? 'कार्ड' : 'Cards')
      : accountName('bank', cards, lang))
  }
  return out
}

/** The entries behind a "list" question (the same filters as the total). */
async function entriesFor(q: Query): Promise<Entry[]> {
  const rows = await getBooks().entries({ from: q.from, to: q.to, category: q.category ?? undefined, person: q.person ?? undefined, limit: 200 })
  const a = q.account
  return rows.filter((e) => {
    if (!q.person && e.kind !== 'expense') return false
    if (!a) return true
    const from = e.from_account ?? ''
    if (a.kind === 'cash') return from === 'cash'
    if (a.kind === 'card') return a.card_id ? from === `card:${a.card_id}` : from.startsWith('card')
    return from === 'bank' || from.startsWith('bank:')
  })
}

function more(n: number, lang: Lang) {
  return n > 0 ? <li className="muted small">+{n} {lang === 'hi' ? 'और' : 'more'}</li> : null
}

function Split({ rows, total, lang }: { rows: [string, number][]; total: number; lang: Lang }) {
  if (!rows.length) return null
  return (
    <ul className="answer-list">
      {rows.slice(0, 5).map(([id, paise]) => (
        <li key={id}>
          <span>{categoryIcon(id)} {categoryLabel(id, lang)}</span>
          <span className="money">{rupees(paise)}{total > 0 && <span className="muted"> · {Math.round((paise / total) * 100)}%</span>}</span>
        </li>
      ))}
      {more(rows.length - 5, lang)}
    </ul>
  )
}

function Body({ q, r, items, lang, people }: { q: Query; r: Result; items: Entry[]; lang: Lang; people: string[] }) {
  const hi = lang === 'hi'
  const [open, setOpen] = useState<string | null>(null)  // a person tapped in "who owes me"
  const close = useCallback(() => setOpen(null), [])
  const named = (account: string) => people.find((p) => p.toLowerCase() === account.toLowerCase()) ?? account
  switch (r.kind) {
    case 'spent':
    case 'earned':
    case 'list':
      return (
        <>
          <p className="answer-big"><Amount paise={r.paise} dust /></p>
          <p className="muted small">
            {r.count === 0 ? (hi ? 'कोई एंट्री नहीं' : 'No entries') : hi ? `${r.count} एंट्री` : `${r.count} ${r.count === 1 ? 'entry' : 'entries'}`}
          </p>
          {r.kind === 'list' && items.length > 0 ? (
            <ul className="answer-list">
              {items.slice(0, 6).map((e) => (
                <li key={e.id}>
                  <span>{e.note || categoryLabel(e.category, lang)} <span className="muted small">· {shortDate(e.occurred_on, lang)}</span></span>
                  <span className="money">{rupees(e.amount_paise)}</span>
                </li>
              ))}
              {more(items.length - 6, lang)}
            </ul>
          ) : !q.category && <Split rows={r.top} total={r.paise} lang={lang} />}
        </>
      )
    case 'average':
      return (
        <>
          <p className="answer-big"><Amount paise={r.per_day} dust /><span className="answer-unit">/{hi ? 'दिन' : 'day'}</span></p>
          <p className="muted small">{rupees(r.paise)} ÷ {r.days} {hi ? 'दिन' : 'days'}</p>
        </>
      )
    case 'top':
      return (
        <>
          {r.top.length
            ? <p className="answer-big">{categoryIcon(r.top[0][0])} {categoryLabel(r.top[0][0], lang)} <Amount paise={r.top[0][1]} dust /></p>
            : <p className="answer-big"><Amount paise={0} dust /></p>}
          <Split rows={r.top} total={r.paise} lang={lang} />
        </>
      )
    case 'compare': {
      const diff = r.paise - r.previous_paise
      const pct = r.previous_paise > 0 ? Math.round((Math.abs(diff) / r.previous_paise) * 100) : null
      const before = rangeLabel(q.compare_from!, q.compare_to!, lang)
      const change = diff === 0 ? (hi ? 'बराबर' : 'The same as')
        : `${rupees(Math.abs(diff))}${pct !== null ? ` (${pct}%)` : ''} ${diff > 0 ? (hi ? 'ज़्यादा' : 'more than') : (hi ? 'कम' : 'less than')}`
      return (
        <>
          <p className="answer-big"><Amount paise={r.paise} dust /></p>
          <p className={diff > 0 ? 'owe' : diff < 0 ? 'in' : 'muted'}>{hi ? `${before} से ${change}` : `${change} ${before}`}</p>
          <p className="muted small">{before}: {rupees(r.previous_paise)}</p>
        </>
      )
    }
    case 'balance': {
      const all = r.accounts
      const bank = Object.entries(all).filter(([a]) => a.startsWith('asset:bank')).reduce((s, [, p]) => s + p, 0)
      const cash = all['asset:cash'] ?? 0
      const owe = Object.entries(all).filter(([a]) => a.startsWith('liability:card')).reduce((s, [, p]) => s + p, 0)
      return (
        <>
          <p className={`answer-big ${r.paise < 0 ? 'owe' : ''}`}><Amount paise={r.paise} dust /></p>
          {!q.account && (
            <p className="muted small">
              {hi ? 'बैंक' : 'Bank'} {rupees(bank)} · {hi ? 'नकद' : 'Cash'} {rupees(cash)}{owe !== 0 && ` · ${hi ? 'कार्ड' : 'Cards'} ${rupees(owe)}`}
            </p>
          )}
          {q.account?.kind === 'card' && r.paise < 0 && <p className="muted small">{hi ? 'कार्ड पर बकाया' : 'Owed on the card'}</p>}
        </>
      )
    }
    case 'due':
      return (
        <>
          <p className="answer-big"><Amount paise={r.paise} dust /></p>
          {r.items.length === 0 ? <p className="muted small">{hi ? 'कुछ बाक़ी नहीं' : 'Nothing due'}</p> : (
            <ul className="answer-list">
              {r.items.slice(0, 5).map((i) => (
                <li key={i.key} className={i.overdue ? 'owe' : ''}>
                  <span>{i.title} <span className="muted small">· {dayLabel(i.due_on, lang)}</span></span>
                  <span className="money">{i.amount_paise ? rupees(i.amount_paise) : '—'}</span>
                </li>
              ))}
              {more(r.items.length - 5, lang)}
            </ul>
          )}
        </>
      )
    case 'owed': {
      if (q.person && r.paise !== undefined) return <PersonCard person={named(q.person)} />
      return (
        <>
          <div className="answer-pair">
            <div><span className="muted small">{hi ? 'लेने हैं' : 'To get'}</span><span className={`money ${r.to_get ? 'in' : ''}`}>{rupees(r.to_get)}</span></div>
            <div><span className="muted small">{hi ? 'देने हैं' : 'To give'}</span><span className={`money ${r.to_give ? 'owe' : ''}`}>{rupees(r.to_give)}</span></div>
          </div>
          {r.people.length > 0 && (
            <ul className="answer-list">
              {r.people.slice(0, 6).map(([name, p]) => (
                <li key={name + p}>
                  <button className="row-btn" onClick={() => setOpen(named(name))}>
                    <span>{named(name)} ›</span>
                    <span className={`money ${p > 0 ? 'in' : 'owe'}`}>{p > 0 ? (hi ? 'लेने ' : 'owes you ') : (hi ? 'देने ' : 'you owe ')}{rupees(Math.abs(p))}</span>
                  </button>
                </li>
              ))}
              {more(r.people.length - 6, lang)}
            </ul>
          )}
          <Sheet open={!!open} onClose={close} title={open ?? ''}>{open && <PersonCard person={open} />}</Sheet>
        </>
      )
    }
    case 'afford':
      return (
        <>
          <p className={`answer-big ${r.ok ? 'in' : 'owe'}`}>{r.ok ? (hi ? 'हाँ' : 'Yes') : (hi ? 'अभी नहीं' : 'Not safely')}</p>
          <p className="muted">
            {hi ? `${rupees(r.amount)} · ख़र्च कर सकते हैं ${rupees(r.safe_paise)} (आने वाले बिलों के बाद)`
              : `${rupees(r.amount)} against ${rupees(r.safe_paise)} safe to spend (after the bills coming up)`}
          </p>
        </>
      )
  }
}

export function Answer({ text, ctx }: { text: string; ctx: ParseContext }) {
  const lang = useApp((s) => s.lang)
  const cards = useLive((b) => b.cards()) ?? []
  const [shown, setShown] = useState<{ q: Query; r: Result; items: Entry[] } | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let stale = false
    const now = today()
    const books = getBooks()
    void (async () => {
      try {
        const q = books.core.ask(text, { ...ctx, today: now })
        const [r, items] = await Promise.all([run(books, q, now), q.kind === 'list' ? entriesFor(q) : Promise.resolve([])])
        if (!stale) {
          setShown({ q, r, items })
          setFailed(false)
        }
      } catch {
        if (!stale) setFailed(true)
      }
    })()
    return () => { stale = true }
  }, [text, ctx])

  if (failed) return <p className="hint">{lang === 'hi' ? 'यह सवाल समझ नहीं आया' : 'Couldn’t read that question'}</p>
  if (!shown) return null
  const { q, r, items } = shown
  const head = HEAD[q.kind][lang === 'hi' ? 1 : 0]
  return (
    <section className="answer" aria-label={head}>
      <div className="answer-head">
        <span className="kind-badge">{head}</span>
        {understood(q, cards, lang).map((c) => <span key={c} className="answer-chip">{c}</span>)}
      </div>
      <Body q={q} r={r} items={items} lang={lang} people={ctx.people ?? []} />
    </section>
  )
}
