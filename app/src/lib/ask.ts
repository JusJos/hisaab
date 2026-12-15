/* Answers to questions, computed from the books on the phone (offline). The C++ core reads the question into
 * a Query; this runs it as SQL over the entries and their double-entry postings. The server runs the same
 * queries for Siri (server/app/ask.py); shared/ask-cases.json checks that both give the same numbers. */
import type { Query } from '../core/hisaab'
import type { Books } from '../data/books'
import type { Param } from '../data/sql'
import { family, rollUp } from './categories'
import { daysBetween } from './dates'
import { personAccounts, safeToSpend, upcoming, type Upcoming } from './plans'

export type Result =
  | { kind: 'spent' | 'earned' | 'list'; paise: number; count: number; top: [string, number][] }
  | { kind: 'average'; paise: number; per_day: number; days: number }
  | { kind: 'top'; top: [string, number][]; paise: number }
  | { kind: 'compare'; paise: number; previous_paise: number }
  | { kind: 'balance'; paise: number; accounts: Record<string, number> }
  | { kind: 'due'; paise: number; count: number; items: Upcoming[] }
  | { kind: 'owed'; paise?: number; to_get: number; to_give: number; people: [string, number][] }
  | { kind: 'afford'; ok: boolean; safe_paise: number; amount: number }

/** SQL condition on entries.from_account for "from cash / bank / a card". */
function accountWhere(q: Query, params: Param[]): string {
  const a = q.account
  if (!a) return ''
  if (a.kind === 'cash') return " AND e.from_account = 'cash'"
  if (a.kind === 'card') {
    if (a.card_id) {
      params.push(`card:${a.card_id}`)
      return ' AND e.from_account = ?'
    }
    return " AND e.from_account LIKE 'card%'"
  }
  return " AND (e.from_account = 'bank' OR e.from_account LIKE 'bank:%')"
}

/** Money out (or in) over the days, with the query's filters. */
async function flow(books: Books, q: Query, from: string, to: string, side: 'expense' | 'income') {
  const params: Param[] = []
  if (q.person) {
    const kinds = side === 'expense' ? "'expense','lend','repay'" : "'income','borrow','collect'"
    const [r] = await books.db.query<{ paise: number; n: number }>(
      `SELECT coalesce(sum(amount_paise), 0) AS paise, count(*) AS n FROM entries e
       WHERE e.deleted = 0 AND e.occurred_on BETWEEN ? AND ? AND lower(e.person) = lower(?) AND e.kind IN (${kinds})`,
      [from, to, q.person])
    return { paise: r.paise, count: r.n, top: [] as [string, number][] }
  }
  params.push(`${side}:%`, from, to)
  let where = ''
  if (q.category) {
    const all = family(q.category, books.cats.tree())  // Food counts Zomato and Swiggy
    where += ` AND e.category IN (${all.map(() => '?').join(', ')})`
    params.push(...all)
  }
  where += accountWhere(q, params)
  const rows = await books.db.query<{ account: string; paise: number; n: number }>(
    `SELECT p.account, sum(${side === 'expense' ? 'p.paise' : '-p.paise'}) AS paise, count(DISTINCT e.id) AS n
     FROM postings p JOIN entries e ON e.id = p.entry_id
     WHERE p.account LIKE ? AND e.deleted = 0 AND e.occurred_on BETWEEN ? AND ? ${where}
     GROUP BY p.account ORDER BY paise DESC`, params)
  const top = rows.map((r) => [r.account.slice(side.length + 1), r.paise] as [string, number])
  return { paise: rows.reduce((s, r) => s + r.paise, 0), count: rows.reduce((s, r) => s + r.n, 0), top }
}

export async function run(books: Books, q: Query, today: string): Promise<Result> {
  switch (q.kind) {
    case 'spent':
    case 'list':
      return { kind: q.kind, ...(await flow(books, q, q.from, q.to, 'expense')) }
    case 'earned':
      return { kind: 'earned', ...(await flow(books, q, q.from, q.to, 'income')) }
    case 'average': {
      const f = await flow(books, q, q.from, q.to, 'expense')
      const days = daysBetween(q.from, q.to) + 1
      return { kind: 'average', paise: f.paise, per_day: Math.round(f.paise / days), days }
    }
    case 'top': {
      const f = await flow(books, q, q.from, q.to, 'expense')
      return { kind: 'top', top: q.category ? f.top : rollUp(f.top, books.cats.tree()), paise: f.paise }  // within Food: Zomato vs Swiggy
    }
    case 'compare': {
      const now = await flow(books, q, q.from, q.to, 'expense')
      const before = await flow(books, q, q.compare_from!, q.compare_to!, 'expense')
      return { kind: 'compare', paise: now.paise, previous_paise: before.paise }
    }
    case 'balance': {
      const all = await books.balances()
      const pick = (test: (a: string) => boolean) => Object.entries(all).filter(([a]) => test(a)).reduce((s, [, p]) => s + p, 0)
      const a = q.account
      const paise = !a ? pick((x) => x.startsWith('asset:') || x.startsWith('liability:'))
        : a.kind === 'cash' ? pick((x) => x === 'asset:cash')
        : a.kind === 'card' ? (a.card_id ? all[`liability:card:${a.card_id}`] ?? 0 : pick((x) => x.startsWith('liability:card')))
        : pick((x) => x === 'asset:bank' || x.startsWith('asset:bank:'))
      return { kind: 'balance', paise, accounts: all }
    }
    case 'due': {
      const [plans, cards, balances] = await Promise.all([books.plans({ open: true }), books.cards(), books.balances()])
      const items = upcoming(plans, cards, balances, today, 400)
        .filter((i) => i.kind === 'pay' && i.due_on >= q.from && i.due_on <= q.to)
      return { kind: 'due', paise: items.reduce((s, i) => s + (i.amount_paise ?? 0), 0), count: items.length, items }
    }
    case 'owed': {
      const all = await books.balances()
      const net = new Map<string, number>()  // one line per person: lent 2000 and borrowed 3000 is "you owe 1000"
      for (const [a, p] of Object.entries(all)) {
        if (!a.startsWith('asset:receivable:') && !a.startsWith('liability:payable:')) continue
        const name = a.slice(a.indexOf(':', a.indexOf(':') + 1) + 1)
        net.set(name, (net.get(name) ?? 0) + p)
      }
      const people = [...net].filter(([, p]) => p !== 0)
        .sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]) || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
      const to_get = people.filter(([, p]) => p > 0).reduce((s, [, p]) => s + p, 0)
      const to_give = -people.filter(([, p]) => p < 0).reduce((s, [, p]) => s + p, 0)
      if (q.person) {
        const acc = personAccounts(books.core, q.person, today)
        return { kind: 'owed', paise: (all[acc.receivable] ?? 0) + (all[acc.payable] ?? 0), to_get, to_give, people }
      }
      return { kind: 'owed', to_get, to_give, people }
    }
    case 'afford': {
      const [plans, cards, balances] = await Promise.all([books.plans({ open: true }), books.cards(), books.balances()])
      const safe = safeToSpend(balances, upcoming(plans, cards, balances, today), today)
      const amount = q.amount_paise ?? 0
      return { kind: 'afford', ok: amount <= safe.paise, safe_paise: safe.paise, amount }
    }
  }
}
