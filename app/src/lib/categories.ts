/* The categories. The built-in ones have the same ids in the C++ core and on the server; your own are "e:<id>"
 * (spending) or "i:<id>" (income), where <id> is the row's id in your categories table, so the kind is in the id.
 * A row for a built-in (builtin set) renames or hides it. Two levels: a top category and the ones under it,
 * Food › Zomato, Swiggy; questions and insights about Food count everything under it. */
import type { Books } from '../data/books'
import { uuid } from './ids'

export interface Category { id: string; en: string; hi: string; icon: string; income: boolean }

export const CATEGORIES: Category[] = [
  { id: 'food', en: 'Food', hi: 'खाना', icon: '🍽️', income: false },
  { id: 'groceries', en: 'Groceries', hi: 'राशन', icon: '🛒', income: false },
  { id: 'travel', en: 'Travel', hi: 'सफ़र', icon: '🚕', income: false },
  { id: 'fuel', en: 'Fuel', hi: 'पेट्रोल', icon: '⛽', income: false },
  { id: 'shopping', en: 'Shopping', hi: 'ख़रीदारी', icon: '🛍️', income: false },
  { id: 'bills', en: 'Bills', hi: 'बिल', icon: '💡', income: false },
  { id: 'rent', en: 'Rent', hi: 'किराया', icon: '🏠', income: false },
  { id: 'health', en: 'Health', hi: 'सेहत', icon: '💊', income: false },
  { id: 'entertainment', en: 'Fun', hi: 'मनोरंजन', icon: '🎬', income: false },
  { id: 'education', en: 'Education', hi: 'पढ़ाई', icon: '📚', income: false },
  { id: 'personal_care', en: 'Personal care', hi: 'देखभाल', icon: '💇', income: false },
  { id: 'gifts', en: 'Gifts', hi: 'तोहफ़े', icon: '🎁', income: false },
  { id: 'emi', en: 'EMI', hi: 'EMI', icon: '🏦', income: false },
  { id: 'insurance', en: 'Insurance', hi: 'बीमा', icon: '🛡️', income: false },
  { id: 'investment', en: 'Investment', hi: 'निवेश', icon: '📈', income: false },
  { id: 'other', en: 'Other', hi: 'अन्य', icon: '•', income: false },
  { id: 'salary', en: 'Salary', hi: 'तनख़्वाह', icon: '💼', income: true },
  { id: 'refund', en: 'Refund', hi: 'रिफ़ंड', icon: '↩️', income: true },
  { id: 'cashback', en: 'Cashback', hi: 'कैशबैक', icon: '🎉', income: true },
  { id: 'interest', en: 'Interest', hi: 'ब्याज', icon: '💰', income: true },
  { id: 'income_other', en: 'Other income', hi: 'अन्य आमदनी', icon: '➕', income: true },
]

export const BY_ID: Record<string, Category> = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]))

/** One row of your categories table (data/books.ts reads them). */
export interface CategoryRow {
  id: string; kind: 'expense' | 'income'; builtin: string | null; name: string; icon: string; parent: string | null
  words: string[]; hidden: boolean; deleted: boolean
}

/** A category as the screens show it. */
export interface Choice { id: string; name: string; icon: string; income: boolean; builtin: boolean; hidden: boolean; row?: CategoryRow }

/** What entries call a row: the built-in's id, or e:/i: and the row id. */
export function categoryId(r: Pick<CategoryRow, 'id' | 'kind' | 'builtin'>): string {
  return r.builtin ?? `${r.kind === 'income' ? 'i' : 'e'}:${r.id}`
}

/** The one row that changes a built-in (server/app/store.py has the same): its place in the list, so two
 * phones renaming Food edit the same row. Built-ins are only ever added at the end. */
export function builtinRowId(builtin: string): string {
  const i = CATEGORIES.findIndex((c) => c.id === builtin) + 1
  return `b0000000-0000-4000-8000-${String(i).padStart(12, '0')}`
}

const OWN = /^[ei]:[A-Za-z0-9_-]{1,64}$/

/** Is this a category id, and does it earn? The core's rule (lexicon.cpp). null: not a category. */
export function categoryIncome(id: string | null | undefined): boolean | null {
  if (!id) return null
  if (BY_ID[id]) return BY_ID[id].income
  return OWN.test(id) ? id[0] === 'i' : null
}

/** Never more than two levels, so a loop or a long chain in synced data can't hang anything. */
const MAX_DEPTH = 4

/** Your categories, built from your rows: names, icons, what is under what. Deleted rows stay known, so old
 * entries keep their names and still count under their parent. */
export class CategoryBook {
  private readonly byId = new Map<string, CategoryRow>()

  constructor(readonly rows: CategoryRow[] = []) {
    for (const r of rows) this.byId.set(categoryId(r), r)
  }

  row(id: string | null | undefined): CategoryRow | undefined {
    return id ? this.byId.get(id) : undefined
  }

  label(id: string | null | undefined, lang: 'en' | 'hi'): string {
    if (!id) return ''
    const r = this.byId.get(id)
    if (r?.name) return r.name
    return BY_ID[id]?.[lang] ?? (OWN.test(id) ? (lang === 'hi' ? 'आपकी श्रेणी' : 'Your category') : id)
  }

  icon(id: string | null | undefined): string {
    if (!id) return '•'
    return this.byId.get(id)?.icon || BY_ID[id]?.icon || (this.parentOf(id) ? this.icon(this.parentOf(id)) : '•')
  }

  /** Hidden by you, or under a hidden category. The parser's pick of one is dropped, so you choose. */
  hidden(id: string | null | undefined): boolean {
    let cur = id
    for (let i = 0; cur && i < MAX_DEPTH; i++) {
      if (this.byId.get(cur)?.hidden) return true
      cur = this.parentOf(cur)
    }
    return false
  }

  parentOf(id: string): string | null {
    return this.byId.get(id)?.parent ?? null
  }

  /** Each sub-category → its parent, for SQL rollups (deleted ones too: their old entries still count). */
  tree(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [id, r] of this.byId) if (r.parent) out[id] = r.parent
    return out
  }

  /** The top category above this one (itself if it is one). */
  top(id: string): string {
    let cur = id
    for (let i = 0; i < MAX_DEPTH && this.parentOf(cur); i++) cur = this.parentOf(cur)!
    return cur
  }

  private choice(id: string): Choice {
    const r = this.byId.get(id)
    return { id, name: '', icon: this.icon(id), income: categoryIncome(id) ?? false, builtin: Boolean(BY_ID[id]),
      hidden: Boolean(r?.hidden), row: r }
  }

  /** Top categories of one kind: the built-ins in their order, then yours by name. Hidden ones only if asked. */
  tops(income: boolean, lang: 'en' | 'hi', withHidden = false): Choice[] {
    const builtins = CATEGORIES.filter((c) => c.income === income).map((c) => c.id)
    const own = this.rows.filter((r) => !r.builtin && !r.deleted && !r.parent && (r.kind === 'income') === income)
      .map(categoryId).sort((a, b) => this.label(a, lang).localeCompare(this.label(b, lang)))
    return [...builtins, ...own].map((id) => ({ ...this.choice(id), name: this.label(id, lang) }))
      .filter((c) => withHidden || !c.hidden)
  }

  /** The live categories under this one, by name. */
  under(id: string, lang: 'en' | 'hi', withHidden = false): Choice[] {
    return this.rows.filter((r) => !r.deleted && r.parent === id && (withHidden || !r.hidden)).map(categoryId)
      .map((c) => ({ ...this.choice(c), name: this.label(c, lang) })).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Words you gave your categories (hidden and deleted ones give none): the parser picks them first. */
  words(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const r of this.rows) {
      if (r.deleted || this.hidden(categoryId(r))) continue
      for (const w of r.words) out[w] = categoryId(r)
    }
    return out
  }
}

/** A category and everything under it: Food is food, Zomato and Swiggy. tree: child → parent. */
export function family(id: string, tree: Record<string, string>): string[] {
  const out = [id]
  const todo = [id]
  while (todo.length) {
    const parent = todo.pop()!
    for (const [child, p] of Object.entries(tree)) {
      if (p === parent && !out.includes(child)) {
        out.push(child)
        todo.push(child)
      }
    }
  }
  return out.sort()
}

/** Totals per top category: Zomato's money counts under Food. Biggest first, ties by id (the server's order). */
export function rollUp(top: [string, number][], tree: Record<string, string>): [string, number][] {
  const sums = new Map<string, number>()
  for (const [c, paise] of top) {
    let root = c
    for (let i = 0; i < MAX_DEPTH && tree[root]; i++) root = tree[root]
    sums.set(root, (sums.get(root) ?? 0) + paise)
  }
  return [...sums].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
}

// ---- changing them (the screens call these)

export type CategoryValues = Pick<CategoryRow, 'kind' | 'builtin' | 'name' | 'icon' | 'parent' | 'words' | 'hidden'>

/** "Zomato, zomato  order" → ['zomato', 'zomato order']: lower case, single spaces, no repeats, at most 30. */
export function wordsFrom(text: string): string[] {
  const all = text.split(',').map((w) => w.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean).map((w) => w.slice(0, 40))
  return [...new Set(all)].slice(0, 30)
}

/** A new category's first word is its name, when that is short enough to be something you'd type. */
export function firstWords(name: string): string[] {
  const w = name.trim().toLowerCase().replace(/\s+/g, ' ')
  return w && w.length <= 40 && w.split(' ').length <= 3 ? [w] : []
}

/** A word belongs to one category. Giving it to `owner` takes it away from your other categories and from the
 * words you taught, so the newest choice is the one the parser follows. */
export async function releaseWords(books: Books, words: string[], owner: string): Promise<void> {
  if (!words.length) return
  for (const r of books.cats.rows) {
    if (r.deleted || categoryId(r) === owner || !r.words.some((w) => words.includes(w))) continue
    await books.write('categories', r.id, { words: r.words.filter((w) => !words.includes(w)) })
  }
  for (const w of await books.words()) if (words.includes(w.word) && w.category !== owner) await books.remove('words', w.id)
}

/** Saves a category (a built-in's row has a fixed id); returns the id entries use. */
export async function saveCategory(books: Books, rowId: string | null, v: CategoryValues): Promise<string> {
  const id = rowId ?? (v.builtin ? builtinRowId(v.builtin) : uuid())
  await books.write('categories', id, {
    kind: v.kind, builtin: v.builtin, name: v.name.trim().slice(0, 40), icon: v.icon.trim().slice(0, 16), parent: v.parent,
    words: v.words, hidden: v.hidden,
  })
  const cid = categoryId({ id, kind: v.kind, builtin: v.builtin })
  await releaseWords(books, v.words, cid)
  return cid
}

/** Deletes one of your categories and the ones under it. Old entries keep the names. */
export async function deleteCategory(books: Books, row: CategoryRow): Promise<void> {
  const cid = categoryId(row)
  for (const r of books.cats.rows) if (!r.deleted && r.parent === cid) await books.remove('categories', r.id)
  await books.remove('categories', row.id)
}

// ---- the screens' copy (store.ts keeps it in step with the books)

let current = new CategoryBook()

export function setCategoryBook(book: CategoryBook): void {
  current = book
}

export function categoryBook(): CategoryBook {
  return current
}

export function categoryLabel(id: string | null | undefined, lang: 'en' | 'hi'): string {
  return current.label(id, lang)
}

export function categoryIcon(id: string | null | undefined): string {
  return current.icon(id)
}
