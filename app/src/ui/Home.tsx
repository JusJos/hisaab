/* Today: how much went this month, what is in the bank, and where it went, drawn as things on the page.
 * Few words: a child should get it from the numbers and the pictures. */
import { useState } from 'react'
import { accountName } from '../lib/accounts'
import { rollUp } from '../lib/categories'
import { addDays, monthStart, parseIso, today } from '../lib/dates'
import { rupees } from '../lib/money'
import { safeToSpend, upcoming } from '../lib/plans'
import { useApp, useLive, useT } from '../store'
import { EntryList } from './Entries'
import { Empty, FoldMark } from './kit'
import { Amount } from './num'
import { SpendMap } from './spend'
import { DemoCta } from './DemoCta'
import { SyncBadge } from './SyncBadge'
import { UpcomingRow } from './Timeline'

export function Home() {
  const t = useT()
  const lang = useApp((s) => s.lang)
  const hi = lang === 'hi'
  const now = today()
  const [limit, setLimit] = useState(12)
  const data = useLive(async (b) => {
    const [month, balances, cards, plans, entries] = await Promise.all([
      b.totals('expense:', monthStart(now), now), b.balances(), b.cards(), b.plans({ open: true }), b.entries({ limit }),
    ])
    const spent = Object.values(month).reduce((s, p) => s + p, 0)
    const where = rollUp(Object.entries(month).map(([a, p]) => [a.slice('expense:'.length), p] as [string, number]), b.cats.tree())
      .filter(([, p]) => p > 0)
    return { spent, where, balances, cards, plans, entries }
  }, [now, limit])
  if (!data) return <div className="page" />

  const { balances, cards } = data
  const bank = Object.entries(balances).filter(([a]) => a.startsWith('asset:bank')).reduce((s, [, p]) => s + p, 0)
  const cash = balances['asset:cash'] ?? 0
  const cardOwed = -Object.entries(balances).filter(([a]) => a.startsWith('liability:card')).reduce((s, [, p]) => s + p, 0)
  const items = upcoming(data.plans, cards, balances, now)
  const safe = safeToSpend(balances, items, now)
  const soon = items.filter((i) => i.due_on <= addDays(now, 7))
  const month = parseIso(now).toLocaleDateString(hi ? 'hi-IN' : 'en-IN', { month: 'long' })
  const people = Object.entries(balances).filter(([a, p]) => p !== 0 && (a.startsWith('asset:receivable') || a.startsWith('liability:payable')))

  return (
    <div className="page">
      <DemoCta />
      <header className="top">
        <a className="brand" href="#/home"><FoldMark /><span>{t('appName')}</span></a>
        <SyncBadge />
      </header>

      <section className="hero">
        <p className="kicker">{month} · {hi ? 'ख़र्च' : 'spent'}</p>
        <p className="hero-num"><Amount paise={data.spent} /></p>
        <div className="tags">
          <span className="tag"><span className="tag-box tag-ico">🏦</span><span className="tag-box tag-k">{t('bank')}</span><span className="tag-box tag-v">{rupees(bank)}</span></span>
          <span className="tag"><span className="tag-box tag-ico">💵</span><span className="tag-box tag-k">{t('cash')}</span><span className="tag-box tag-v">{rupees(cash)}</span></span>
          {cardOwed !== 0 && <span className="tag"><span className="tag-box tag-ico">💳</span><span className="tag-box tag-k">{t('cardsOwe')}</span><span className="tag-box tag-v owe">{rupees(-cardOwed)}</span></span>}
        </div>
        {(bank !== 0 || cash !== 0) && (
          safe.paise >= 0
            ? <p className="safe-line"><span className="safe-dot" aria-hidden="true" /><b>{rupees(safe.perDay)}</b>{hi ? ' रोज़ ख़र्च कर सकते हैं' : ' a day is safe'}<span className="muted"> · {safe.days} {hi ? 'दिन' : 'days left'}</span></p>
            : <p className="safe-line short"><span className="safe-dot" aria-hidden="true" /><b>{rupees(-safe.paise)}</b>{hi ? ' कम पड़ेंगे' : ' short this month'}</p>
        )}
      </section>

      {data.where.length > 0 && (
        <section>
          <h2 className="section-head"><span>{hi ? 'कहाँ गया' : 'Where it went'}</span><a href="#/insights" className="link small" aria-label={t('insights')}>→</a></h2>
          <SpendMap items={data.where.map(([id, paise]) => ({ id, paise }))} lang={lang} />
        </section>
      )}

      {soon.length > 0 && (
        <section>
          <h2 className="section-head"><span>{t('timeline')}</span><a href="#/timeline" className="link small" aria-label={t('timeline')}>→</a></h2>
          <div className="card-list">{soon.map((i) => <UpcomingRow key={i.key} item={i} />)}</div>
        </section>
      )}

      {people.length > 0 && (
        <section>
          <h2 className="section-head"><span>{hi ? 'लोग' : 'People'}</span></h2>
          <div className="card-list">
            {people.map(([a, p]) => (
              <div key={a} className="entry static">
                <span className="entry-icon" aria-hidden="true">🤝</span>
                <span className="entry-text"><span className="entry-title">{accountName(a, cards, lang)}</span>
                  <span className="entry-sub">{p > 0 ? (hi ? 'आपको देने हैं' : 'owes you') : (hi ? 'आपको देना है' : 'you owe')}</span></span>
                <span className={`entry-amount ${p > 0 ? 'in' : ''}`}>{rupees(Math.abs(p))}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="section-head"><span>{t('recent')}</span></h2>
        {data.entries.length === 0 ? <Empty>{t('nothingYet')}</Empty> : <EntryList entries={data.entries} cards={cards} />}
        {data.entries.length >= limit && <button className="link more" onClick={() => setLimit(limit + 40)}>{hi ? 'और दिखाओ' : 'Show more'}</button>}
      </section>
    </div>
  )
}
