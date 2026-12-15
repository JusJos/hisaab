/* SQLite in a Web Worker (the main thread never waits on disk). Storage: the OPFS "SAH pool" VFS, which needs no
 * special server headers and works in Safari 16.4+, Chrome and Firefox. If a browser can't provide it (private
 * mode, very old Safari, another tab holding the database), SQLite runs in memory and the app says so. */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { SqliteEngine, type Oo1Db, type Param, type Stmt } from './sql'

type Request = { id: number; type: 'query'; sql: string; params?: Param[] } | { id: number; type: 'batch'; stmts: Stmt[] }

const scope = self as unknown as {
  postMessage(message: unknown): void
  onmessage: ((ev: MessageEvent<Request>) => void) | null
}

const ready: Promise<{ engine: SqliteEngine; persistent: boolean }> = (async () => {
  const sqlite3 = await sqlite3InitModule()
  // the portfolio demo starts fresh on every visit
  if (import.meta.env.VITE_DEMO === '1') return { engine: new SqliteEngine(new sqlite3.oo1.DB(':memory:', 'c') as unknown as Oo1Db), persistent: true }
  try {
    const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'hisaab' })
    return { engine: new SqliteEngine(new pool.OpfsSAHPoolDb('/hisaab.sqlite3') as unknown as Oo1Db), persistent: true }
  } catch (e) {
    console.warn('Hisaab: no persistent storage here, using memory', e)
    return { engine: new SqliteEngine(new sqlite3.oo1.DB(':memory:', 'c') as unknown as Oo1Db), persistent: false }
  }
})()

ready.then(({ persistent }) => scope.postMessage({ id: 0, ok: true, result: { persistent } }),
  (e) => scope.postMessage({ id: 0, ok: false, error: String(e?.message ?? e) }))

scope.onmessage = async (ev) => {
  const msg = ev.data
  try {
    const { engine } = await ready
    const result = msg.type === 'query' ? engine.query(msg.sql, msg.params) : (engine.batch(msg.stmts), null)
    scope.postMessage({ id: msg.id, ok: true, result })
  } catch (e) {
    scope.postMessage({ id: msg.id, ok: false, error: String((e as Error)?.message ?? e) })
  }
}
