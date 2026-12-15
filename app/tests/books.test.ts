import { describe, expect, it } from 'vitest'
import { InvalidEntry } from '../src/data/books'
import { memoryBooks } from './helpers'

const chai = { kind: 'expense', amount_paise: 2000, occurred_on: '2026-12-15', category: 'food', person: null,
  from_account: 'bank', to_account: null, note: 'chai', said: 'chai 20' }

describe('the phone books', () => {
  it('saves an entry with its postings and queues it for the server', async () => {
    const books = await memoryBooks()
    await books.start('u1', '11111111-2222-3333-4444-555555555555')
    const id = await books.create('entries', chai)
    expect(await books.balances()).toEqual({ 'asset:bank': -2000, 'expense:food': 2000 })
    const [op] = await books.pending()
    expect(op.entity).toBe('entries')
    expect(op.id).toBe(id)
    expect(Object.keys(op.stamps).sort()).toEqual(['amount', 'date', 'note', 'said', 'what'])
    expect(op.stamps.what.endsWith('-11111111222233334444555555555555')).toBe(true)
  })

  it('refuses an entry that makes no sense, and writes nothing', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await expect(books.create('entries', { ...chai, kind: 'income' })).rejects.toBeInstanceOf(InvalidEntry)
    expect(await books.pendingCount()).toBe(0)
    expect(await books.entries()).toEqual([])
  })

  it('completes a touched group from the stored row', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    const id = await books.create('entries', { ...chai, from_account: 'cash' })
    await books.write('entries', id, { category: 'groceries' })
    const e = await books.entry(id)
    expect([e?.category, e?.from_account, e?.kind]).toEqual(['groceries', 'cash', 'expense'])
    const ops = await books.pending()
    expect(ops[1].values).toEqual({ kind: 'expense', category: 'groceries', person: null, from_account: 'cash', to_account: null })
  })

  it('delete and undo', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    const id = await books.create('entries', chai)
    await books.remove('entries', id)
    expect(await books.balances()).toEqual({})
    expect(await books.entries()).toEqual([])
    await books.restore('entries', id)
    expect(await books.balances()).toEqual({ 'asset:bank': -2000, 'expense:food': 2000 })
  })

  it("signing in as someone else wipes the last person's data", async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('entries', chai)
    await books.start('u1', 'd2')
    expect(await books.entries()).toHaveLength(1)
    await books.start('u2', 'd3')
    expect(await books.entries()).toHaveLength(0)
    expect(await books.pendingCount()).toBe(0)
  })

  it('merges rows from the server and resets refused ones', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    const id = await books.create('entries', chai)
    const [op] = await books.pending()
    // the server refused it and has no such row: the local row goes away
    await books.acknowledge({ results: [{ op: op.op, ok: false, entity: 'entries', id, error: 'invalid_entry', row: null }], changes: {}, cursor: 0, more: false })
    expect(await books.entries()).toEqual([])
    expect(await books.pendingCount()).toBe(0)
    // another device's entry arrives
    const clock = { what: '0009999999999999-0000-x', amount: '0009999999999999-0000-x', date: '0009999999999999-0000-x' }
    await books.acknowledge({ results: [], changes: { entries: [{ ...chai, id: 'e2', amount_paise: 5000, deleted: false, clock, created_at: '2026-12-15T10:00:00Z' }] }, cursor: 7, more: false })
    expect(books.cursor).toBe(7)
    expect(await books.balances()).toEqual({ 'asset:bank': -5000, 'expense:food': 5000 })
    // a later local write is stamped after what was seen
    await books.write('entries', 'e2', { amount_paise: 6000 })
    expect((await books.pending())[0].stamps.amount > clock.amount).toBe(true)
  })

  it('parses with what it knows about you', async () => {
    const books = await memoryBooks()
    await books.start('u1', 'd1')
    await books.create('cards', { name: 'Nimbus Card', aliases: ['nimbus'], bill_day: null, due_day: 5, limit_paise: null })
    await books.create('words', { word: 'bhaiya ki dukaan', category: 'groceries', deleted: false })
    const ctx = await books.parseContext()
    const [bill] = books.core.parse('nimbus card ka 30k bill', ctx)
    expect(bill.intent).toBe('bill_due')
    expect(bill.account?.card_id).toBe(ctx.cards?.[0].id)
    const [shop] = books.core.parse('bhaiya ki dukaan 300', ctx)
    expect([shop.category, shop.category_source]).toEqual(['groceries', 'yours'])
  })
})
