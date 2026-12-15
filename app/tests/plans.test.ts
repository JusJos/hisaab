import { describe, expect, it } from 'vitest'
import { settle, safeToSpend, upcoming } from '../src/lib/plans'
import { addMonths, nextDayOfMonth } from '../src/lib/dates'
import { memoryBooks } from './helpers'

const TODAY = '2026-12-15'

describe('timeline and safe to spend', () => {
  it('lists plans and card dues, oldest first, and counts what is due before the month ends', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('entries', { kind: 'income', amount_paise: 5_000_000, occurred_on: '2026-12-01', category: 'salary', person: null, from_account: null, to_account: 'bank', note: '', said: '' })
    const card = await books.create('cards', { name: 'Nimbus', aliases: [], bill_day: null, due_day: 20, limit_paise: null })
    await books.create('entries', { kind: 'expense', amount_paise: 300_000, occurred_on: '2026-12-10', category: 'shopping', person: null, from_account: `card:${card}`, to_account: null, note: '', said: '' })
    await books.create('plans', { kind: 'pay', title: 'Rent', category: 'rent', person: null, card_id: null, amount_paise: 2_000_000, due_on: '2026-12-28', repeat: 'monthly' })
    await books.create('plans', { kind: 'receive', title: '', category: null, person: 'Meher', card_id: null, amount_paise: 100_000, due_on: '2026-12-18', repeat: 'none' })
    await books.create('plans', { kind: 'pay', title: 'Insurance', category: 'insurance', person: null, card_id: null, amount_paise: 900_000, due_on: '2027-01-10', repeat: 'none' })
    const items = upcoming(await books.plans({ open: true }), await books.cards(), await books.balances(), TODAY)
    expect(items.map((i) => [i.title, i.due_on, i.amount_paise])).toEqual([
      ['Meher', '2026-12-18', 100_000], ['Nimbus', '2026-12-20', 300_000], ['Rent', '2026-12-28', 2_000_000], ['Insurance', '2027-01-10', 900_000],
    ])
    const safe = safeToSpend(await books.balances(), items, TODAY)
    expect(safe.liquid).toBe(5_000_000)
    expect(safe.committed).toBe(2_300_000) // card + rent; January's insurance and money to receive don't count
    expect(safe.paise).toBe(2_700_000)
    expect(safe.days).toBe(17)
  })

  it('settling a card bill pays the card off; a monthly plan moves to next month; undo puts it all back', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    const card = await books.create('cards', { name: 'Nimbus', aliases: [], bill_day: null, due_day: 20, limit_paise: null })
    await books.create('entries', { kind: 'expense', amount_paise: 300_000, occurred_on: '2026-12-10', category: 'shopping', person: null, from_account: `card:${card}`, to_account: null, note: '', said: '' })
    const rent = await books.create('plans', { kind: 'pay', title: 'Rent', category: 'rent', person: null, card_id: null, amount_paise: 2_000_000, due_on: '2026-12-28', repeat: 'monthly' })
    let items = upcoming(await books.plans({ open: true }), await books.cards(), await books.balances(), TODAY)
    await settle(books, items.find((i) => i.card)!, 300_000, TODAY)
    expect((await books.balances())[`liability:card:${card}`]).toBeUndefined()
    const undo = await settle(books, items.find((i) => i.title === 'Rent')!, 2_000_000, TODAY)
    expect((await books.plans({ open: true })).find((p) => p.id === rent)?.due_on).toBe('2027-01-28')
    expect((await books.balances())['expense:rent']).toBe(2_000_000)
    await undo()
    expect((await books.plans({ open: true })).find((p) => p.id === rent)?.due_on).toBe('2026-12-28')
    expect((await books.balances())['expense:rent']).toBeUndefined()
    items = upcoming(await books.plans({ open: true }), await books.cards(), await books.balances(), TODAY)
    expect(items.map((i) => i.title)).toEqual(['Rent'])
  })

  it('money owed by a friend you lent to is collected, not counted as income', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('entries', { kind: 'lend', amount_paise: 400_000, occurred_on: '2026-12-01', category: null, person: 'Rohan', from_account: 'bank', to_account: null, note: '', said: '' })
    await books.create('plans', { kind: 'receive', title: '', category: null, person: 'Rohan', card_id: null, amount_paise: 400_000, due_on: '2026-12-20', repeat: 'none' })
    const [item] = upcoming(await books.plans({ open: true }), await books.cards(), await books.balances(), TODAY)
    await settle(books, item, 400_000, TODAY)
    const b = await books.balances()
    expect(Object.keys(b).filter((a) => a.includes('rohan'))).toEqual([])
    expect(b['income:income_other']).toBeUndefined()
    expect(await books.plans({ open: true })).toEqual([])
  })

  it('month arithmetic clamps to short months', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(nextDayOfMonth('2026-12-20', 5)).toBe('2027-01-05')
    expect(nextDayOfMonth('2027-02-10', 31)).toBe('2027-02-28')
  })
})
