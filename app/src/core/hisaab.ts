/* The C++ core, compiled to WebAssembly: the same parser and ledger the server runs, here on the phone, offline.
 * ~150 KB, loaded once; parsing a sentence takes microseconds, so the preview updates on every key press. */
import createHisaab from './wasm/hisaab.mjs'
import wasmUrl from './wasm/hisaab.wasm?url'

export type Intent =
  | 'expense' | 'income' | 'withdraw' | 'bill_due' | 'bill_paid' | 'owe' | 'owed' | 'lend' | 'borrow' | 'repay'
  | 'collect' | 'pay_to' | 'receive_from' | 'question' | 'unknown'

export interface Span { start: number; end: number; role: 'amount' | 'date' | 'category' | 'person' | 'account' }

export interface Parsed {
  intent: Intent
  amount_paise: number | null
  amount_ambiguous: boolean
  category: string | null
  category_source: '' | 'yours' | 'words' | 'spelling'
  category_alternatives: string[]
  note: string
  person: string | null
  account: { kind: string; card_id: string | null; hint: string } | null
  date: string
  date_said: boolean
  future: boolean
  missing: string[]
  spans: Span[]
}

export interface ParseContext {
  today: string
  cards?: { id: string; name: string; aliases: string[] }[]
  people?: string[]
  words?: Record<string, string>
}

export interface Query {
  kind: 'spent' | 'earned' | 'balance' | 'top' | 'compare' | 'average' | 'due' | 'owed' | 'afford' | 'list'
  from: string
  to: string
  period: string
  period_said: boolean
  compare_from: string | null
  compare_to: string | null
  category: string | null
  person: string | null
  account: { kind: string; card_id: string | null } | null
  amount_paise: number | null
}

export interface Posting { account: string; paise: number }

export interface CoreEntry {
  kind: string
  amount_paise: number
  date: string
  category?: string | null
  person?: string | null
  from?: string | null
  to?: string | null
}

export class CoreError extends Error {}

export class Core {
  private constructor(
    private readonly parseFn: (text: string, ctx: string) => string,
    private readonly postingsFn: (entry: string) => string,
    private readonly askFn: (text: string, ctx: string) => string,
    readonly version: string,
  ) {}

  static async load(): Promise<Core> {
    // in the browser the .wasm is a hashed build asset; under Node (tests) the module finds it next to itself
    const mod = await createHisaab(typeof window === 'undefined' && typeof self === 'undefined' ? {} : { locateFile: () => wasmUrl })
    const version = mod.cwrap('hx_version', 'string', [])() as string
    return new Core(mod.cwrap('hx_parse', 'string', ['string', 'string']),
      mod.cwrap('hx_postings', 'string', ['string']), mod.cwrap('hx_ask', 'string', ['string', 'string']), version)
  }

  parse(text: string, ctx: ParseContext): Parsed[] {
    const out = JSON.parse(this.parseFn(text, JSON.stringify(ctx)))
    if (out.error) throw new CoreError(out.error)
    return out.entries
  }

  /** Reads a question into an exact query (what, which days, which category/person/account). */
  ask(text: string, ctx: ParseContext): Query {
    const out = JSON.parse(this.askFn(text, JSON.stringify(ctx)))
    if (out.error) throw new CoreError(out.error)
    return out
  }

  /** Validates an entry and returns its double-entry postings (they always sum to zero). */
  postings(entry: CoreEntry): Posting[] {
    const out = JSON.parse(this.postingsFn(JSON.stringify(entry)))
    if (out.error) throw new CoreError(out.error)
    return out.postings
  }
}

let shared: Promise<Core> | null = null
export function core(): Promise<Core> {
  return (shared ??= Core.load())
}
