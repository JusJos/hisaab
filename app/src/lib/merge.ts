/* What syncs, and the one rule for merging it (server/app/store.py has the same; shared/merge-cases.json tests
 * both). Fields that only make sense together form a group with one clock; a group is taken whole when its
 * stamp is newer than the stored one, else ignored. Replays change nothing, so sending a change twice is safe. */
import { ZERO } from './hlc'

export type EntityName = 'entries' | 'cards' | 'words' | 'plans' | 'categories'
export type Row = Record<string, unknown> & { id: string; deleted: boolean }
export type Clock = Record<string, string>

export interface Entity {
  name: EntityName
  groups: Record<string, readonly string[]>
  defaults: Record<string, unknown>
}

export const ENTITIES: Record<EntityName, Entity> = {
  entries: {
    name: 'entries',
    groups: {
      what: ['kind', 'category', 'person', 'from_account', 'to_account'],
      amount: ['amount_paise'],
      date: ['occurred_on'],
      note: ['note'],
      said: ['said'],
      deleted: ['deleted'],
    },
    defaults: { note: '', said: '' },
  },
  cards: {
    name: 'cards',
    groups: { name: ['name'], aliases: ['aliases'], days: ['bill_day', 'due_day'], limit: ['limit_paise'], deleted: ['deleted'] },
    defaults: { aliases: [] },
  },
  words: {
    name: 'words',
    groups: { word: ['word'], category: ['category'], deleted: ['deleted'] },
    defaults: {},
  },
  plans: {
    name: 'plans',
    groups: {
      what: ['kind', 'title', 'category', 'person', 'card_id'],
      amount: ['amount_paise'],
      due: ['due_on', 'repeat'],
      done: ['done_on', 'entry_id'],
      deleted: ['deleted'],
    },
    defaults: { title: '', repeat: 'none' },
  },
  categories: {
    name: 'categories',
    groups: { what: ['kind', 'builtin'], name: ['name'], icon: ['icon'], parent: ['parent'], words: ['words'], hidden: ['hidden'], deleted: ['deleted'] },
    defaults: { name: '', icon: '', words: [], hidden: false },
  },
}

export function columns(e: Entity): string[] {
  return Object.values(e.groups).flat()
}

export function groupOf(e: Entity, column: string): string {
  for (const [g, cols] of Object.entries(e.groups)) if (cols.includes(column)) return g
  throw new Error(`unknown field ${column}`)
}

export function merge(e: Entity, current: { row: Row; clock: Clock } | null, values: Record<string, unknown>,
  stamps: Clock): { row: Row; clock: Clock; changed: boolean } {
  const row = (current ? { ...current.row } : { deleted: false, ...structuredClone(e.defaults) }) as Row
  const clock: Clock = current ? { ...current.clock } : {}
  let changed = false
  for (const [g, cols] of Object.entries(e.groups)) {
    if (!cols.some((c) => c in values) || stamps[g] <= (clock[g] ?? ZERO)) continue
    for (const c of cols) row[c] = c in values ? values[c] : structuredClone(e.defaults[c] ?? null)
    row.deleted = Boolean(row.deleted)
    clock[g] = stamps[g]
    changed = true
  }
  return { row, clock, changed }
}
