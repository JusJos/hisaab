/* Insights: where the money went, computed on the phone from the entries (works offline). Pick a period;
 * every chart has a table view, and tapping a category or an account shows the entries behind it. */
import { useMemo, useState, type ReactNode } from 'react'
import type { Card, Entry } from '../data/books'
import { accountName } from '../lib/accounts'
import { categoryIcon, categoryLabel } from '../lib/categories'
import { dayLabel, parseIso, rangeLabel, shortDate, today } from '../lib/dates'
import { insights, period, type CategoryRow, type PeriodId } from '../lib/insights'
import { rupees } from '../lib/money'
import { useApp, useLive, useT } from '../store'
import { Columns, DataTable, HBars, type Col } from './charts'
import { EntryList } from './Entries'
import { Empty, Sheet } from './kit'

type Lang = 'en' | 'hi'
const LOCALE = { en: 'en-IN', hi: 'hi-IN' } as const
const WEEKDAYS = {
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  hi: ['सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार', 'रविवार'],
}
const rupee = (paise: number) => Math.round(paise / 100) * 100 // averages are shown in whole rupees

/** Posting account for an entry's from_account: what books.entries({ account }) filters on. */
function postingAccount(from: string): string {
  if (from === 'cash') return 'asset:cash'
  if (from.startsWith('card:')) return `liability:card:${from.slice(5)}`
  return `asset:${from}`
}

type Open = { title: string; category?: string; account?: string; parts?: CategoryRow[] } | null

function EntriesSheet({ open, from, to, cards, onClose }: { open: Open; from: string; to: string; cards: Card[]; onClose: () => void }) {
  const entries = useLive(async (b): Promise<Entry[]> => {
    if (!open) return []
    const rows = await b.entries({ from, to, category: open.category, account: open.account ? postingAccount(open.account) : undefined, limit: 500 })
    return rows.filter((e) => e.kind === 'expense')
  }, [open?.category, open?.account, from, to])
  return (
    <Sheet open={!!open} onClose={onClose} title={open?.title}>
      {open?.parts && <Parts parts={open.parts} />}
      {entries && <EntryList entries={entries} cards={cards} />}
    </Sheet>
  )
}

/** What a top category is made of: Food › Zomato ₹450, Swiggy ₹300, Food ₹20. */
function Parts({ parts }: { parts: CategoryRow[] }) {
  const lang = useApp((s) => s.lang) as Lang
  return (
    <div className="panel parts">
      <HBars name={lang === 'hi' ? 'अंदर की श्रेणियाँ' : 'Inside this category'}
        rows={parts.map((c) => ({ key: c.category, paise: c.paise, label: <>{categoryIcon(c.category)} {categoryLabel(c.category, lang)}</>, sub: `${c.count}×` }))} />
    </div>
  )
}

function Section({ title, table, onTable, children }: { title: string; table?: boolean; onTable?: () => void; children: ReactNode }) {
  const lang = useApp((s) => s.lang)
  return (
    <section>
      <h2 className="section-head">
        <span>{title}</span>
        {onTable && (
          <button className="link small" onClick={onTable} aria-pressed={table}>
            {table ? (lang === 'hi' ? 'चार्ट' : 'Chart') : (lang === 'hi' ? 'टेबल' : 'Table')}
          </button>
        )}
      </h2>
      <div className="panel">{children}</div>
    </section>
  )
}

export function Insights() {
  const t = useT()
  const lang = useApp((s) => s.lang) as Lang
  const hi = lang === 'hi'
  const now = today()
  const [pid, setPid] = useState<PeriodId>('month')
  const p = useMemo(() => period(pid, now), [pid, now])
  const data = useLive((b) => insights(b, p, now), [p.from, p.to, now])
  const cards = useLive((b) => b.cards()) ?? []
  const [open, setOpen] = useState<Open>(null)
  const [tables, setTables] = useState<Record<string, boolean>>({})
  const flip = (k: string) => setTables((s) => ({ ...s, [k]: !s[k] }))

  const periods: [PeriodId, string][] = [['month', hi ? 'इस महीने' : 'This month'], ['last', hi ? 'पिछला महीना' : 'Last month'], ['3m', hi ? '3 महीने' : '3 months']]
  const header = (
    <header className="top insights-top">
      <h1>{t('insights')}</h1>
      <div className="seg" role="group" aria-label={hi ? 'अवधि' : 'Period'}>
        {periods.map(([id, label]) => <button key={id} className={pid === id ? 'on' : ''} aria-pressed={pid === id} onClick={() => setPid(id)}>{label}</button>)}
      </div>
    </header>
  )
  if (!data) return <div className="page">{header}</div>

  const to = p.to > now ? now : p.to
  const diff = data.spent - data.before
  const beforeLabel = rangeLabel(p.before.from, p.before.to, lang)
  const saved = data.earned - data.spent
  const avgPerBucket = data.buckets.length ? rupee(data.spent / data.buckets.length) : 0
  const unit = data.bucket === 'week' ? (hi ? 'हफ़्ता' : 'week') : (hi ? 'दिन' : 'day')

  const flowCols: Col[] = data.buckets.map((b, i) => {
    const day = Number(b.from.slice(8))
    const tick = data.bucket === 'day'
      ? ([1, 8, 15, 22, 29].includes(day) ? String(day) : '')
      : (i % 3 === 0 ? shortDate(b.from, lang) : '')
    return { key: b.from, tick, tip: data.bucket === 'day' ? dayLabel(b.from, lang, now) : rangeLabel(b.from, b.to, lang), paise: b.paise }
  })
  const monthCols: Col[] = data.months.map((m) => {
    const d = parseIso(`${m.month}-01`)
    return { key: m.month, tick: d.toLocaleDateString(LOCALE[lang], { month: 'short' }), tip: d.toLocaleDateString(LOCALE[lang], { month: 'long', year: 'numeric' }), paise: m.spent }
  })
  const maxMonth = monthCols.reduce((best, c, i) => (c.paise > monthCols[best].paise ? i : best), 0)
  const weekdayCols: Col[] = data.weekdays.map((paise, i) => ({ key: String(i), tick: hi ? WEEKDAYS.hi[i].replace('वार', '') : WEEKDAYS.en[i][0], tip: WEEKDAYS[lang][i], paise }))
  const busiest = data.weekdays.reduce((best, v, i) => (v > data.weekdays[best] ? i : best), 0)
  const nothing = data.spent === 0 && data.earned === 0

  return (
    <div className="page">
      {header}

      <section className="summary">
        <p className="muted">{hi ? 'ख़र्च' : 'Spent'} · {rangeLabel(p.from, to, lang)}</p>
        <p className="big money">{rupees(data.spent)}</p>
        {data.before > 0 ? (
          <p className={`small ${diff > 0 ? 'owe' : diff < 0 ? 'in' : 'muted'}`}>
            {diff === 0 ? (hi ? `${beforeLabel} जितना` : `Same as ${beforeLabel}`)
              : `${diff > 0 ? '↑' : '↓'} ${rupees(Math.abs(diff))} ${diff > 0 ? (hi ? 'ज़्यादा' : 'more than') : (hi ? 'कम' : 'less than')} ${beforeLabel}${hi ? ' से' : ''}`}
            <span className="muted"> ({rupees(data.before)})</span>
          </p>
        ) : null}
        <div className="balances">
          <div><span className="muted small">{hi ? 'आमदनी' : 'Received'}</span><span className="money in">{rupees(data.earned)}</span></div>
          {data.earned > 0 && (
            <div>
              <span className="muted small">{saved >= 0 ? (hi ? 'बचत' : 'Saved') : (hi ? 'ज़्यादा ख़र्च' : 'Overspent')}</span>
              <span className={`money ${saved < 0 ? 'owe' : ''}`}>{rupees(Math.abs(saved))}</span>
              <span className="muted small">{Math.round((Math.abs(saved) / data.earned) * 100)}% {hi ? 'आमदनी का' : 'of income'}</span>
            </div>
          )}
          <div><span className="muted small">{hi ? 'रोज़ औसत' : 'Per day'}</span><span className="money">{rupees(rupee(data.spent / data.days))}</span></div>
        </div>
      </section>

      {nothing ? <Empty>{hi ? 'इस अवधि में अभी कुछ नहीं। नीचे लिखकर जोड़ें।' : 'Nothing in this period yet. Add something below and it shows up here.'}</Empty> : (
        <>
          {data.categories.length > 0 && (
            <Section title={hi ? 'कहाँ गया' : 'Where it went'} table={tables.cat} onTable={() => flip('cat')}>
              {tables.cat ? (
                <DataTable head={[t('category'), hi ? 'एंट्री' : 'Entries', '%', t('amount')]}
                  rows={data.categories.map((c) => [`${categoryIcon(c.category)} ${categoryLabel(c.category, lang)}`, c.count,
                    `${Math.round((c.paise / data.spent) * 100)}%`, rupees(c.paise)])} />
              ) : (
                <HBars name={hi ? 'श्रेणी अनुसार ख़र्च' : 'Spent by category'}
                  rows={data.categories.map((c) => ({
                    key: c.category, paise: c.paise,
                    label: <>{categoryIcon(c.category)} {categoryLabel(c.category, lang)}</>,
                    sub: `${c.count}× · ${Math.round((c.paise / data.spent) * 100)}%`
                      + (c.parts ? ` · ${c.parts.filter((x) => x.category !== c.category).map((x) => categoryLabel(x.category, lang)).join(', ')}` : ''),
                  }))}
                  onOpen={(c) => setOpen({ title: `${categoryIcon(c)} ${categoryLabel(c, lang)}`, category: c,
                    parts: data.categories.find((x) => x.category === c)?.parts })} />
              )}
            </Section>
          )}

          <Section title={data.bucket === 'week' ? (hi ? 'हर हफ़्ते' : 'Week by week') : (hi ? 'हर दिन' : 'Day by day')} table={tables.flow} onTable={() => flip('flow')}>
            {tables.flow ? (
              <DataTable head={[t('date'), t('amount')]} rows={data.buckets.filter((b) => b.paise > 0).map((b) => [rangeLabel(b.from, b.to, lang), rupees(b.paise)])} />
            ) : (
              <Columns name={hi ? 'समय के साथ ख़र्च' : 'Spending over time'} cols={flowCols}
                reference={{ label: `${hi ? 'औसत' : 'avg'} ${rupees(avgPerBucket)}/${unit}`, paise: avgPerBucket }} />
            )}
          </Section>

          {data.notes.length > 0 && (
            <Section title={hi ? 'सबसे ज़्यादा बार' : 'Most often'}>
              <ul className="answer-list">
                {data.notes.map((n) => (
                  <li key={n.note}>
                    <span>{categoryIcon(n.category)} {n.note} <span className="muted small">· {n.count}×</span></span>
                    <span className="money">{rupees(n.paise)}</span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {data.accounts.length > 0 && (
            <Section title={hi ? 'कहाँ से दिया' : 'Paid from'}>
              <HBars name={hi ? 'खाते अनुसार ख़र्च' : 'Spent by account'}
                rows={data.accounts.map(([a, paise]) => ({ key: a, paise, label: accountName(a, cards, lang) }))}
                onOpen={(a) => setOpen({ title: accountName(a, cards, lang), account: a })} />
            </Section>
          )}

          {data.days >= 7 && (
            <Section title={hi ? 'हफ़्ते के दिन (औसत)' : 'By weekday (average)'} table={tables.wd} onTable={() => flip('wd')}>
              {tables.wd ? (
                <DataTable head={[hi ? 'दिन' : 'Day', hi ? 'औसत' : 'Average']} rows={data.weekdays.map((v, i) => [WEEKDAYS[lang][i], rupees(rupee(v))])} />
              ) : (
                <>
                  <Columns name={hi ? 'हफ़्ते के दिन अनुसार ख़र्च' : 'Average spent by weekday'} cols={weekdayCols} height={140} labelled={[busiest]} />
                  {data.weekdays[busiest] > 0 && (
                    <p className="muted small">{hi ? `सबसे ज़्यादा ख़र्च ${WEEKDAYS.hi[busiest]} को` : `You spend the most on ${WEEKDAYS.en[busiest]}s`}</p>
                  )}
                </>
              )}
            </Section>
          )}
        </>
      )}

      {data.months.some((m) => m.spent > 0 || m.earned > 0) && (
        <Section title={hi ? 'पिछले 6 महीने' : 'Last 6 months'} table={tables.months} onTable={() => flip('months')}>
          {tables.months ? (
            <DataTable head={[hi ? 'महीना' : 'Month', hi ? 'ख़र्च' : 'Spent', hi ? 'आमदनी' : 'Received', hi ? 'बचत' : 'Saved']}
              rows={monthCols.map((c, i) => [c.tip, rupees(data.months[i].spent), rupees(data.months[i].earned), rupees(data.months[i].earned - data.months[i].spent)])} />
          ) : (
            <Columns name={hi ? 'महीने अनुसार ख़र्च' : 'Spent by month'} cols={monthCols} height={150} labelled={[...new Set([maxMonth, monthCols.length - 1])]} />
          )}
        </Section>
      )}

      <EntriesSheet open={open} from={p.from} to={to} cards={cards} onClose={() => setOpen(null)} />
    </div>
  )
}
