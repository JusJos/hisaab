# Hisaab: design

How it is built and why. The plan with every step's results is in [PLAN.md](PLAN.md); the numbers are in
[BENCHMARKS.md](BENCHMARKS.md).

## The rule behind the design

Money apps lose trust the first time they guess wrong. So nothing important is guessed silently:

- **Amounts are read exactly** and kept as integer paise everywhere (C++ `Money`, `BIGINT` in PostgreSQL,
  integers in SQLite and TypeScript). There is no floating-point rupee anywhere.
- **Categories are explainable**: your own words first (your categories' words, then past corrections), then a
  word list, then a spelling match, then ask. Each preview chip says which.
- **Everything is shown before it is saved** (on the phone), and Siri, which can't show a preview, saves only
  complete sentences and says back exactly what it saved.
- **Answers are computed, not generated**: a question becomes a query object, and the numbers come from SQL
  over the user's own entries.

## One core, two places

```
            core/ (C++20)
   tokenizer → recognizers → entry → postings        question → query
         │                                │
   Emscripten (WASM, 158 KB)        g++/MinGW (shared library)
         │                                │
   phone: React + SQLite-WASM        server: FastAPI (ctypes) + PostgreSQL
```

The parser, the entry types and the double-entry rules exist once, in C++. The phone runs them as
WebAssembly, offline and on every key press (18 µs a sentence); the server loads the same code with ctypes
(12 µs). CI builds both and checks that they produce byte-identical output for 529 sentences.

**Parser.** A UTF-8 tokenizer (Latin and Devanagari, Devanagari digits, ₹, UTF-16 offsets for highlighting),
a phrase trie for multi-word phrases, a BK-tree with Damerau-Levenshtein distance for typos ("rapdio"), and a
Hinglish skeleton so "kharcha / kharch / खर्च" meet. Recognizers form a **Chain of Responsibility**: dates,
amount (a small grammar: "dhai sau", "saade teen hazaar", "two fifty", "1.5 lakh", "50k"), account, person,
category, intent, then category choice, date resolution ("kal" is yesterday for a spend and tomorrow for a
due) and the note. Each recognizer claims its words, so nothing is read twice. What it couldn't read is
listed in `missing`, never filled in.

**Entries.** An entry kind (expense, income, transfer, lend, borrow, repay, collect) is a class that knows its
postings. The factory is the single definition of a valid entry: the server calls it on every write.

**Your categories.** The built-in ones have fixed ids ("food"); yours are `e:<row id>` (spending) or
`i:<row id>` (income), so every layer (C++, server, phone) can check an entry's kind against its category
without a lookup. Two levels: Food › Zomato, Swiggy. A question or an insight about Food counts everything
under it, and "top categories" rolls Zomato up into Food. A built-in is renamed or hidden through one row with
a fixed id, so two phones change the same row. A word belongs to one category: giving it to another takes it
away from the first. Deleted categories keep their names for old entries.

**Questions.** "food pe kitna gaya is mahine" → `{kind: spent, category: food, from: 2026-12-01, to: 2026-12-15}`
(the Interpreter pattern). Ten kinds: spent, received, average, top, compare, balance, due, owed, afford,
list. The phone runs the query over SQLite, the server over PostgreSQL; 29 shared questions
(`shared/ask-cases.json`) must give the same query in C++ and the same numbers on both sides.

## Double-entry bookkeeping

Every entry becomes postings that sum to zero: spending ₹250 on a ride from the bank is
`expense:travel +25000, asset:bank −25000`; lending Rohan ₹2,000 is `asset:receivable:rohan +200000,
asset:bank −200000`; paying a card bill is a transfer from the bank to `liability:card:<id>`.

- Balances, card dues and who-owes-whom are just sums of postings, so they can't drift from the entries.
- On the server a **deferred constraint trigger** checks at commit that each entry's postings sum to zero; a
  bug that broke the books would fail the transaction, not corrupt the data.
- "Safe to spend" = bank + cash − everything due before the month ends. Expected income isn't counted.

## Offline sync

The phone is the primary copy. Every change is written to the phone's SQLite and to an outbox, in one
transaction, and the screen updates at once. Sync is a background detail.

**Clocks.** Each change is stamped with a **hybrid logical clock**: `milliseconds-counter-node`. It never runs
backwards on a device, and it moves past any stamp it has seen, so a phone with a wrong clock still orders its
own edits correctly and can't be stuck behind another device forever.

**Merging.** Rows are split into **field groups** (an entry has what, amount, date, note, said, deleted).
Each group carries its own stamp, and the newer stamp wins per group. So if one phone changes the amount
and another changes the category of the same entry while both are offline, both changes survive; if both
change the amount, the later stamp wins on every device. Deletion is a group too (a tombstone), so a delete
syncs like any edit. The merge is a pure function implemented in Python and TypeScript, and both are tested
on the same cases (`shared/merge-cases.json`).

**The protocol.** One request, `POST /api/sync {cursor, ops}`:

- *Push.* Each op is (op id, table, row id, values, stamps). The server applies each in its own savepoint
  through the same code path as every other write, so one refused change doesn't lose the rest. A refused
  change is answered with the server's row, and the phone puts it back (keeping any later local edits).
- *Idempotent by construction.* Re-sending a change carries the same stamps, which are not newer than the
  stored ones, so it changes nothing. A phone that lost the reply just sends again.
- *Pull.* Every changed row has the user's own change number (`seq`), taken under a row lock, so numbers
  commit in order and a cursor never skips a change. The reply holds rows with `seq > cursor` (500 at a
  time, with `more`), and the phone merges them with the same rule. A cursor ahead of the server (a restored
  database) starts again from zero.

**Proof.** `app/tests/sync.sim.test.ts` runs several phones of one person against the real server, each with
its own wrong clock: random creates, edits and deletes, going offline and online, replies lost, requests sent
twice, syncs in random order. When everyone is back online, every phone must hold exactly the server's rows,
every outbox must be empty and every set of books must balance to zero. It passes for 3 phones × 160 steps
(three seeds) and 5 phones × 400 steps.

## Sign-in and security

- **Passkeys (WebAuthn), free.** Signing up makes a key pair on the phone for this site; the private key stays
  in the phone's secure hardware (or the user's iCloud / Google keychain, which syncs it) and is unlocked with
  Face ID, a fingerprint or the screen lock. The server stores only the public key and checks a signature over
  a fresh random challenge, so there is no SMS bill and nothing in the database that signs anyone in.
  Challenges sit in Redis for 5 minutes under a random ticket and are taken with `GETDEL` (each works once).
  The browser signs the page's origin with it and the server checks it, so a look-alike site gets nothing
  usable. User verification is required. Passkeys are discoverable: sign-in needs no username. A signature
  counter that goes backwards (a cloned key) is refused; synced passkeys report 0 and are fine. The library is
  `py_webauthn`; the tests use a software authenticator written from the spec (`server/tests/authenticator.py`),
  and `app/e2e/passkey.mjs` runs the whole flow in Chrome with a virtual authenticator.
- **Recovery code** for a lost phone: 16 characters (80 random bits) shown once at sign-up, stored as SHA-256,
  10 tries an hour per IP. Using it signs in and swaps it for a new code in the same UPDATE, so it works once.
  The app then offers to add a passkey on the new phone, and Me → Sign-in lists passkeys to remove.
- **Phone + OTP** (off unless `HISAAB_SMS` is set, because every SMS costs money). Codes are 6 digits, stored only as an HMAC (a database leak reveals no codes), expire in 5
  minutes, allow 5 tries, and are rate limited per number (one every 30 s, 5 an hour) and per IP (20 an hour)
  in Redis. The answer is the same for known and unknown numbers. Sending real SMS in India needs a paid
  provider and DLT registration, so the sender is an interface and test mode shows the code on screen.
- **Sign-in requests** carry `X-Hisaab-Client` too, so another site can't sign a visitor into its own account.
- **Sessions** are opaque random tokens stored as SHA-256 (signing a device out is deleting a row, unlike a
  JWT). The app uses an httpOnly SameSite cookie; any cookie request that changes something must also carry
  `X-Hisaab-Client`, which another site can't add without a CORS preflight that the API never approves.
- **Siri keys** are sessions with scope `add`: they can add entries and ask questions and nothing else (no
  reading the books, no sync, no making keys). Shown once, stored as a hash, at most 5, 120 requests an hour
  each, removable from the app.
- The server never trusts forwarded-for headers for rate limits, rejects bodies over 2 MB, sends
  `nosniff` and `Referrer-Policy`, and serves only files inside the app folder (a missing script is a 404,
  never `index.html` cached for a year).

## Siri quick add

The iPhone Shortcut sends what you said to `POST /api/quick` with the key, and speaks the `say` field back.
The server parses with the core and turns the result into entries with the **same rules as the phone**
(`app/src/lib/drafts.ts` and `server/app/drafts.py`, kept equal by `shared/draft-cases.json`):

- a question is answered;
- a complete sentence is saved, and the reply says what was saved ("Added: ₹250 Rapido (Travel)");
- a missing amount, name or date, or two amounts heard, saves nothing and asks again;
- the one default is an expense's category (Other), and the reply says so.

Retries are safe: an item's id is a UUIDv5 of the key, the request's `Idempotency-Key` (or the words and
the minute) and the item's position, so a repeated request finds the rows it already made.

## Reminders

A scheduler thread wakes every minute, takes a Redis lock so one worker scans, and finds plans due today or
tomorrow (and card dues with no plan) for users whose local time is past 9 am. Each reminder is claimed by
inserting `(user, item, day)` into `reminders_sent` before sending, so it goes out once however many workers
run. Web push uses VAPID keys kept in the database; subscriptions the push service calls gone are removed.
On iPhone, web push works for apps added to the Home Screen (iOS 16.4+), and the app explains that.

## Backups and errors

- **Backups.** With `HISAAB_BACKUP_DIR` set, the server makes a `pg_dump` (custom format) once a day and keeps
  the newest 14; `python -m app.backup` makes one on demand. A dump is written under a temporary name and
  renamed when complete, so a failed dump never looks like a backup. The password reaches `pg_dump` in its
  environment, not on its command line. A test restores a dump into an empty database and checks the row
  counts and that the books still balance (it runs where `pg_dump` matches the server's version).
- **Errors.** A bug answers with a short reference ("Something went wrong on the server (ref 3f9a1c)") and
  logs the reference, the path and the traceback, never the request body (which holds what people typed).
  `HISAAB_LOG_DIR` sends the log to a rotating file.

## Storage

| | Phone | Server |
|---|---|---|
| Engine | SQLite 3.55 (WebAssembly) in a Web Worker, OPFS storage (falls back to memory) | PostgreSQL 17 |
| Tables | entries, postings, cards, words, plans, outbox, meta | users, passkeys, recovery_codes, otp_codes, devices, sessions, entries, postings, cards, words, plans, push_subscriptions, server_keys, reminders_sent |
| Checks | the C++ factory before every write | the C++ factory, CHECK constraints, the deferred double-entry trigger |

## What is not done

- Not deployed. Running it for real needs HTTPS hosting on a domain (passkeys are tied to it:
  `HISAAB_RP_ID`, `HISAAB_ORIGINS`). Phone sign-in additionally needs an SMS provider (DLT registration in India).
- `HISAAB_SMS=test` shows phone codes on screen; it is for development and tests only.
- No end-to-end encryption: the server can read the books it syncs.
- No bank or SMS-statement import; entries are typed or spoken.
- The usage report (`python -m app.stats`) gives counts only; there is no analytics pipeline.
