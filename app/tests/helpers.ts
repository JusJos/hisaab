import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { Core } from '../src/core/hisaab'
import { Books } from '../src/data/books'
import { DirectDb, SqliteEngine, type Oo1Db } from '../src/data/sql'

let sqlite: Awaited<ReturnType<typeof sqlite3InitModule>> | null = null
let shared: Core | null = null

/** A fresh in-memory database with the real schema and the real WebAssembly core. */
export async function memoryBooks(now: () => number = Date.now): Promise<Books> {
  sqlite ??= await sqlite3InitModule()
  shared ??= await Core.load()
  const db = new DirectDb(new SqliteEngine(new sqlite.oo1.DB(':memory:', 'c') as unknown as Oo1Db))
  return Books.open(db, shared, now)
}
