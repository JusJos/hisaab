import { useState } from 'react'
import { addDays, dayLabel, daysBetween, today } from '../lib/dates'
import { parseRupees, rupees, rupeesInput } from '../lib/money'
import { settle, upcoming, type Upcoming } from '../lib/plans'
import { getBooks, toast, useApp, useLive, useT } from '../store'
import { Empty, Sheet } from './kit'

function dueText(item: Upcoming, lang: 'en' | 'hi'): string {
  const n = daysBetween(today(), item.due_on)
  if (n < 0) return lang === 'hi' ? `${-n} दिन से बाक़ी` : `${-n} day${n === -1 ? '' : 's'} late`
  if (n <= 1) return dayLabel(item.due_on, lang)
  if (n <= 7) return lang === 'hi' ? `${n} दिन में` : `in ${n} days`
  return dayLabel(item.due_on, lang)
}

export function UpcomingRow({ item }: { item: Upcoming }) {
  const lang = useApp((s) => s.lang)
  const [open, setOpen] = useState(false)
  const icon = item.card ? '💳' : item.person ? '🤝' : item.kind === 'receive' ? '📥' : '🧾'
  const who = item.person && item.title !== item.person ? ` · ${item.person}` : ''
  return (
    <>
      <button className={`entry ${item.overdue ? 'late' : ''}`} onClick={() => setOpen(true)}>
        <span className="entry-icon" aria-hidden="true">{icon}</span>
        <span className="entry-text">
          <span className="entry-title">{item.title || item.person}{who}</span>
          <span className="entry-sub">
            {item.kind === 'pay' ? (lang === 'hi' ? 'देना है' : 'To pay') : (lang === 'hi' ? 'लेना है' : 'To receive')} · {dueText(item, lang)}
            {item.plan?.repeat === 'monthly' ? (lang === 'hi' ? ' · हर महीने' : ' · monthly') : ''}
          </span>
        </span>
        <span className={`entry-amount ${item.kind === 'receive' ? 'in' : ''}`}>{item.amount_paise ? rupees(item.amount_paise) : '—'}</span>
      </button>
      {open && <SettleSheet item={item} onClose={() => setOpen(false)} />}
    </>
  )
}

function SettleSheet({ item, onClose }: { item: Upcoming; onClose: () => void }) {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const [amount, setAmount] = useState(rupeesInput(item.amount_paise))
  const [due, setDue] = useState(item.due_on)
  const paise = parseRupees(amount)
  const books = getBooks()

  async function done() {
    if (!paise) return
    const undo = await settle(books, item, paise, today())
    onClose()
    toast(item.kind === 'pay' ? (lang === 'hi' ? 'चुका दिया' : 'Marked paid') : (lang === 'hi' ? 'मिल गया' : 'Marked received'), { label: t('undo'), run: () => void undo() })
  }

  async function save() {
    if (!item.plan) return onClose()
    const changes: Record<string, unknown> = {}
    if (due !== item.plan.due_on) Object.assign(changes, { due_on: due, repeat: item.plan.repeat })
    if (paise !== item.plan.amount_paise) changes.amount_paise = paise
    if (Object.keys(changes).length) await books.write('plans', item.plan.id, changes)
    onClose()
  }

  async function remove() {
    if (!item.plan) return
    await books.remove('plans', item.plan.id)
    onClose()
    toast(t('deleted'), { label: t('undo'), run: () => void books.restore('plans', item.plan!.id) })
  }

  return (
    <Sheet open onClose={onClose} title={item.title || item.person || ''}>
      <div className="form">
        <label className="field">
          <span>{t('amount')}</span>
          <div className="amount-input"><span>₹</span><input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" /></div>
        </label>
        {item.plan && (
          <label className="field">
            <span>{t('date')}</span>
            <input type="date" value={due} onChange={(e) => e.target.value && setDue(e.target.value)} />
          </label>
        )}
        {item.card && !item.plan && <p className="muted small">{lang === 'hi' ? 'कार्ड पर बकाया, आपकी एंट्री से' : 'What this card owes, from your entries'}</p>}
        <button className="primary wide" disabled={!paise} onClick={done}>
          {item.kind === 'pay' ? (lang === 'hi' ? 'चुका दिया' : 'Mark paid') : (lang === 'hi' ? 'मिल गया' : 'Mark received')} {paise ? rupees(paise) : ''}
        </button>
        {item.plan && (
          <div className="row-between">
            <button className="danger-link" onClick={remove}>{t('delete')}</button>
            <button className="secondary" onClick={save}>{t('save')}</button>
          </div>
        )}
      </div>
    </Sheet>
  )
}

export function Timeline() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const now = today()
  const data = useLive(async (b) => {
    const [plans, cards, balances] = await Promise.all([b.plans({ open: true }), b.cards(), b.balances()])
    return upcoming(plans, cards, balances, now, 400)
  }, [now])
  if (!data) return <div className="page" />
  const groups: [string, Upcoming[]][] = [
    [lang === 'hi' ? 'बाक़ी' : 'Overdue', data.filter((i) => i.overdue)],
    [lang === 'hi' ? 'इस हफ़्ते' : 'This week', data.filter((i) => !i.overdue && i.due_on <= addDays(now, 7))],
    [lang === 'hi' ? 'इस महीने' : 'Next 30 days', data.filter((i) => i.due_on > addDays(now, 7) && i.due_on <= addDays(now, 30))],
    [lang === 'hi' ? 'बाद में' : 'Later', data.filter((i) => i.due_on > addDays(now, 30))],
  ]
  const toPay = data.filter((i) => i.kind === 'pay' && i.due_on <= addDays(now, 30)).reduce((s, i) => s + (i.amount_paise ?? 0), 0)
  const toGet = data.filter((i) => i.kind === 'receive' && i.due_on <= addDays(now, 30)).reduce((s, i) => s + (i.amount_paise ?? 0), 0)
  return (
    <div className="page">
      <header className="top"><h1>{t('timeline')}</h1></header>
      {data.length === 0 ? (
        <Empty>{lang === 'hi'
          ? 'कुछ बाक़ी नहीं। लिखें: “rent 25000 1 ko dena hai”, “Rohan ko 4000 dene hain 20 ko”, या कार्ड में भुगतान की तारीख़ जोड़ें।'
          : 'Nothing due. Type “rent 25000 due on 1st”, “Rohan ko 4000 dene hain 20 ko”, or add a due day to a card.'}</Empty>
      ) : (
        <>
          <div className="balances two">
            <div><span className="muted small">{lang === 'hi' ? '30 दिन में देना' : 'To pay, 30 days'}</span><span className="money">{rupees(toPay)}</span></div>
            <div><span className="muted small">{lang === 'hi' ? '30 दिन में लेना' : 'To receive, 30 days'}</span><span className="money in">{rupees(toGet)}</span></div>
          </div>
          {groups.filter(([, list]) => list.length).map(([title, list]) => (
            <section key={title}>
              <h2 className="section-head"><span>{title}</span></h2>
              <div className="card-list">{list.map((i) => <UpcomingRow key={i.key} item={i} />)}</div>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
