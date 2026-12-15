/* Everything between you and one person: who owes whom now, what went each way, what is planned, and how the
 * balance got here. Computed from the person's two ledger accounts (they owe you: asset:receivable:<name>; you
 * owe them: liability:payable:<name>), so it is the same number as everywhere else in the app. */
import type { Books } from '../data/books'
import { personAccounts } from './plans'

export interface PersonEvent {
  id: string
  date: string
  kind: 'lend' | 'borrow' | 'repay' | 'collect'
  amount: number   // paise, as entered
  change: number   // what it did to the balance (+ they owe you more, - you owe them more)
  balance: number  // the balance after it
  note: string
}

export interface PersonPlan { id: string; kind: 'pay' | 'receive'; due_on: string; amount: number | null; title: string }

export interface PersonInsight {
  person: string
  balance: number      // > 0: they owe you; < 0: you owe them
  gave: number         // went to them: lent, paid back
  got: number          // came from them: borrowed, got back
  events: PersonEvent[]  // oldest first
  plans: PersonPlan[]    // still to pay or receive, soonest first
}

export async function personInsight(books: Books, person: string, today: string): Promise<PersonInsight> {
  const acc = personAccounts(books.core, person, today)
  const rows = await books.db.query<{ id: string; date: string; kind: PersonEvent['kind']; amount: number; note: string; change: number }>(
    `SELECT e.id, e.occurred_on AS date, e.kind, e.amount_paise AS amount, e.note, sum(p.paise) AS change
     FROM entries e JOIN postings p ON p.entry_id = e.id AND p.account IN (?, ?)
     WHERE e.deleted = 0 GROUP BY e.id ORDER BY e.occurred_on, e.created_at`, [acc.receivable, acc.payable])
  let balance = 0
  const events = rows.map((r) => ({ ...r, balance: (balance += r.change) }))
  const plans = await books.db.query<PersonPlan>(
    `SELECT id, kind, due_on, amount_paise AS amount, title FROM plans
     WHERE deleted = 0 AND done_on IS NULL AND lower(person) = lower(?) ORDER BY due_on`, [person])
  const sum = (kinds: string[]) => events.filter((e) => kinds.includes(e.kind)).reduce((s, e) => s + e.amount, 0)
  return { person, balance, gave: sum(['lend', 'repay']), got: sum(['borrow', 'collect']), events, plans }
}
