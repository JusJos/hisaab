import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Books } from '../src/data/books'
import { run } from '../src/lib/ask'
import { memoryBooks } from './helpers'

const shared = JSON.parse(readFileSync(new URL('../../shared/ask-cases.json', import.meta.url), 'utf8'))
let books: Books
let ctx: Parameters<Books['core']['ask']>[1]

beforeAll(async () => {
  books = await memoryBooks()
  await books.start('u1', 'd1')
  for (const c of shared.cards) await books.write('cards', c.id, { name: c.name, aliases: c.aliases, bill_day: c.bill_day, due_day: c.due_day, limit_paise: c.limit_paise })
  for (const { id, ...c } of shared.categories) await books.write('categories', id, { builtin: null, icon: '', hidden: false, ...c })
  for (const e of shared.entries) {
    await books.create('entries', { category: null, person: null, from_account: null, to_account: null, note: '', said: '', ...e })
  }
  for (const p of shared.plans) await books.create('plans', { category: null, person: null, card_id: null, ...p })
  ctx = { ...(await books.parseContext()), today: shared.today }
})

describe('questions answered on the phone (shared/ask-cases.json)', () => {
  for (const c of shared.cases) {
    it(c.text, async () => {
      const q = books.core.ask(c.text, ctx)
      for (const [k, v] of Object.entries(c.query)) {
        expect(k === 'account' ? q.account?.kind : (q as unknown as Record<string, unknown>)[k], k).toEqual(v)
      }
      const r = (await run(books, q, shared.today)) as unknown as Record<string, unknown>
      for (const [k, v] of Object.entries(c.result)) expect(r[k], k).toEqual(v)
    })
  }
})
