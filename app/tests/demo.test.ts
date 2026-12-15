import { describe, expect, it } from 'vitest'
import { run } from '../src/lib/ask'
import { personInsight } from '../src/lib/person'
import { SAMPLE, seedDemo } from '../src/demo'
import { today } from '../src/lib/dates'
import { memoryBooks } from './helpers'

describe('the portfolio demo', () => {
  it('saves every sample sentence, with your own categories and people', async () => {
    const books = await memoryBooks()
    expect(await seedDemo(books)).toEqual([])
    const entries = await books.entries({})
    expect(entries.length).toBeGreaterThanOrEqual(SAMPLE.length)  // a list ("chai 20 samosa 30") is two entries
    const zomato = books.cats.rows.find((r) => r.name === 'Zomato')!
    expect(zomato.parent).toBe('food')
    expect(entries.filter((e) => e.note?.toLowerCase().includes('zomato')).every((e) => e.category === `e:${zomato.id}`)).toBe(true)
    const rohan = await personInsight(books, 'Rohan', today())
    expect(rohan.balance).toBe(250000)  // lent 4000, got 1500 back
    expect(rohan.plans.map((p) => [p.kind, p.amount])).toEqual([['receive', 250000]])
    const owed = await run(books, books.core.ask('who owes me', { ...(await books.parseContext()), today: today() }), today())
    expect(owed).toMatchObject({ kind: 'owed', people: [['rohan', 250000], ['meher', -150000]] })
  })
})
