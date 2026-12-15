/* The phone's database. The synced tables mirror the server's (server/schema.sql) with the same sync columns:
 * phone-made id, deleted tombstone, clock (per field group). postings are derived locally by the C++ core, so
 * balances and analysis work offline. outbox holds changes not yet confirmed by the server. */

export const SCHEMA_VERSION = 2  // 2: categories (every statement is IF NOT EXISTS, so it upgrades in place)

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY, kind TEXT, amount_paise INTEGER, occurred_on TEXT, category TEXT,
  note TEXT NOT NULL DEFAULT '', person TEXT, from_account TEXT, to_account TEXT, said TEXT NOT NULL DEFAULT '',
  deleted INTEGER NOT NULL DEFAULT 0, clock TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS entries_by_day ON entries (occurred_on DESC, created_at DESC) WHERE deleted = 0;

CREATE TABLE IF NOT EXISTS postings (
  entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE, account TEXT NOT NULL,
  paise INTEGER NOT NULL, occurred_on TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS postings_by_account ON postings (account, occurred_on);
CREATE INDEX IF NOT EXISTS postings_by_entry ON postings (entry_id);
CREATE INDEX IF NOT EXISTS postings_by_day ON postings (occurred_on);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, name TEXT, aliases TEXT NOT NULL DEFAULT '[]', bill_day INTEGER, due_day INTEGER,
  limit_paise INTEGER, deleted INTEGER NOT NULL DEFAULT 0, clock TEXT NOT NULL DEFAULT '{}');

CREATE TABLE IF NOT EXISTS words (
  id TEXT PRIMARY KEY, word TEXT, category TEXT, deleted INTEGER NOT NULL DEFAULT 0, clock TEXT NOT NULL DEFAULT '{}');

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY, kind TEXT, title TEXT NOT NULL DEFAULT '', category TEXT, person TEXT, card_id TEXT,
  amount_paise INTEGER, due_on TEXT, repeat TEXT NOT NULL DEFAULT 'none', done_on TEXT, entry_id TEXT,
  deleted INTEGER NOT NULL DEFAULT 0, clock TEXT NOT NULL DEFAULT '{}');
CREATE INDEX IF NOT EXISTS plans_by_due ON plans (due_on) WHERE deleted = 0 AND done_on IS NULL;

-- your categories: a built-in's row (builtin set) renames or hides it; your own are e:<id> / i:<id> in entries
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, kind TEXT, builtin TEXT, name TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT '', parent TEXT,
  words TEXT NOT NULL DEFAULT '[]', hidden INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
  clock TEXT NOT NULL DEFAULT '{}');

CREATE TABLE IF NOT EXISTS outbox (
  n INTEGER PRIMARY KEY AUTOINCREMENT, op TEXT NOT NULL UNIQUE, entity TEXT NOT NULL, row_id TEXT NOT NULL,
  vals TEXT NOT NULL, stamps TEXT NOT NULL);
`
