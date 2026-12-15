/* The numbers behind the Insights tab, read from the double-entry postings on this phone (SQL, offline).
 * Every figure is a sum of entries; nothing is projected or estimated. */
import type { Books } from '../data/books'
import { addDays, addMonths, daysBetween, monthEnd, monthStart, parseIso } from './dates'

export type PeriodId = 'month' | 'last' | '3m'

export interface Period { id: PeriodId; from: string; to: string; before: { from: string; to: string } }

/** This month so far (vs the same days of last month), all of last month, or the last three months. */
export function period(id: PeriodId, today: string): Period {
  if (id === 'last') {
    const from = addMonths(monthStart(today), -1)
    return { id, from, to: monthEnd(from), before: { from: addMonths(from, -1), to: monthEnd(addMonths(from, -1)) } }
  }
  if (id === '3m') {
    const from = addMonths(monthStart(today), -2)
    return { id, from, to: today, before: { from: addMonths(from, -3), to: addDays(from, -1) } }
  }
  const from = monthStart(today)
  const prev = addMonths(from, -1)
  const sameDay = addDays(prev, daysBetween(from, today))
  return { id, from, to: today, before: { from: prev, to: sameDay > monthEnd(prev) ? monthEnd(prev) : sameDay } }
}

/** A top category's spending; parts: what it is made of (Food: Zomato, Swiggy and Food itself), when it has any. */
export interface CategoryRow { category: string; paise: number; count: number; parts?: CategoryRow[] }
export interface NoteRow { note: string; category: string | null; paise: number; count: number }
export interface Bucket { from: string; to: string; paise: number }
export interface MonthRow { month: string; spent: number; earned: number }

export interface Insights {
  spent: number
  earned: number
  before: number
  count: number
  days: number
  categories: CategoryRow[]
  buckets: Bucket[]
  bucket: 'day' | 'week'
  weekdays: number[] // average spent per weekday, Monday first
  notes: NoteRow[]
  accounts: [string, number][]
  months: MonthRow[]
}

/** Sub-categories counted under their top category, biggest first; the parts are kept for the drill-down. */
export function rollUpRows(rows: CategoryRow[], tree: Record<string, string>): CategoryRow[] {
  const tops = new Map<string, CategoryRow & { parts: CategoryRow[] }>()
  for (const r of rows) {
    let root = r.category
    for (let i = 0; i < 4 && tree[root]; i++) root = tree[root]
    const top = tops.get(root) ?? { category: root, paise: 0, count: 0, parts: [] }
    top.paise += r.paise
    top.count += r.count
    top.parts.push(r)
    tops.set(root, top)
  }
  return [...tops.values()].sort((a, b) => b.paise - a.paise).map(({ parts, ...t }) =>
    parts.length > 1 || parts[0].category !== t.category ? { ...t, parts: parts.sort((a, b) => b.paise - a.paise) } : t)
}

async function sum(books: Books, prefix: string, from: string, to: string, sign = 1): Promise<number> {
  const [r] = await books.db.query<{ p: number }>(
    'SELECT coalesce(sum(paise), 0) AS p FROM postings WHERE account LIKE ? AND occurred_on BETWEEN ? AND ?', [prefix + '%', from, to])
  return sign * r.p
}

export async function insights(books: Books, p: Period, today: string): Promise<Insights> {
  const db = books.db
  const to = p.to > today ? today : p.to
  const [spent, earned, before, categories, daily, notes, accounts, months] = await Promise.all([
    sum(books, 'expense:', p.from, to),
    sum(books, 'income:', p.from, to, -1),
    sum(books, 'expense:', p.before.from, p.before.to),
    db.query<{ account: string; paise: number; n: number }>(
      `SELECT p.account, sum(p.paise) AS paise, count(DISTINCT p.entry_id) AS n FROM postings p
       WHERE p.account LIKE 'expense:%' AND p.occurred_on BETWEEN ? AND ? GROUP BY p.account HAVING sum(p.paise) > 0
       ORDER BY paise DESC`, [p.from, to]),
    db.query<{ d: string; paise: number }>(
      `SELECT occurred_on AS d, sum(paise) AS paise FROM postings WHERE account LIKE 'expense:%' AND occurred_on BETWEEN ? AND ?
       GROUP BY occurred_on`, [p.from, to]),
    db.query<NoteRow>(
      `SELECT lower(trim(note)) AS note, max(category) AS category, sum(amount_paise) AS paise, count(*) AS count FROM entries
       WHERE deleted = 0 AND kind = 'expense' AND trim(note) <> '' AND occurred_on BETWEEN ? AND ?
       GROUP BY lower(trim(note)) HAVING count(*) > 1 ORDER BY count DESC, paise DESC LIMIT 5`, [p.from, to]),
    db.query<{ a: string; paise: number }>(
      `SELECT coalesce(from_account, 'bank') AS a, sum(amount_paise) AS paise FROM entries
       WHERE deleted = 0 AND kind = 'expense' AND occurred_on BETWEEN ? AND ? GROUP BY a ORDER BY paise DESC`, [p.from, to]),
    db.query<{ m: string; spent: number; earned: number }>(
      `SELECT substr(occurred_on, 1, 7) AS m,
              sum(CASE WHEN account LIKE 'expense:%' THEN paise ELSE 0 END) AS spent,
              sum(CASE WHEN account LIKE 'income:%' THEN -paise ELSE 0 END) AS earned
       FROM postings WHERE occurred_on BETWEEN ? AND ? GROUP BY m`, [addMonths(monthStart(today), -5), today]),
  ])

  const [count] = await db.query<{ n: number }>(
    `SELECT count(*) AS n FROM entries WHERE deleted = 0 AND kind = 'expense' AND occurred_on BETWEEN ? AND ?`, [p.from, to])

  // day by day (or week by week for three months), every day present even when nothing was spent
  const byDay = new Map(daily.map((r) => [r.d, r.paise]))
  const days = daysBetween(p.from, to) + 1
  const bucket = days > 45 ? 'week' : 'day'
  const buckets: Bucket[] = []
  const weekdayTotals = Array(7).fill(0)
  const weekdayCounts = Array(7).fill(0)
  for (let d = p.from; d <= to; d = addDays(d, 1)) {
    const paise = byDay.get(d) ?? 0
    const wd = (parseIso(d).getDay() + 6) % 7
    weekdayTotals[wd] += paise
    weekdayCounts[wd] += 1
    const last = buckets[buckets.length - 1]
    if (bucket === 'week' && last && wd !== 0) {
      last.paise += paise
      last.to = d
    } else {
      buckets.push({ from: d, to: d, paise })
    }
  }

  const monthMap = new Map(months.map((r) => [r.m, r]))
  const monthRows: MonthRow[] = []
  for (let i = 5; i >= 0; i--) {
    const m = addMonths(monthStart(today), -i).slice(0, 7)
    monthRows.push({ month: m, spent: monthMap.get(m)?.spent ?? 0, earned: monthMap.get(m)?.earned ?? 0 })
  }

  return {
    spent, earned, before, count: count.n, days,
    categories: rollUpRows(categories.map((r) => ({ category: r.account.slice('expense:'.length), paise: r.paise, count: r.n })),
      books.cats.tree()),
    buckets, bucket,
    weekdays: weekdayTotals.map((t, i) => (weekdayCounts[i] ? Math.round(t / weekdayCounts[i]) : 0)),
    notes, accounts: accounts.map((r) => [r.a, r.paise]), months: monthRows,
  }
}
