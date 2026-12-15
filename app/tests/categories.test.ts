import { describe, expect, it } from 'vitest'
import {
  builtinRowId, CategoryBook, categoryIncome, deleteCategory, family, firstWords, rollUp, saveCategory, wordsFrom,
  type CategoryRow,
} from '../src/lib/categories'
import { insights, period, rollUpRows } from '../src/lib/insights'
import { memoryBooks } from './helpers'

const row = (over: Partial<CategoryRow>): CategoryRow => ({
  id: 'z', kind: 'expense', builtin: null, name: '', icon: '', parent: null, words: [], hidden: false, deleted: false, ...over,
})

async function booksWithFood() {
  const books = await memoryBooks()
  await books.start('u1', 'd1')
  const zomato = await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Zomato', icon: '🛵', parent: 'food', words: ['zomato'], hidden: false })
  const swiggy = await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Swiggy', icon: '', parent: 'food', words: ['swiggy'], hidden: false })
  const cigs = await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Cigarettes', icon: '🚬', parent: null, words: firstWords('Cigarettes').concat('sutta'), hidden: false })
  return { books, zomato, swiggy, cigs }
}

describe('your categories', () => {
  it('ids: built-ins by name, yours e:/i: with the kind in the id, built-in rows fixed (as on the server)', () => {
    expect(categoryIncome('food')).toBe(false)
    expect(categoryIncome('salary')).toBe(true)
    expect(categoryIncome('e:abc-1')).toBe(false)
    expect(categoryIncome('i:abc_1')).toBe(true)
    expect(categoryIncome('x:abc')).toBeNull()
    expect(categoryIncome('e:has space')).toBeNull()
    expect(builtinRowId('food')).toBe('b0000000-0000-4000-8000-000000000001')
    expect(builtinRowId('income_other')).toBe('b0000000-0000-4000-8000-000000000021')
  })

  it('names, icons, two levels, hidden ones and their words', () => {
    const cats = new CategoryBook([
      row({ id: 'z1', name: 'Zomato', parent: 'food', words: ['zomato'] }),
      row({ id: 'c1', name: 'Cigarettes', icon: '🚬', words: ['sutta'], hidden: true }),
      row({ id: 'g1', name: 'Gone', parent: 'food', words: ['gone'], deleted: true }),
      row({ id: builtinRowId('food'), builtin: 'food', name: 'Khana' }),
    ])
    expect(cats.label('e:z1', 'en')).toBe('Zomato')
    expect(cats.label('food', 'en')).toBe('Khana')
    expect(cats.label('travel', 'hi')).toBe('सफ़र')
    expect(cats.label('e:unknown', 'en')).toBe('Your category') // not synced yet
    expect(cats.label('e:g1', 'en')).toBe('Gone') // deleted: old entries keep the name
    expect(cats.icon('e:z1')).toBe('🍽️') // none of its own: its parent's
    expect(cats.top('e:z1')).toBe('food')
    expect(cats.under('food', 'en').map((c) => c.id)).toEqual(['e:z1'])
    expect(cats.hidden('e:c1')).toBe(true)
    expect(cats.tops(false, 'en').map((c) => c.id)).not.toContain('e:c1')
    expect(cats.tops(false, 'en', true).map((c) => c.id)).toContain('e:c1')
    expect(cats.words()).toEqual({ zomato: 'e:z1' }) // hidden and deleted ones catch nothing
    expect(cats.tree()).toEqual({ 'e:z1': 'food', 'e:g1': 'food' })
  })

  it('a loop in synced data cannot hang anything', () => {
    const cats = new CategoryBook([row({ id: 'a', parent: 'e:b' }), row({ id: 'b', parent: 'e:a' })])
    expect(['e:a', 'e:b']).toContain(cats.top('e:a'))
    expect(cats.hidden('e:a')).toBe(false)
    expect(rollUp([['e:a', 5]], cats.tree())).toHaveLength(1)
  })

  it('family and roll-up: Food counts Zomato and Swiggy', () => {
    const tree = { 'e:z': 'food', 'e:s': 'food' }
    expect(family('food', tree)).toEqual(['e:s', 'e:z', 'food'])
    expect(family('e:z', tree)).toEqual(['e:z'])
    expect(rollUp([['rent', 1000], ['e:z', 450], ['e:s', 300], ['food', 20], ['travel', 770]], tree))
      .toEqual([['rent', 1000], ['food', 770], ['travel', 770]])
    const rows = rollUpRows([{ category: 'e:z', paise: 450, count: 2 }, { category: 'food', paise: 20, count: 1 },
      { category: 'rent', paise: 1000, count: 1 }], tree)
    expect(rows.map((r) => [r.category, r.paise, r.count])).toEqual([['rent', 1000, 1], ['food', 470, 3]])
    expect(rows[0].parts).toBeUndefined()
    expect(rows[1].parts!.map((p) => p.category)).toEqual(['e:z', 'food'])
  })

  it('words: typed text becomes clean words; a new category starts with its name', () => {
    expect(wordsFrom(' Zomato,zomato  ORDER, ,zomato')).toEqual(['zomato', 'zomato order'])
    expect(firstWords('Cigarettes')).toEqual(['cigarettes'])
    expect(firstWords('A very long category name here')).toEqual([])
  })

  it('the parser picks your categories by their words, and a long sentence splits into them', async () => {
    const { books, zomato, swiggy, cigs } = await booksWithFood()
    const ctx = await books.parseContext()
    expect(ctx.words).toMatchObject({ zomato, swiggy, cigarettes: cigs, sutta: cigs })
    const got = books.core.parse('zomato 450 aur swiggy 300 aur sutta 50', ctx)
    expect(got.map((p) => [p.category, p.amount_paise])).toEqual([[zomato, 45000], [swiggy, 30000], [cigs, 5000]])
  })

  it('insights and lists count sub-categories under Food', async () => {
    const { books, zomato, swiggy } = await booksWithFood()
    const today = '2026-12-15'
    for (const [category, paise] of [[zomato, 45000], [swiggy, 30000], ['food', 2000]] as const) {
      await books.create('entries', { kind: 'expense', category, amount_paise: paise, occurred_on: today, from_account: 'bank',
        to_account: null, person: null, note: '', said: '' })
    }
    const data = await insights(books, period('month', today), today)
    expect(data.categories.map((c) => [c.category, c.paise])).toEqual([['food', 77000]])
    expect(data.categories[0].parts!.map((p) => p.category)).toEqual([zomato, swiggy, 'food'])
    expect((await books.entries({ category: 'food' })).length).toBe(3)
    expect((await books.entries({ category: zomato })).length).toBe(1)
  })

  it('a word has one owner: giving it to another category takes it from the first and from taught words', async () => {
    const { books, zomato, cigs } = await booksWithFood()
    await books.create('words', { word: 'beedi', category: 'other', deleted: false })
    await saveCategory(books, books.cats.row(cigs)!.id, { ...books.cats.row(cigs)!, words: ['sutta', 'beedi', 'zomato'] })
    expect(books.cats.row(zomato)!.words).toEqual([])
    expect((await books.words()).map((w) => w.word)).toEqual([])
    expect((await books.parseContext()).words?.zomato).toBe(cigs)
  })

  it('a built-in is renamed or hidden through its one row; deleting yours takes the ones under it', async () => {
    const { books, zomato, swiggy } = await booksWithFood()
    await saveCategory(books, null, { kind: 'expense', builtin: 'insurance', name: '', icon: '', parent: null, words: [], hidden: true })
    await saveCategory(books, null, { kind: 'expense', builtin: 'insurance', name: 'Policy', icon: '', parent: null, words: [], hidden: true })
    expect(books.cats.rows.filter((r) => r.builtin === 'insurance').map((r) => r.id)).toEqual([builtinRowId('insurance')])
    expect(books.cats.hidden('insurance')).toBe(true)
    expect(books.cats.label('insurance', 'en')).toBe('Policy')

    const cafe = await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Cafe', icon: '', parent: null, words: [], hidden: false })
    await saveCategory(books, null, { kind: 'expense', builtin: null, name: 'Starbucks', icon: '', parent: cafe, words: [], hidden: false })
    await deleteCategory(books, books.cats.row(cafe)!)
    expect(books.cats.under(cafe, 'en')).toEqual([])
    expect(books.cats.tops(false, 'en').map((c) => c.id)).not.toContain(cafe)
    expect(books.cats.under('food', 'en').map((c) => c.id).sort()).toEqual([swiggy, zomato].sort())
  })
})
