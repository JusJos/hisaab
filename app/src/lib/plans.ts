/* The timeline: plans (bills, rent, money owed either way) and card dues, and what is safe to spend once
 * they are paid. Everything here is computed from the books, never estimated. */
import type { Core } from '../core/hisaab'
import type { Books, Card, Plan } from '../data/books'
import { addDays, addMonths, daysBetween, monthEnd, nextDayOfMonth } from './dates'

export interface Upcoming {
  key: string
  kind: 'pay' | 'receive'
  title: string
  amount_paise: number | null
  due_on: string
  overdue: boolean
  plan?: Plan
  card?: Card
  person?: string | null
}

export function cardAccount(id: string): string {
  return `liability:card:${id}`
}

/** How much is owed on a card right now (positive), from its postings. */
export function cardOwed(balances: Record<string, number>, cardId: string): number {
  return Math.max(0, -(balances[cardAccount(cardId)] ?? 0))
}

/** The ledger account for a person (the core decides how names are written, so ask it). */
export function personAccounts(core: Core, person: string, today: string): { receivable: string; payable: string } {
  const lend = core.postings({ kind: 'lend', amount_paise: 1, date: today, person, from: 'bank' })
  const borrow = core.postings({ kind: 'borrow', amount_paise: 1, date: today, person, to: 'bank' })
  return {
    receivable: lend.find((p) => p.account.startsWith('asset:receivable:'))!.account,
    payable: borrow.find((p) => p.account.startsWith('liability:payable:'))!.account,
  }
}

export function upcoming(plans: Plan[], cards: Card[], balances: Record<string, number>, today: string, horizonDays = 60): Upcoming[] {
  const until = addDays(today, horizonDays)
  const items: Upcoming[] = []
  const planned = new Set<string>()
  for (const p of plans) {
    if (p.done_on || p.due_on > until) continue
    if (p.card_id) planned.add(p.card_id)
    const card = p.card_id ? cards.find((c) => c.id === p.card_id) : undefined
    items.push({
      key: `plan:${p.id}`, kind: p.kind, title: p.title || card?.name || p.person || '', amount_paise: p.amount_paise,
      due_on: p.due_on, overdue: p.due_on < today, plan: p, card, person: p.person,
    })
  }
  for (const c of cards) {
    const owed = cardOwed(balances, c.id)
    if (!c.due_day || owed <= 0 || planned.has(c.id)) continue
    items.push({ key: `card:${c.id}`, kind: 'pay', title: c.name, amount_paise: owed, due_on: nextDayOfMonth(today, c.due_day), overdue: false, card: c })
  }
  return items.sort((a, b) => a.due_on.localeCompare(b.due_on) || a.title.localeCompare(b.title))
}

export interface SafeToSpend { paise: number; perDay: number; until: string; liquid: number; committed: number; days: number }

/** Money in bank and cash, minus everything due to be paid before the month ends. Expected income is not
 * counted: if the salary is late, the number was still safe. */
export function safeToSpend(balances: Record<string, number>, items: Upcoming[], today: string): SafeToSpend {
  const until = monthEnd(today)
  const liquid = Object.entries(balances)
    .filter(([a]) => a === 'asset:bank' || a.startsWith('asset:bank:') || a === 'asset:cash')
    .reduce((s, [, p]) => s + p, 0)
  const committed = items.filter((i) => i.kind === 'pay' && i.due_on <= until && i.amount_paise)
    .reduce((s, i) => s + (i.amount_paise ?? 0), 0)
  const days = daysBetween(today, until) + 1
  const paise = liquid - committed
  return { paise, perDay: Math.max(0, Math.floor(paise / days / 100) * 100), until, liquid, committed, days }
}

/** The entry that settles an item: a card bill is a transfer from the bank to the card, money owed to someone
 * is paying back a loan if there was one (else a payment), money owed to you is collecting a loan or income. */
export function settlement(core: Core, item: Upcoming, amount: number, balances: Record<string, number>, today: string): Record<string, unknown> {
  const base = { amount_paise: amount, occurred_on: today, note: item.title.slice(0, 200), said: '' }
  if (item.kind === 'pay' && item.card) {
    return { ...base, kind: 'transfer', category: null, person: null, from_account: 'bank', to_account: `card:${item.card.id}` }
  }
  if (item.person) {
    const acc = personAccounts(core, item.person, today)
    if (item.kind === 'pay') {
      return (balances[acc.payable] ?? 0) < 0
        ? { ...base, kind: 'repay', category: null, person: item.person, from_account: 'bank', to_account: null }
        : { ...base, kind: 'expense', category: item.plan?.category ?? 'other', person: item.person, from_account: 'bank', to_account: null }
    }
    return (balances[acc.receivable] ?? 0) > 0
      ? { ...base, kind: 'collect', category: null, person: item.person, from_account: null, to_account: 'bank' }
      : { ...base, kind: 'income', category: 'income_other', person: item.person, from_account: null, to_account: 'bank' }
  }
  return item.kind === 'pay'
    ? { ...base, kind: 'expense', category: item.plan?.category ?? 'bills', person: null, from_account: 'bank', to_account: null }
    : { ...base, kind: 'income', category: item.plan?.category ?? 'income_other', person: null, from_account: null, to_account: 'bank' }
}

/** Marks an item done: records the entry, and moves a monthly plan to next month or closes a one-off.
 * Returns a function that undoes both. */
export async function settle(books: Books, item: Upcoming, amount: number, today: string): Promise<() => Promise<void>> {
  const balances = await books.balances()
  const entryId = await books.create('entries', settlement(books.core, item, amount, balances, today))
  const plan = item.plan
  if (plan) {
    if (plan.repeat === 'monthly') {
      await books.write('plans', plan.id, { due_on: addMonths(plan.due_on, 1), repeat: 'monthly' })
    } else {
      await books.write('plans', plan.id, { done_on: today, entry_id: entryId })
    }
  }
  return async () => {
    await books.remove('entries', entryId)
    if (plan) await books.write('plans', plan.id, plan.repeat === 'monthly' ? { due_on: plan.due_on, repeat: 'monthly' } : { done_on: null, entry_id: null })
  }
}
