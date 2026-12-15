/* The phone's books: every read the screens make, and every write, which goes to SQLite and to the outbox in one
 * transaction. The sync engine later sends the outbox to the server and merges what comes back, with the same
 * per-group rule the server uses (lib/merge.ts), so phone and server converge to the same rows. */
import { CoreError, type Core, type ParseContext } from '../core/hisaab'
import { CategoryBook, family, type CategoryRow } from '../lib/categories'
import { Hlc } from '../lib/hlc'
import { ENTITIES, columns, groupOf, merge, type Clock, type EntityName, type Row } from '../lib/merge'
import { today } from '../lib/dates'
import { uuid } from '../lib/ids'
import type { Param, SqlDb, Stmt } from './sql'
import { SCHEMA, SCHEMA_VERSION } from './schema'

const JSON_COLS: Partial<Record<EntityName, string[]>> = { cards: ['aliases'], categories: ['words'] }

export interface Op { op: string; entity: EntityName; id: string; values: Record<string, unknown>; stamps: Clock }
export type RemoteRow = Record<string, unknown> & { id: string; clock: Clock; created_at?: string }
export interface OpResult { op: string; ok: boolean; entity: EntityName; id: string; error?: string; row?: RemoteRow | null }
export interface SyncReply { results: OpResult[]; changes: Partial<Record<EntityName, RemoteRow[]>>; cursor: number; more: boolean }

export class InvalidEntry extends Error {}

type State = { row: Row; clock: Clock }

export interface Entry {
  id: string; kind: string; amount_paise: number; occurred_on: string; category: string | null; note: string
  person: string | null; from_account: string | null; to_account: string | null; said: string; created_at: string
}
export interface Card { id: string; name: string; aliases: string[]; bill_day: number | null; due_day: number | null; limit_paise: number | null }
export interface Word { id: string; word: string; category: string }
export interface Plan {
  id: string; kind: 'pay' | 'receive'; title: string; category: string | null; person: string | null; card_id: string | null
  amount_paise: number | null; due_on: string; repeat: 'none' | 'monthly'; done_on: string | null; entry_id: string | null
}

function toSql(entity: EntityName, column: string, v: unknown): Param {
  if (JSON_COLS[entity]?.includes(column)) return JSON.stringify(v ?? [])
  if (typeof v === 'boolean') return v ? 1 : 0
  if (v === undefined) return null
  return v as Param
}

function fromSql(entity: EntityName, r: Record<string, unknown>): State {
  const row = { ...r } as Row
  for (const c of JSON_COLS[entity] ?? []) row[c] = JSON.parse((r[c] as string) || '[]')
  row.deleted = Boolean(r.deleted)
  if (entity === 'categories') row.hidden = Boolean(r.hidden)
  const clock = JSON.parse((r.clock as string) || '{}') as Clock
  delete row.clock
  return { row, clock }
}

/** A device's node name in clock stamps: its id without dashes. */
export function nodeOf(deviceId: string): string {
  return deviceId.replace(/-/g, '')
}

export class Books {
  version = 0
  /** Your categories, re-read before the screens hear of any change. */
  cats = new CategoryBook()
  private readonly listeners = new Set<() => void>()

  private constructor(readonly db: SqlDb, readonly core: Core, private clock: Hlc, private metaCache: Record<string, string>,
    private readonly now: () => number) {}

  /** now: the wall clock for stamps (tests give each simulated phone its own, wrong, clock). */
  static async open(db: SqlDb, core: Core, now: () => number = Date.now): Promise<Books> {
    const [{ user_version }] = await db.query<{ user_version: number }>('PRAGMA user_version')
    if (user_version < SCHEMA_VERSION) await db.batch([{ sql: SCHEMA }, { sql: `PRAGMA user_version = ${SCHEMA_VERSION}` }])
    const rows = await db.query<{ key: string; value: string }>('SELECT key, value FROM meta')
    const meta = Object.fromEntries(rows.map((r) => [r.key, r.value]))
    const books = new Books(db, core, new Hlc(meta.device_id ? nodeOf(meta.device_id) : 'local', now, meta.clock), meta, now)
    await books.loadCategories()
    return books
  }

  // ---- change notification: screens re-read when the books change

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private async changed(): Promise<void> {
    await this.loadCategories()
    this.version++
    for (const fn of this.listeners) fn()
  }

  // ---- who this database belongs to

  meta(key: string): string | undefined {
    return this.metaCache[key]
  }

  private metaStmt(key: string, value: string): Stmt {
    this.metaCache[key] = value
    return { sql: 'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', params: [key, value] }
  }

  /** After sign in. Another account's data is wiped first; the same account keeps its data and pending changes. */
  async start(userId: string, deviceId: string): Promise<void> {
    const same = this.metaCache.user_id === userId
    const stmts = same ? [] : this.wipeStmts()
    if (!same) this.metaCache = {}
    this.clock = new Hlc(nodeOf(deviceId), this.now, same ? this.metaCache.clock : undefined)
    stmts.push(this.metaStmt('user_id', userId), this.metaStmt('device_id', deviceId))
    if (!same) stmts.push(this.metaStmt('cursor', '0'))
    await this.db.batch(stmts)
    await this.changed()
  }

  async wipe(): Promise<void> {
    await this.db.batch(this.wipeStmts())
    this.metaCache = {}
    await this.changed()
  }

  private wipeStmts(): Stmt[] {
    return ['postings', 'entries', 'cards', 'words', 'plans', 'categories', 'outbox', 'meta'].map((t) => ({ sql: `DELETE FROM ${t}` }))
  }

  // ---- writes

  /** Changes a row here and queues the change for the server. Touched groups are completed from the stored row,
   * because a group is always written whole. Throws InvalidEntry if the result is not a valid entry. */
  async write(entity: EntityName, id: string, values: Record<string, unknown>): Promise<Row> {
    const e = ENTITIES[entity]
    const current = await this.load(entity, id)
    const full: Record<string, unknown> = {}
    for (const c of Object.keys(values)) {
      for (const col of e.groups[groupOf(e, c)]) full[col] = col in values ? values[col] : current?.row[col] ?? null
    }
    const stamp = this.clock.tick()
    const stamps: Clock = {}
    for (const c of Object.keys(full)) stamps[groupOf(e, c)] = stamp
    const { row, clock, changed } = merge(e, current, full, stamps)
    if (!changed) return row
    row.id = id
    const stmts = this.saveStmts(entity, row, clock, true)
    stmts.push({
      sql: 'INSERT INTO outbox (op, entity, row_id, vals, stamps) VALUES (?, ?, ?, ?, ?)',
      params: [uuid(), entity, id, JSON.stringify(full), JSON.stringify(stamps)],
    })
    stmts.push(this.metaStmt('clock', this.clock.last))
    await this.db.batch(stmts)
    await this.changed()
    return row
  }

  async create(entity: EntityName, values: Record<string, unknown>): Promise<string> {
    const id = uuid()
    await this.write(entity, id, values)
    return id
  }

  async remove(entity: EntityName, id: string): Promise<void> {
    await this.write(entity, id, { deleted: true })
  }

  /** Brings back a deleted row (undo). */
  async restore(entity: EntityName, id: string): Promise<void> {
    await this.write(entity, id, { deleted: false })
  }

  private async load(entity: EntityName, id: string, overlay?: Map<string, State | null>): Promise<State | null> {
    const key = `${entity}:${id}`
    if (overlay?.has(key)) return overlay.get(key)!
    const [r] = await this.db.query<Record<string, unknown>>(`SELECT * FROM ${entity} WHERE id = ?`, [id])
    return r ? fromSql(entity, r) : null
  }

  private postingsOf(row: Row) {
    return this.core.postings({
      kind: row.kind as string, amount_paise: row.amount_paise as number, date: row.occurred_on as string,
      category: row.category as string | null, person: (row.person as string | null) ?? '',
      from: row.from_account as string | null, to: row.to_account as string | null,
    })
  }

  private saveStmts(entity: EntityName, row: Row, clock: Clock, strict: boolean): Stmt[] {
    const cols = columns(ENTITIES[entity])
    const names = ['id', ...cols, 'clock']
    const params: Param[] = [row.id, ...cols.map((c) => toSql(entity, c, row[c])), JSON.stringify(clock)]
    if (entity === 'entries') {
      names.push('created_at')
      params.push((row.created_at as string) ?? new Date().toISOString())
    }
    const update = [...cols, 'clock'].map((c) => `${c} = excluded.${c}`).join(', ')
    const stmts: Stmt[] = [{
      sql: `INSERT INTO ${entity} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})
            ON CONFLICT (id) DO UPDATE SET ${update}`,
      params,
    }]
    if (entity === 'entries') {
      stmts.push({ sql: 'DELETE FROM postings WHERE entry_id = ?', params: [row.id] })
      if (!row.deleted) {
        let ps: { account: string; paise: number }[] = []
        try {
          ps = this.postingsOf(row)
        } catch (e) {
          if (strict && e instanceof CoreError) throw new InvalidEntry(e.message)
          // a row from the server that this (older) app can't read: keep it, leave it out of balances
        }
        for (const p of ps) {
          stmts.push({ sql: 'INSERT INTO postings (entry_id, account, paise, occurred_on) VALUES (?, ?, ?, ?)', params: [row.id, p.account, p.paise, row.occurred_on as string] })
        }
      }
    }
    return stmts
  }

  // ---- sync (used by sync/engine.ts)

  async pending(limit = 200): Promise<Op[]> {
    const rows = await this.db.query<{ op: string; entity: EntityName; row_id: string; vals: string; stamps: string }>(
      'SELECT op, entity, row_id, vals, stamps FROM outbox ORDER BY n LIMIT ?', [limit])
    return rows.map((r) => ({ op: r.op, entity: r.entity, id: r.row_id, values: JSON.parse(r.vals), stamps: JSON.parse(r.stamps) }))
  }

  async pendingCount(): Promise<number> {
    const [r] = await this.db.query<{ n: number }>('SELECT count(*) AS n FROM outbox')
    return r.n
  }

  get cursor(): number {
    return Number(this.metaCache.cursor ?? 0)
  }

  /** Applies a sync reply in one transaction: confirmed ops leave the outbox, rows the server refused are reset to
   * the server's version (plus any later local changes), and every changed row is merged in. */
  async acknowledge(reply: SyncReply): Promise<void> {
    const overlay = new Map<string, State | null>()
    const stmts: Stmt[] = []
    const done = new Set(reply.results.map((r) => r.op))
    if (done.size) stmts.push({ sql: `DELETE FROM outbox WHERE op IN (${[...done].map(() => '?').join(', ')})`, params: [...done] })
    for (const r of reply.results) {
      if (!r.ok) stmts.push(...(await this.resetStmts(r.entity, r.id, r.row ?? null, done, overlay)))
    }
    for (const [entity, rows] of Object.entries(reply.changes) as [EntityName, RemoteRow[]][]) {
      for (const r of rows) stmts.push(...(await this.remoteStmts(entity, r, overlay)))
    }
    stmts.push(this.metaStmt('cursor', String(reply.cursor)), this.metaStmt('clock', this.clock.last))
    await this.db.batch(stmts)
    await this.changed()
  }

  private async remoteStmts(entity: EntityName, r: RemoteRow, overlay: Map<string, State | null>): Promise<Stmt[]> {
    const e = ENTITIES[entity]
    const values: Record<string, unknown> = {}
    for (const [g, cols] of Object.entries(e.groups)) if (r.clock[g]) for (const c of cols) values[c] = r[c]
    for (const s of Object.values(r.clock)) this.clock.observe(s)
    const current = await this.load(entity, r.id, overlay)
    const { row, clock, changed } = merge(e, current, values, r.clock)
    if (!changed) return []
    row.id = r.id
    if (!current && r.created_at) row.created_at = r.created_at
    overlay.set(`${entity}:${r.id}`, { row, clock })
    return this.saveStmts(entity, row, clock, false)
  }

  private async resetStmts(entity: EntityName, id: string, server: RemoteRow | null, done: Set<string>,
    overlay: Map<string, State | null>): Promise<Stmt[]> {
    const e = ENTITIES[entity]
    let state: State | null = null
    if (server) {
      const row = { ...server } as unknown as Row
      delete row.clock
      state = { row, clock: server.clock }
    }
    const later = (await this.pending(10_000)).filter((o) => o.entity === entity && o.id === id && !done.has(o.op))
    for (const o of later) {
      const m = merge(e, state, o.values, o.stamps)
      state = { row: { ...m.row, id }, clock: m.clock }
    }
    overlay.set(`${entity}:${id}`, state)
    if (!state) {
      return [{ sql: 'DELETE FROM postings WHERE entry_id = ?', params: [id] }, { sql: `DELETE FROM ${entity} WHERE id = ?`, params: [id] }]
    }
    state.row.id = id
    return this.saveStmts(entity, state.row, state.clock, false)
  }

  // ---- reads

  /** category: that category and everything under it (Food: Zomato and Swiggy too). */
  async entries(opts: { limit?: number; from?: string; to?: string; category?: string; account?: string; person?: string } = {}): Promise<Entry[]> {
    const where = ['deleted = 0']
    const params: Param[] = []
    if (opts.from) where.push('occurred_on >= ?'), params.push(opts.from)
    if (opts.to) where.push('occurred_on <= ?'), params.push(opts.to)
    if (opts.category) {
      const all = family(opts.category, this.cats.tree())
      where.push(`category IN (${all.map(() => '?').join(', ')})`)
      params.push(...all)
    }
    if (opts.person) where.push('lower(person) = lower(?)'), params.push(opts.person)
    if (opts.account) where.push('id IN (SELECT entry_id FROM postings WHERE account = ?)'), params.push(opts.account)
    params.push(opts.limit ?? 100)
    return this.db.query<Entry>(
      `SELECT * FROM entries WHERE ${where.join(' AND ')} ORDER BY occurred_on DESC, created_at DESC LIMIT ?`, params)
  }

  async entry(id: string): Promise<Entry | null> {
    const [r] = await this.db.query<Entry>('SELECT * FROM entries WHERE id = ?', [id])
    return r ?? null
  }

  /** Every account's balance: asset:bank, liability:card:<id>, asset:receivable:<person>, expense:food... */
  async balances(upTo?: string): Promise<Record<string, number>> {
    const rows = await this.db.query<{ account: string; paise: number }>(
      `SELECT account, sum(paise) AS paise FROM postings ${upTo ? 'WHERE occurred_on <= ?' : ''}
       GROUP BY account HAVING sum(paise) <> 0`, upTo ? [upTo] : [])
    return Object.fromEntries(rows.map((r) => [r.account, r.paise]))
  }

  /** Totals per account in a date range, for accounts starting with prefix (e.g. 'expense:'). */
  async totals(prefix: string, from: string, to: string): Promise<Record<string, number>> {
    const rows = await this.db.query<{ account: string; paise: number }>(
      `SELECT account, sum(paise) AS paise FROM postings WHERE account LIKE ? AND occurred_on BETWEEN ? AND ?
       GROUP BY account`, [prefix + '%', from, to])
    return Object.fromEntries(rows.map((r) => [r.account, r.paise]))
  }

  async cards(): Promise<Card[]> {
    const rows = await this.db.query<Record<string, unknown>>('SELECT * FROM cards WHERE deleted = 0 ORDER BY name')
    return rows.map((r) => fromSql('cards', r).row as unknown as Card)
  }

  async words(): Promise<Word[]> {
    return this.db.query<Word>('SELECT id, word, category FROM words WHERE deleted = 0 ORDER BY word')
  }

  /** Every category row, deleted ones too (old entries keep their names). */
  async categories(): Promise<CategoryRow[]> {
    const rows = await this.db.query<Record<string, unknown>>('SELECT * FROM categories')
    return rows.map((r) => fromSql('categories', r).row as unknown as CategoryRow)
  }

  async loadCategories(): Promise<void> {
    this.cats = new CategoryBook(await this.categories())
  }

  async plans(opts: { open?: boolean } = {}): Promise<Plan[]> {
    return this.db.query<Plan>(
      `SELECT * FROM plans WHERE deleted = 0 ${opts.open ? 'AND done_on IS NULL' : ''} ORDER BY due_on, title`)
  }

  async people(): Promise<string[]> {
    const rows = await this.db.query<{ person: string }>(
      `SELECT person FROM (SELECT person, occurred_on AS d FROM entries WHERE person IS NOT NULL AND deleted = 0
                           UNION ALL SELECT person, due_on AS d FROM plans WHERE person IS NOT NULL AND deleted = 0)
       GROUP BY lower(person) ORDER BY max(d) DESC LIMIT 100`)
    return rows.map((r) => r.person)
  }

  /** What the parser should know about this person: their cards, the people they mention, the words they taught
   * and the words of their categories (those win: you gave them on purpose). */
  async parseContext(): Promise<ParseContext> {
    const [cards, people, words] = await Promise.all([this.cards(), this.people(), this.words()])
    return {
      today: today(),
      cards: cards.map((c) => ({ id: c.id, name: c.name, aliases: c.aliases })),
      people,
      words: { ...Object.fromEntries(words.map((w) => [w.word, w.category])), ...this.cats.words() },
    }
  }
}
