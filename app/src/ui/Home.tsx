import { useState } from 'react'
import { accountName } from '../lib/accounts'
import { addDays, dayLabel, monthStart, parseIso, today } from '../lib/dates'
import { rupees } from '../lib/money'
import { safeToSpend, upcoming } from '../lib/plans'
import { useApp, useLive, useT } from '../store'
import { EntryList } from './Entries'
import { Empty } from './kit'
import { SyncBadge } from './SyncBadge'
import { UpcomingRow } from './Timeline'

export function Home() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const now = today()
  const [limit, setLimit] = useState(40)
  const data = useLive(async (b) => {
    const weekStart = addDays(now, -((parseIso(now).getDay() + 6) % 7))
    const [month, week, day, balances, cards, plans, entries] = await Promise.all([
      b.totals('expense:', monthStart(now), now), b.totals('expense:', weekStart, now), b.totals('expense:', now, now),
      b.balances(), b.cards(), b.plans({ open: true }), b.entries({ limit }),
    ])
    const sum = (m: Record<string, number>) => Object.values(m).reduce((s, p) => s + p, 0)
    return { month: sum(month), week: sum(week), day: sum(day), balances, cards, plans, entries }
  }, [now, limit])
  if (!data) return <div className="page" />

  const { balances, cards } = data
  const bank = Object.entries(balances).filter(([a]) => a.startsWith('asset:bank')).reduce((s, [, p]) => s + p, 0)
  const cash = balances['asset:cash'] ?? 0
  const cardOwed = -Object.entries(balances).filter(([a]) => a.startsWith('liability:card')).reduce((s, [, p]) => s + p, 0)
  const items = upcoming(data.plans, cards, balances, now)
  const safe = safeToSpend(balances, items, now)
  const soon = items.filter((i) => i.due_on <= addDays(now, 7))

  return (
    <div className="page">
      <header className="top">
        <div>
          <p className="muted small">{dayLabel(now, lang)} · {parseIso(now).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'long' })}</p>
          <h1 className="brand">{t('appName')}</h1>
        </div>
        <SyncBadge />
      </header>

      <section className="summary">
        <p className="muted">{t('spentThisMonth')}</p>
        <p className="big money">{rupees(data.month)}</p>
        <p className="muted small">{rupees(data.day)} {t('todayShort')} · {rupees(data.week)} {t('thisWeek')}</p>
        <div className="balances">
          <div><span className="muted small">{t('bank')}</span><span className="money">{rupees(bank)}</span></div>
          <div><span className="muted small">{t('cash')}</span><span className="money">{rupees(cash)}</span></div>
          {cardOwed !== 0 && <div><span className="muted small">{t('cardsOwe')}</span><span className="money owe">{rupees(-cardOwed)}</span></div>}
        </div>
        {(bank !== 0 || cash !== 0) && (
          <div className={`safe ${safe.paise < 0 ? 'short' : ''}`}>
            <span>{lang === 'hi' ? 'ख़र्च कर सकते हैं' : 'Safe to spend'}</span>
            <strong className={`money ${safe.paise < 0 ? 'owe' : ''}`}>{rupees(safe.paise)}</strong>
            {safe.paise > 0 && <span className="muted small">≈ {rupees(safe.perDay)}/{lang === 'hi' ? 'दिन' : 'day'} · {safe.days} {lang === 'hi' ? 'दिन बाक़ी' : 'days left'}</span>}
          </div>
        )}
      </section>

      {soon.length > 0 && (
        <section>
          <h2 className="section-head"><span>{t('timeline')}</span><a href="#/timeline" className="link small">→</a></h2>
          <div className="card-list">{soon.map((i) => <UpcomingRow key={i.key} item={i} />)}</div>
        </section>
      )}

      <section>
        <h2 className="section-head"><span>{t('recent')}</span></h2>
        {data.entries.length === 0 ? <Empty>{t('nothingYet')}</Empty> : <EntryList entries={data.entries} cards={cards} />}
        {data.entries.length >= limit && <button className="link more" onClick={() => setLimit(limit + 60)}>…</button>}
      </section>
      {Object.keys(balances).some((a) => a.startsWith('asset:receivable') || a.startsWith('liability:payable')) && (
        <section>
          <h2 className="section-head"><span>{lang === 'hi' ? 'लेन-देन लोगों से' : 'With people'}</span></h2>
          <div className="card-list">
            {Object.entries(balances).filter(([a]) => a.startsWith('asset:receivable') || a.startsWith('liability:payable')).map(([a, p]) => (
              <div key={a} className="entry static">
                <span className="entry-icon" aria-hidden="true">🤝</span>
                <span className="entry-text"><span className="entry-title">{accountName(a, cards, lang)}</span>
                  <span className="entry-sub">{p > 0 ? (lang === 'hi' ? 'आपको देने हैं' : 'owes you') : (lang === 'hi' ? 'आपको देना है' : 'you owe')}</span></span>
                <span className={`entry-amount ${p > 0 ? 'in' : ''}`}>{rupees(Math.abs(p))}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
