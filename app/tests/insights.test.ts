import { describe, expect, it } from 'vitest'
import { insights, period } from '../src/lib/insights'
import { niceMax } from '../src/ui/charts'
import { memoryBooks } from './helpers'

const TODAY = '2026-12-15'

function spend(amount: number, on: string, category: string, note = '', from = 'bank') {
  return { kind: 'expense', amount_paise: amount, occurred_on: on, category, person: null, from_account: from, to_account: null, note, said: '' }
}

describe('insights', () => {
  it('periods: this month so far vs the same days of last month; last month; three months', () => {
    expect(period('month', TODAY)).toMatchObject({ from: '2026-12-01', to: '2026-12-15', before: { from: '2026-11-01', to: '2026-11-15' } })
    expect(period('last', TODAY)).toMatchObject({ from: '2026-11-01', to: '2026-11-30', before: { from: '2026-10-01', to: '2026-10-31' } })
    expect(period('3m', TODAY)).toMatchObject({ from: '2026-10-01', to: TODAY, before: { from: '2026-07-01', to: '2026-09-30' } })
    // 31 March: the same days of February stop at its end
    expect(period('month', '2027-03-31').before).toEqual({ from: '2027-02-01', to: '2027-02-28' })
  })

  it('adds up the postings: categories, days, weekdays, notes, accounts, months', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('entries', { kind: 'income', amount_paise: 5_000_000, occurred_on: '2026-12-01', category: 'salary', person: null, from_account: null, to_account: 'bank', note: '', said: '' })
    await books.create('entries', spend(2_000, '2026-12-14', 'food', 'chai', 'cash')) // Monday
    await books.create('entries', spend(2_000, '2026-12-07', 'food', 'Chai', 'cash')) // Monday
    await books.create('entries', spend(25_000, '2026-12-14', 'travel', 'rapido'))
    await books.create('entries', spend(50_000, '2026-12-03', 'fuel', 'petrol'))
    await books.create('entries', spend(10_000, '2026-11-10', 'food', 'lunch'))
    await books.create('entries', spend(99_000, '2026-11-20', 'shopping')) // after the 15th: not in "the same days"
    const gone = await books.create('entries', spend(70_000, '2026-12-05', 'shopping'))
    await books.remove('entries', gone)

    const d = await insights(books, period('month', TODAY), TODAY)
    expect(d.spent).toBe(79_000)
    expect(d.earned).toBe(5_000_000)
    expect(d.before).toBe(10_000)
    expect(d.count).toBe(4)
    expect(d.categories).toEqual([
      { category: 'fuel', paise: 50_000, count: 1 }, { category: 'travel', paise: 25_000, count: 1 }, { category: 'food', paise: 4_000, count: 2 },
    ])
    expect(d.bucket).toBe('day')
    expect(d.buckets).toHaveLength(15)
    expect(d.buckets.find((b) => b.from === '2026-12-14')?.paise).toBe(27_000)
    expect(d.weekdays[0]).toBe(Math.round((2_000 + 27_000) / 2)) // two Mondays so far
    expect(d.notes).toEqual([{ note: 'chai', category: 'food', paise: 4_000, count: 2 }])
    expect(d.accounts).toEqual([['bank', 75_000], ['cash', 4_000]])
    expect(d.months.map((m) => m.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(d.months.at(-1)).toEqual({ month: '2026-12', spent: 79_000, earned: 5_000_000 })
    expect(d.months.at(-2)?.spent).toBe(109_000)

    const three = await insights(books, period('3m', TODAY), TODAY)
    expect(three.bucket).toBe('week')
    expect(three.buckets.reduce((s, b) => s + b.paise, 0)).toBe(three.spent)
    expect(three.buckets.slice(1).every((b) => new Date(b.from + 'T00:00').getDay() === 1)).toBe(true) // weeks start on Monday
  })

  it('rounds the chart scale up to 1, 2, 2.5 or 5', () => {
    expect([niceMax(0), niceMax(79_000), niceMax(1_200), niceMax(240_000), niceMax(10_000)]).toEqual([100, 100_000, 2_000, 250_000, 10_000])
  })
})
