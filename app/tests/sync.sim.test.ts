/* Offline sync, simulated: several phones of one person (each with its own wrong clock) make random changes,
 * go offline and online, lose replies, send requests twice, and sync in random order against the REAL server.
 * When everyone is back online, every phone must hold exactly the server's rows, every outbox must be empty,
 * and every set of books must balance to zero.
 *
 * Needs a running server with phone codes in test mode (HISAAB_SMS=test) and HISAAB_SIM_URL=http://127.0.0.1:8000
 * (skipped otherwise). One run signs in
 * 16 phones from one address, and the server allows 20 codes an hour per address: run it about once an hour. */
import { describe, expect, it } from 'vitest'
import { Api } from '../src/api'
import type { Books } from '../src/data/books'
import { SyncEngine } from '../src/sync/engine'
import { memoryBooks } from './helpers'

const URL_ = process.env.HISAAB_SIM_URL
const CATS = ['food', 'travel', 'groceries', 'fuel', 'shopping']

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function signIn(base: string): Promise<string> {
  const phone = '9' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0')
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hisaab-Client': 'sim' }, body: JSON.stringify(body) })
  const { test_code } = await (await post('/api/auth/code', { phone })).json()
  const r = await post('/api/auth/verify', { phone, code: test_code, device: 'simulator' })
  const cookie = r.headers.getSetCookie().find((c) => c.startsWith('hisaab_session='))!
  return cookie.split(';')[0].split('=')[1]
}

interface Phone { name: string; books: Books; engine: SyncEngine; online: boolean; net: Network }

/** A network that can be down, lose replies after the server acted, or deliver a request twice. */
class Network {
  online = true
  faulty = true
  constructor(private readonly random: () => number) {}
  fetch: typeof fetch = async (input, init) => {
    if (!this.online) throw new TypeError('offline')
    if (!this.faulty) return fetch(input, init)
    const r = this.random()
    if (r < 0.15) {
      await fetch(input, init) // the server applies it, the reply never arrives
      throw new TypeError('reply lost')
    }
    if (r < 0.25) await fetch(input, init) // sent twice
    return fetch(input, init)
  }
}

async function rows(books: Books, table: string) {
  const out = await books.db.query<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY id`)
  return out.map(({ created_at: _c, ...r }) => ({ ...r, clock: JSON.parse(r.clock as string) }))
}

async function simulate(seed: number, phones = 3, steps = 160) {
  const base = URL_!
  const token = await signIn(base)
  const random = rng(seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(random() * xs.length)]
  const userId = 'sim-user'
  const fleet: Phone[] = []
  for (let i = 0; i < phones; i++) {
    const skew = [0, -3_600_000, 90_000][i % 3] // one phone's clock is an hour slow, one 90 s fast
    const books = await memoryBooks(() => Date.now() + skew)
    await books.start(userId, `00000000-0000-4000-8000-00000000000${i}`)
    const net = new Network(random)
    const api = new Api(base, net.fetch, { Authorization: `Bearer ${token}` })
    fleet.push({ name: `phone${i}`, books, engine: new SyncEngine(books, api, random, false), online: true, net })
  }

  for (let step = 0; step < steps; step++) {
    const p = pick(fleet)
    const entries = await p.books.db.query<{ id: string; deleted: number }>('SELECT id, deleted FROM entries')
    const r = random()
    if (r < 0.3 || entries.length === 0) {
      await p.books.create('entries', {
        kind: 'expense', amount_paise: 100 * (1 + Math.floor(random() * 500)), occurred_on: '2026-12-15', category: pick(CATS),
        person: null, from_account: random() < 0.5 ? 'bank' : 'cash', to_account: null, note: `n${step}`, said: '',
      })
    } else if (r < 0.45) {
      await p.books.write('entries', pick(entries).id, { amount_paise: 100 * (1 + Math.floor(random() * 500)) })
    } else if (r < 0.55) {
      await p.books.write('entries', pick(entries).id, { note: `edited by ${p.name} at ${step}` })
    } else if (r < 0.62) {
      await p.books.write('entries', pick(entries).id, { kind: 'expense', category: pick(CATS), from_account: 'cash' })
    } else if (r < 0.68) {
      const e = pick(entries)
      await (e.deleted ? p.books.restore('entries', e.id) : p.books.remove('entries', e.id))
    } else if (r < 0.72) {
      await p.books.create('cards', { name: `Card ${step}`, aliases: [], bill_day: null, due_day: 1 + Math.floor(random() * 28), limit_paise: null })
    } else if (r < 0.82) {
      p.net.online = !p.net.online
    } else {
      await p.engine.sync()
    }
  }

  // everyone back online; sync until nothing moves (twice round, so each phone sees the others' last changes)
  for (const p of fleet) Object.assign(p.net, { online: true, faulty: false })
  for (let round = 0; round < 3; round++) for (const p of fleet) await p.engine.sync()
  return { fleet, token, base }
}

describe.skipIf(!URL_)('offline sync against the real server', () => {
  for (const [seed, phones, steps] of [[1, 3, 160], [2, 3, 160], [3, 3, 160], [42, 5, 400]]) {
    it(`seed ${seed}, ${phones} phones, ${steps} steps: every phone converges to the server`, async () => {
      const { fleet, token, base } = await simulate(seed, phones, steps)
      for (const p of fleet) expect(await p.books.pendingCount()).toBe(0)
      const [first, ...others] = fleet
      for (const table of ['entries', 'cards', 'postings']) {
        const want = table === 'postings'
          ? await first.books.db.query('SELECT entry_id, account, paise FROM postings ORDER BY entry_id, account')
          : await rows(first.books, table)
        for (const p of others) {
          const got = table === 'postings'
            ? await p.books.db.query('SELECT entry_id, account, paise FROM postings ORDER BY entry_id, account')
            : await rows(p.books, table)
          expect(got).toEqual(want)
        }
      }
      // the server's own balances are the phones' balances, and they all sum to zero
      const server = await (await fetch(`${base}/api/balances`, { headers: { Authorization: `Bearer ${token}` } })).json()
      expect(server.balanced).toBe(true)
      expect(await first.books.balances()).toEqual(server.accounts)
      const total = Object.values(await first.books.balances()).reduce((s, p) => s + p, 0)
      expect(total).toBe(0)
    }, 120_000)
  }

  it('two phones edit the same entry offline: different fields both survive, the same field goes to the later stamp', async () => {
    const { fleet } = await simulate(7, 2, 0)
    const [a, b] = fleet
    for (const p of fleet) p.net.faulty = false
    const id = await a.books.create('entries', { kind: 'expense', amount_paise: 2000, occurred_on: '2026-12-15', category: 'food', person: null, from_account: 'bank', to_account: null, note: 'chai', said: '' })
    await a.engine.sync()
    await b.engine.sync()
    // both offline now
    await a.books.write('entries', id, { amount_paise: 3000 })
    await b.books.write('entries', id, { note: 'masala chai' })
    await b.books.write('entries', id, { amount_paise: 2500 })
    const stampOf = async (p: Phone) => (await p.books.pending()).filter((o) => 'amount_paise' in o.values).at(-1)!.stamps.amount
    const later = (await stampOf(a)) > (await stampOf(b)) ? 3000 : 2500
    for (let i = 0; i < 2; i++) for (const p of fleet) await p.engine.sync()
    const { created_at: _a, ...ea } = (await a.books.entry(id))!
    const { created_at: _b, ...eb } = (await b.books.entry(id))! // created_at is local, for ordering only
    expect(ea).toEqual(eb)
    expect(ea?.note).toBe('masala chai')
    // the two amount edits were concurrent: the one with the later hybrid clock stamp wins, on every phone alike
    // (b's wall clock is an hour slow, but it has seen a's stamps, so its own are never far behind)
    expect(ea?.amount_paise).toBe(later)
  }, 60_000)
})
