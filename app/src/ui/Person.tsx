/* One person at a glance: "how much do I owe Rohan" / "Rohan ka kitna lena hai". The balance first, then what
 * went each way, what is planned, the last change, and the balance over time, with every change listed below
 * the chart (its table view). All of it from lib/person.ts. */
import { useState } from 'react'
import { dayLabel, shortDate, today } from '../lib/dates'
import { rupees } from '../lib/money'
import { personInsight, type PersonEvent } from '../lib/person'
import { useApp, useLive } from '../store'
import { StepLine } from './charts'

type Lang = 'en' | 'hi'

const KIND: Record<PersonEvent['kind'], [string, string]> = {
  lend: ['You lent', 'उधार दिए'],
  borrow: ['You borrowed', 'उधार लिए'],
  repay: ['You paid back', 'आपने लौटाए'],
  collect: ['You got back', 'वापस मिले'],
}

const signed = (p: number) => (p > 0 ? '+' : p < 0 ? '−' : '') + rupees(Math.abs(p))

export function PersonCard({ person }: { person: string }) {
  const lang = useApp((s) => s.lang) as Lang
  const hi = lang === 'hi'
  const now = today()
  const data = useLive((b) => personInsight(b, person, now), [person, now])
  const [all, setAll] = useState(false)
  if (!data) return null
  const { balance: p, events, plans } = data
  const last = events[events.length - 1]
  const next = plans[0]
  const shown = all ? [...events].reverse() : [...events].reverse().slice(0, 5)

  return (
    <div className="person">
      <p className={`answer-big money ${p > 0 ? 'in' : p < 0 ? 'owe' : ''}`}>{rupees(Math.abs(p))}</p>
      <p className="muted">
        {p > 0 ? (hi ? `${person} से लेने हैं` : `${person} owes you`)
          : p < 0 ? (hi ? `${person} को देने हैं` : `You owe ${person}`)
          : (hi ? `${person} के साथ हिसाब बराबर` : `All square with ${person}`)}
      </p>

      <div className="kpis">
        <div><span className="muted small">{hi ? 'आपने दिए' : 'You gave'}</span><span className="money">{rupees(data.gave)}</span>
          <span className="muted small">{hi ? 'उधार + लौटाए' : 'lent + paid back'}</span></div>
        <div><span className="muted small">{hi ? 'आपको मिले' : 'You got'}</span><span className="money">{rupees(data.got)}</span>
          <span className="muted small">{hi ? 'उधार + वापस' : 'borrowed + got back'}</span></div>
        <div><span className="muted small">{hi ? 'आगे' : 'Next'}</span>
          {next ? (
            <>
              <span className="money">{next.amount ? rupees(next.amount) : '—'}</span>
              <span className="muted small">{next.kind === 'pay' ? (hi ? 'देने' : 'to pay') : (hi ? 'लेने' : 'to get')} · {dayLabel(next.due_on, lang)}</span>
            </>
          ) : <span className="muted">{hi ? 'कुछ तय नहीं' : 'Nothing planned'}</span>}
        </div>
        <div><span className="muted small">{hi ? 'आख़िरी' : 'Last'}</span>
          {last ? (
            <>
              <span className="money">{rupees(last.amount)}</span>
              <span className="muted small">{KIND[last.kind][hi ? 1 : 0]} · {shortDate(last.date, lang)}</span>
            </>
          ) : <span className="muted">{hi ? 'अभी कुछ नहीं' : 'Nothing yet'}</span>}
        </div>
      </div>

      {events.length > 1 && (
        <>
          <p className="muted small chart-title">{hi ? `${person} के साथ बैलेंस (ऊपर: वो देंगे, नीचे: आप देंगे)` : `Balance with ${person} (above 0: they owe you, below: you owe)`}</p>
          <StepLine name={hi ? `${person} के साथ बैलेंस` : `Balance with ${person} over time`} today={now}
            tick={(d) => shortDate(d, lang)}
            points={events.map((e) => ({ key: e.id, date: e.date, value: e.balance,
              tip: `${shortDate(e.date, lang)} · ${KIND[e.kind][hi ? 1 : 0]} ${rupees(e.amount)}` }))} />
        </>
      )}

      {events.length > 0 && (
        <ul className="answer-list history" aria-label={hi ? 'हर बदलाव' : 'Every change'}>
          {shown.map((e) => (
            <li key={e.id}>
              <span>{KIND[e.kind][hi ? 1 : 0]} <span className="muted small">· {shortDate(e.date, lang)}{e.note ? ` · ${e.note}` : ''}</span></span>
              <span className="money">{signed(e.change)} <span className="muted small">= {signed(e.balance)}</span></span>
            </li>
          ))}
          {events.length > 5 && (
            <li><button className="link small" onClick={() => setAll(!all)}>{all ? (hi ? 'कम' : 'Fewer') : `${hi ? 'सब' : 'All'} ${events.length}`}</button></li>
          )}
        </ul>
      )}
      {plans.length > 1 && (
        <ul className="answer-list">
          {plans.slice(1, 4).map((x) => (
            <li key={x.id}>
              <span>{x.kind === 'pay' ? (hi ? 'देने' : 'To pay') : (hi ? 'लेने' : 'To get')} <span className="muted small">· {dayLabel(x.due_on, lang)}</span></span>
              <span className="money">{x.amount ? rupees(x.amount) : '—'}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
