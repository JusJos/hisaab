import { beforeAll, describe, expect, it } from 'vitest'
import { Core } from '../src/core/hisaab'
import { missing, toDraft, withKind, type EntryDraft, type PlanDraft } from '../src/lib/drafts'

let core: Core
beforeAll(async () => {
  core = await Core.load()
})
const ctx = { today: '2026-12-15', cards: [{ id: 'c1', name: 'Nimbus Card', aliases: ['nimbus'] }], people: ['Rohan'] }
const draft = (text: string) => core.parse(text, ctx).map((p) => toDraft(p, text))

describe('what a sentence becomes', () => {
  it('the examples from the brief', () => {
    const [rapido] = draft('250 spen on rapido') as EntryDraft[]
    expect([rapido.mode, rapido.kind, rapido.amount_paise, rapido.category, rapido.from_account]).toEqual(['entry', 'expense', 25000, 'travel', 'bank'])
    const [chai] = draft('210 spent on chai') as EntryDraft[]
    expect([chai.amount_paise, chai.category]).toEqual([21000, 'food'])
    const [salary] = draft('received 50 k salary') as EntryDraft[]
    expect([salary.kind, salary.amount_paise, salary.category, salary.to_account]).toEqual(['income', 5_000_000, 'salary', 'bank'])
    const [bill] = draft('nimbus card ka 30k bill') as PlanDraft[]
    expect([bill.mode, bill.kind, bill.amount_paise, bill.card_id]).toEqual(['plan', 'pay', 3_000_000, 'c1'])
    expect(missing(bill)).toEqual(['date']) // the day it's due wasn't said: ask, don't guess
    const [owe] = draft('Rohan ko 4000 dene hain 20 ko') as PlanDraft[]
    expect([owe.mode, owe.kind, owe.person, owe.amount_paise, owe.due_on]).toEqual(['plan', 'pay', 'Rohan', 400000, '2026-12-20'])
    expect(missing(owe)).toEqual([])
  })

  it('an unknown card still makes a bill with a sensible title', () => {
    const [bill] = draft('x card ka 30k bill') as PlanDraft[]
    expect(bill.mode).toBe('plan')
    expect(bill.title).toBeTruthy()
    expect(bill.card_id).toBeNull()
  })

  it('cash, card and withdrawals land in the right accounts', () => {
    const [petrol] = draft('petrol 500 nimbus card se') as EntryDraft[]
    expect([petrol.category, petrol.from_account]).toEqual(['fuel', 'card:c1'])
    const [cash] = draft('chai 20 cash') as EntryDraft[]
    expect(cash.from_account).toBe('cash')
    const [atm] = draft('atm se 2000 nikale') as EntryDraft[]
    expect([atm.kind, atm.from_account, atm.to_account]).toEqual(['transfer', 'bank', 'cash'])
  })

  it('money to a person can be switched between payment, loan and paying back', () => {
    const [paid] = draft('Rohan ko 500 diye') as EntryDraft[]
    expect(paid.person).toBe('Rohan')
    if (paid.kind === 'expense') expect(paid.alternatives).toContain('lend')
    const lent = withKind({ ...paid, kind: 'expense', from_account: 'cash' }, 'lend')
    expect([lent.kind, lent.category, lent.from_account]).toEqual(['lend', null, 'cash'])
  })

  it('a question is not an entry', () => {
    expect(draft('is mahine kitna kharcha hua?')[0].mode).toBe('question')
  })

  it('several things in one line', () => {
    const ds = draft('kal petrol 500 aur chai 20') as EntryDraft[]
    expect(ds.map((d) => [d.category, d.amount_paise, d.occurred_on])).toEqual([['fuel', 50000, '2026-12-14'], ['food', 2000, '2026-12-14']])
  })

  it('what is missing is listed, not guessed', () => {
    const [d] = draft('rapido') as EntryDraft[]
    if (d.mode === 'entry') expect(missing(d)).toContain('amount')
  })
})
