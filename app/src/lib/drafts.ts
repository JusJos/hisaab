/* What a parsed sentence becomes: an entry (it happened), a plan (it will happen: a bill, money owed), or a
 * question. The parser says what was read; this decides what to save, and lists what is still missing so the
 * preview can ask for it instead of guessing. */
import type { Parsed } from '../core/hisaab'

export type EntryKind = 'expense' | 'income' | 'transfer' | 'lend' | 'borrow' | 'repay' | 'collect'

export interface EntryDraft {
  mode: 'entry'
  kind: EntryKind
  amount_paise: number | null
  amount_ambiguous: boolean
  category: string | null
  category_source: string
  occurred_on: string
  from_account: string | null
  to_account: string | null
  person: string | null
  note: string
  said: string
  /** Other kinds this could be, offered as a switch ("paid Rohan": a payment, a loan, or paying back). */
  alternatives: EntryKind[]
}

export interface PlanDraft {
  mode: 'plan'
  kind: 'pay' | 'receive'
  amount_paise: number | null
  title: string
  category: string | null
  person: string | null
  card_id: string | null
  due_on: string
  date_said: boolean
}

export interface QuestionDraft { mode: 'question'; said: string }
export interface NoneDraft { mode: 'none' }
export type Draft = EntryDraft | PlanDraft | QuestionDraft | NoneDraft

/** Where the money came from or went, as the ledger names it. UPI is paid from the bank. */
export function accountOf(p: Parsed): string | null {
  const a = p.account
  if (!a) return null
  if (a.kind === 'cash') return 'cash'
  if (a.kind === 'card') return a.card_id ? `card:${a.card_id}` : 'card'
  return 'bank'
}

export function toDraft(p: Parsed, said: string): Draft {
  const base = {
    amount_paise: p.amount_paise, amount_ambiguous: p.amount_ambiguous, category: p.category,
    category_source: p.category_source, occurred_on: p.date, person: p.person, note: p.note, said,
  }
  const acc = accountOf(p)
  const entry = (kind: EntryKind, over: Partial<EntryDraft> = {}): EntryDraft => ({
    mode: 'entry', kind, ...base, from_account: null, to_account: null, alternatives: [], ...over,
  })
  const plan = (kind: 'pay' | 'receive', over: Partial<PlanDraft> = {}): PlanDraft => ({
    mode: 'plan', kind, amount_paise: p.amount_paise, title: p.note, category: null, person: p.person,
    card_id: p.account?.card_id ?? null, due_on: p.date, date_said: p.date_said, ...over,
  })

  switch (p.intent) {
    case 'question':
      return { mode: 'question', said }
    case 'unknown':
      return { mode: 'none' }
    case 'expense':
      if (p.future) return plan('pay', { category: p.category })
      return entry('expense', { from_account: acc ?? 'bank' })
    case 'income':
      if (p.future) return plan('receive', { category: p.category })
      return entry('income', { category: p.category ?? 'income_other', to_account: acc && acc !== 'cash' ? 'bank' : acc ?? 'bank' })
    case 'withdraw':
      return entry('transfer', { category: null, from_account: 'bank', to_account: 'cash' })
    case 'bill_paid':
      return entry('transfer', { category: null, from_account: 'bank', to_account: acc?.startsWith('card') ? acc : 'card' })
    case 'bill_due': {
      const card = p.account?.kind === 'card'
      const hint = p.account?.hint ? p.account.hint[0].toUpperCase() + p.account.hint.slice(1) : ''
      const title = p.note || (card && !p.account?.card_id ? (hint ? `${hint} card` : 'Card bill') : card ? '' : 'Bill')
      return plan('pay', { category: card ? null : 'bills', title })
    }
    case 'owe':
      return plan('pay', { category: null, title: '' })
    case 'owed':
      return plan('receive', { category: null, title: '' })
    case 'lend':
    case 'repay':
      return entry(p.intent, { category: null, from_account: acc ?? 'bank' })
    case 'borrow':
    case 'collect':
      return entry(p.intent, { category: null, to_account: acc === 'cash' ? 'cash' : 'bank' })
    case 'pay_to':
      if (p.future) return plan('pay', { category: null, title: '' })
      return entry('expense', { category: p.category ?? 'other', from_account: acc ?? 'bank', alternatives: ['lend', 'repay'] })
    case 'receive_from':
      if (p.future) return plan('receive', { category: null, title: '' })
      return entry('income', { category: p.category ?? 'income_other', to_account: acc === 'cash' ? 'cash' : 'bank', alternatives: ['borrow', 'collect'] })
  }
}

/** Switches an entry draft to another kind, keeping what makes sense. */
export function withKind(d: EntryDraft, kind: EntryKind): EntryDraft {
  const out = d.kind === 'expense' || d.kind === 'lend' || d.kind === 'repay' ? d.from_account : d.to_account
  const money = out ?? 'bank'
  switch (kind) {
    case 'expense':
      return { ...d, kind, category: d.category && d.kind === 'expense' ? d.category : 'other', from_account: money, to_account: null }
    case 'income':
      return { ...d, kind, category: d.category && d.kind === 'income' ? d.category : 'income_other', to_account: money.startsWith('card') ? 'bank' : money, from_account: null }
    case 'lend':
    case 'repay':
      return { ...d, kind, category: null, from_account: money, to_account: null }
    case 'borrow':
    case 'collect':
      return { ...d, kind, category: null, to_account: money.startsWith('card') ? 'bank' : money, from_account: null }
    case 'transfer':
      return { ...d, kind, category: null, from_account: 'bank', to_account: 'cash' }
  }
}

/** What is still needed before it can be saved. */
export function missing(d: Draft): Array<'amount' | 'category' | 'person' | 'date'> {
  const out: Array<'amount' | 'category' | 'person' | 'date'> = []
  if (d.mode === 'entry') {
    if (!d.amount_paise) out.push('amount')
    if ((d.kind === 'expense' || d.kind === 'income') && !d.category) out.push('category')
    if (['lend', 'borrow', 'repay', 'collect'].includes(d.kind) && !d.person) out.push('person')
  } else if (d.mode === 'plan') {
    if (!d.date_said) out.push('date')
    if (!d.title && !d.person && !d.card_id) out.push('person')
  }
  return out
}

/** The row to save for an entry draft. */
export function entryValues(d: EntryDraft): Record<string, unknown> {
  return {
    kind: d.kind, amount_paise: d.amount_paise, occurred_on: d.occurred_on, category: d.category,
    person: d.person, from_account: d.from_account, to_account: d.to_account, note: d.note.slice(0, 200),
    said: d.said.slice(0, 2000),
  }
}

export function planValues(d: PlanDraft, repeat: 'none' | 'monthly' = 'none'): Record<string, unknown> {
  return {
    kind: d.kind, title: d.title.slice(0, 80), category: d.category, person: d.person, card_id: d.card_id,
    amount_paise: d.amount_paise, due_on: d.due_on, repeat,
  }
}
