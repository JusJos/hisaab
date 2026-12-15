/* The app talks to SQLite through this interface. In the browser it is a Web Worker running SQLite compiled to
 * WebAssembly, storing the database in the Origin Private File System; in tests it is the same SQLite in memory
 * under Node. Either way, the code above it is the same. */

export type Param = string | number | null
export interface Stmt { sql: string; params?: Param[] }
export type Row = Record<string, unknown>

export interface SqlDb {
  query<T = Row>(sql: string, params?: Param[]): Promise<T[]>
  /** Runs the statements in one transaction: all of them happen, or none. */
  batch(stmts: Stmt[]): Promise<void>
  /** False when this browser can't keep a database (then the server's copy is the only one). */
  readonly persistent: boolean
}

/** The minimal part of sqlite-wasm's oo1.DB that is used. */
export interface Oo1Db {
  exec(opts: { sql: string; bind?: Param[]; rowMode?: 'object'; returnValue?: 'resultRows' }): unknown
  transaction<T>(fn: () => T): T
}

/** Synchronous SQLite, used inside the worker and directly in tests. */
export class SqliteEngine {
  constructor(private readonly db: Oo1Db) {
    db.exec({ sql: 'PRAGMA foreign_keys = ON' })
  }

  query<T = Row>(sql: string, params: Param[] = []): T[] {
    return this.db.exec({ sql, bind: params.length ? params : undefined, rowMode: 'object', returnValue: 'resultRows' }) as T[]
  }

  batch(stmts: Stmt[]): void {
    this.db.transaction(() => {
      for (const s of stmts) this.db.exec({ sql: s.sql, bind: s.params?.length ? s.params : undefined })
    })
  }
}

/** SqliteEngine behind the async interface (tests). */
export class DirectDb implements SqlDb {
  constructor(private readonly engine: SqliteEngine, readonly persistent = false) {}
  async query<T = Row>(sql: string, params?: Param[]): Promise<T[]> {
    return this.engine.query<T>(sql, params)
  }
  async batch(stmts: Stmt[]): Promise<void> {
    this.engine.batch(stmts)
  }
}
