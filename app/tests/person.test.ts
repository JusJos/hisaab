import { describe, expect, it } from 'vitest'
import { run } from '../src/lib/ask'
import { personInsight } from '../src/lib/person'
import { memoryBooks } from './helpers'

const entry = (kind: string, amount: number, date: string, person = 'Rohan') => ({
  kind, amount_paise: amount, occurred_on: date, person, category: null, note: '', said: '',
  from_account: ['lend', 'repay'].includes(kind) ? 'bank' : null, to_account: ['borrow', 'collect'].includes(kind) ? 'bank' : null,
})

describe('one person at a glance', () => {
  it('balance, both ways, the running balance, plans, and nobody else', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('entries', entry('lend', 200000, '2026-12-01'))
    await books.create('entries', entry('collect', 50000, '2026-12-05', 'rohan'))  // any spelling of the name
    await books.create('entries', entry('borrow', 300000, '2026-12-08'))
    await books.create('entries', entry('repay', 100000, '2026-12-12'))
    await books.create('entries', entry('lend', 99900, '2026-12-10', 'Meher'))
    await books.create('plans', { kind: 'pay', title: '', category: null, person: 'Rohan', card_id: null, amount_paise: 100000,
      due_on: '2026-12-20', repeat: 'none', done_on: null, entry_id: null })

    const r = await personInsight(books, 'Rohan', '2026-12-15')
    expect(r.events.map((e) => [e.kind, e.change, e.balance])).toEqual([
      ['lend', 200000, 200000], ['collect', -50000, 150000], ['borrow', -300000, -150000], ['repay', 100000, -50000]])
    expect(r.balance).toBe(-50000)  // you owe Rohan ₹500
    expect(r.gave).toBe(300000)     // lent 2000 + paid back 1000
    expect(r.got).toBe(350000)      // got back 500 + borrowed 3000
    expect(r.plans.map((p) => [p.kind, p.amount, p.due_on])).toEqual([['pay', 100000, '2026-12-20']])
    expect((await books.balances())['liability:payable:rohan'] + (await books.balances())['asset:receivable:rohan']).toBe(r.balance)
    // "who owes me": one line per person, netted
    const owed = await run(books, books.core.ask('who owes me money', { ...(await books.parseContext()), today: '2026-12-15' }), '2026-12-15')
    expect(owed).toMatchObject({ kind: 'owed', to_get: 99900, to_give: 50000, people: [['meher', 99900], ['rohan', -50000]] })
  })

  it('someone with no history is all square', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    const r = await personInsight(books, 'Kabir', '2026-12-15')
    expect([r.balance, r.gave, r.got, r.events.length, r.plans.length]).toEqual([0, 0, 0, 0, 0])
  })
})
