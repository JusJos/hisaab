/* App-wide state: who is signed in, language, sync status, the toast. The books themselves live in SQLite;
 * screens read them through useLive, which re-runs a query whenever the books change. */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { api, ApiError, type Me } from './api'
import { core } from './core/hisaab'
import { Books } from './data/books'
import { WorkerDb } from './data/workerDb'
import { DEMO, DEMO_ME, seedDemo } from './demo'
import { setCategoryBook } from './lib/categories'
import { translate, type Key, type Lang } from './lib/i18n'
import { SyncEngine, type SyncState } from './sync/engine'

export interface Toast { id: number; text: string; action?: { label: string; run: () => void } }

export interface AppState {
  phase: 'loading' | 'signed-out' | 'ready' | 'failed'
  error?: string
  lang: Lang
  me: Me | null
  sync: SyncState
  toast: Toast | null
  persistent: boolean
}

class Store {
  state: AppState = {
    phase: 'loading', lang: (localStorage.getItem('hisaab.lang') as Lang) || 'en', me: null,
    sync: { status: 'idle', pending: 0, lastSynced: null }, toast: null, persistent: true,
  }
  private readonly listeners = new Set<() => void>()

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}

export const store = new Store()

export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.state))
}

export function useT(): (key: Key, vars?: Record<string, string | number>) => string {
  const lang = useApp((s) => s.lang)
  return (key, vars) => translate(lang, key, vars)
}

export function setLang(lang: Lang): void {
  localStorage.setItem('hisaab.lang', lang)
  document.documentElement.lang = lang
  store.set({ lang })
}

let toastId = 0
export function toast(text: string, action?: Toast['action'], ms = 4000): void {
  const id = ++toastId
  store.set({ toast: { id, text, action } })
  setTimeout(() => store.state.toast?.id === id && store.set({ toast: null }), ms)
}

// ---- the books and the sync engine (one of each)

let books: Books | null = null
let engine: SyncEngine | null = null
let detach: (() => void) | null = null

export function getBooks(): Books {
  if (!books) throw new Error('books not open')
  return books
}

export function getEngine(): SyncEngine | null {
  return engine
}

/** Re-runs a query against the books whenever they change. */
export function useLive<T>(query: (b: Books) => Promise<T>, deps: unknown[] = []): T | undefined {
  const b = getBooks()
  const version = useSyncExternalStore((fn) => b.subscribe(fn), () => b.version)
  const [value, setValue] = useState<T>()
  useEffect(() => {
    let live = true
    query(b).then((v) => live && setValue(() => v), (e) => console.error(e))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ...deps])
  return value
}

function startSync(): void {
  detach?.()
  engine = new SyncEngine(getBooks(), api)
  engine.subscribe((sync) => store.set({ sync }))
  detach = engine.attach()
  engine.subscribe((s) => {
    if (s.status === 'signed-out') store.set({ phase: 'signed-out' })
  })
}

/** Opens the database and the core, then shows the app at once if someone was signed in (it works offline). */
export async function boot(): Promise<void> {
  try {
    const [db, c] = await Promise.all([WorkerDb.open(), core()])
    const opened = await Books.open(db, c)
    books = opened
    setCategoryBook(opened.cats)  // first, so every screen sees the new names when it re-reads
    opened.subscribe(() => setCategoryBook(opened.cats))
    store.set({ persistent: db.persistent })
    if (DEMO) {
      await seedDemo(opened)
      store.set({ phase: 'ready', me: DEMO_ME })
      return
    }
    const cached = books.meta('me')
    if (books.meta('user_id') && cached) {
      const me = JSON.parse(cached) as Me
      store.set({ phase: 'ready', me })
      startSync()
      void refreshMe()
    } else {
      store.set({ phase: 'signed-out' })
    }
  } catch (e) {
    console.error(e)
    store.set({ phase: 'failed', error: String((e as Error)?.message ?? e) })
  }
}

export async function refreshMe(): Promise<void> {
  try {
    const me = await api.get<Me>('/api/me')
    await getBooks().db.batch([{ sql: "INSERT INTO meta (key, value) VALUES ('me', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params: [JSON.stringify(me)] }])
    store.set({ me })
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) store.set({ phase: 'signed-out' })
  }
}

export async function signedIn(userId: string, deviceId: string): Promise<void> {
  const b = getBooks()
  await b.start(userId, deviceId)
  const me = await api.get<Me>('/api/me')
  await b.db.batch([{ sql: "INSERT INTO meta (key, value) VALUES ('me', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", params: [JSON.stringify(me)] }])
  if (me.lang !== store.state.lang && !localStorage.getItem('hisaab.lang')) setLang(me.lang)
  store.set({ phase: 'ready', me })
  startSync()
}

export async function signOut(): Promise<void> {
  try {
    await api.post('/api/auth/sign-out')
  } catch {
    /* offline: the session expires on its own; the data here is wiped either way */
  }
  detach?.()
  detach = null
  engine = null
  await getBooks().wipe()
  store.set({ phase: 'signed-out', me: null })
}
