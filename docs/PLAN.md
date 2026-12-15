# Hisaab: plan

Type or say "250 spent on rapido", "chai ke 210", "salary 50k aayi", "Rohan ko 4000 dene hain 20 ko" in Hindi or
English. Hisaab files it under the right category, keeps cards, bills and money owed on a timeline, answers
questions about your wallet with exact numbers, and works offline (syncs when back online). Sign in free with a
passkey (Face ID, fingerprint or screen lock); phone number + OTP when an SMS provider is set up. Simple, light, fast.

**The rule that shapes everything:** nothing important is guessed silently. Amounts are read exactly, a category
comes from a word list and your own past choices (never a black box), and every entry is shown before it is
saved so one tap fixes it. Answers to questions are computed from your entries, never generated.

## Architecture

```
 Phone (installable web app, works offline)                    Server
 ┌──────────────────────────────────────────┐                 ┌───────────────────────────────┐
 │ React UI: input bar, preview, timeline,   │                 │ FastAPI                       │
 │ analysis, ask                             │   sync (deltas, │  • passkey + OTP login        │
 │ C++ core (WebAssembly): parser, money,    │◄──────────────► │  • sync: op log, cursors      │
 │ ledger, questions                         │   idempotent)   │  • reminders, push            │
 │ SQLite (WebAssembly, stored on the phone) │                 │ C++ core (same code, ctypes)  │
 │ service worker: offline, background sync  │                 │ PostgreSQL · Redis            │
 └──────────────────────────────────────────┘                 └───────────────────────────────┘
 Siri / Back Tap / Action Button ── Shortcut ── scoped "add only" key ──► quick-add API
```

## Approaches (what is used where, and why)

| Part | Approach | Shows |
|---|---|---|
| Hindi/English input | Own parser in C++: tokenizer (Latin + Devanagari, Devanagari digits, ₹), **trie** for phrases, **Damerau-Levenshtein + BK-tree** for typos, a **grammar for numbers** ("dhai sau", "saade teen hazaar", "two fifty", "1.5 lakh"), dates ("kal" = yesterday or tomorrow by tense, "20 ko", "agle somvar"), intents, people, cards. **Chain of Responsibility**: small recognizers each claim their words. | DSA, parsing, OOP |
| Categories | **Strategy** chain: your own past choices → built-in word list → ask once and remember. Explainable, never a model's guess. | OOP, product |
| Money | `Money` value object in exact paise (no floats). **Double-entry ledger**: every entry's postings sum to zero, checked in C++ and by a database rule. Entry types are classes (Expense, Income, Transfer, Lend, Borrow, Repay...), each knows its own postings. | OOP, DB, correctness |
| One core everywhere | The C++ core is compiled to **WebAssembly** for the phone (offline) and loaded with ctypes on the server: same parser, same numbers on both sides. | C++, systems |
| Offline + sync | Local-first: every change is an operation in a log with a **hybrid logical clock** and a unique id; sync sends deltas after a cursor; replays are **idempotent**; conflicts resolved per field. Proved by a **deterministic simulation** of many devices going offline/online with dropped and repeated messages: all copies must end identical, no rupee lost. | Distributed systems, networking |
| Storage | Phone: **SQLite** in WebAssembly (persistent storage requested). Server: **PostgreSQL** (ledger, op log, indexes, window functions for analysis, transactions). Redis: OTP rate limits, reminder queue. | DB |
| Login | **Passkeys (WebAuthn)**, free: public keys only on the server, one-use challenges, origin-bound, user verification required; a recovery code for a lost phone (added after step 8). Phone + OTP: codes stored hashed, 5-minute expiry, limited attempts, rate limits per number and per IP, same answer for known and unknown numbers. SMS sender is an interface (test mode shows the code; a real SMS provider at launch). httpOnly session cookie + CSRF header. | Security |
| Ask your wallet | Questions parse to query objects (**Interpreter / Command**): total, compare, top, can-I-afford, when-due, who-owes. The answer shows the numbers behind it. | Parsing, SQL |
| Reminders | Due items on a timeline; a scheduler sends web push at 9 am local time, claiming each reminder with a unique row so it goes out once even with several workers. | Scheduling, networking |
| Quick add from anywhere | iPhone Shortcut (Siri, Back Tap, Action Button, Control Center) calls a quick-add API with a scoped key that can only add; an idempotency key stops a retried request from adding twice. | Security, API design |
| UI | Light, clean, one input bar, instant preview, undo everywhere, Hindi/English screens, big touch targets, small bundle. Charts by the dataviz method (validated colours, table views). | Frontend, accessibility |

## Build steps

| # | Step | Languages | Status |
|---|---|---|---|
| 1 | **C++ core**: money, entry types + double-entry ledger, Hindi/English parser (amounts, dates, intents, categories, people, cards), tests + fuzzing, C API, native + WebAssembly builds | C++ | ✅ done |
| 2 | **Server foundation**: PostgreSQL schema, phone + OTP login, devices, entries API, C++ core via ctypes | Python, SQL | ✅ done |
| 3 | **App**: installable web app, clean light design, login, input bar with live preview (WebAssembly parser), entries, SQLite on the phone | JavaScript |✅ done |
| 4 | **Offline sync**: op log, hybrid logical clocks, deltas, idempotency, conflicts, multi-device, simulation tests | Python, JavaScript, C++ |✅ done |
| 5 | **Money features**: salary/income, cards and bills, owe/lend, timeline + reminders (push), safe to spend | all |✅ done |
| 6 | **Ask your wallet + analysis**: question parser → queries, answers with the numbers shown; analysis screens | C++, Python, JS | ✅ |
| 7 | **Voice + Siri**: mic input, iPhone Shortcut with scoped key, idempotent quick-add API | JS, Python | ✅ |
| 8 | **Ship**: Docker, CI, design doc + sync write-up, benchmarks, usage stats, demo (no deploy) | all | ✅ |

## Results

### Step 1: C++ core (`core/`)
- **Parser** as a chain of recognizers over lexicon units: dates → amount → account → person → category words →
  intent → category for the intent → date resolution → note. Dates run before amounts so "20 ko" is never ₹20;
  the intent is decided late because it depends on everything else; "kal" is resolved last (yesterday for a
  spend, tomorrow for a due).
- **Numbers**: digits (Indian and western commas, decimals, ₹, rs, /-), "50k", "1.5 lakh", "2 lakh 50 hazaar",
  every Hindi number 1-99 (Hinglish and Devanagari, Devanagari digits), dhai/dedh/saade/sava/paune kept exact in
  quarter-rupees, English "two hundred and fifty" and "two fifty". Words that are also ordinary words ("do",
  "saath" = with, "ek chai") are never an amount on their own. Several candidate numbers are scored (currency
  next to it, "40 ke 2 samose" price marker, "2 samosa" quantity); a tie is flagged `amount_ambiguous`.
- **Never guessed silently:** anything unread is listed in `missing` (amount, category, person, date); a typo
  match is used only if the nearest words agree on one category; amounts never come from a fuzzy match.
- **Data structures:** word trie (longest phrase wins: "uber eats" is food), BK-tree with Levenshtein for typo
  search, ranked by Damerau (OSA) distance (search radius 2× because one swap is two Levenshtein edits),
  Hinglish spelling skeleton (ee→i, oo→u, doubled letters...) with a build-time check that no two spellings of
  different numbers collide ("saath" 60 vs "saat" 7).
- **OOP:** `Money` value object (paise, Indian formatting), `Date` (days since epoch, Hinnant's civil algorithms),
  `Entry` hierarchy (Expense, Income, Transfer, Lend, Borrow, Repay, Collect) with a factory from JSON, each
  class knowing its own postings; `Ledger` refuses unbalanced entries, so all balances always sum to zero.
  Recognizers (Chain of Responsibility), category sources (Strategy: your words → built-in → spelling).
- **One core everywhere:** a 4-function C API (`hx_parse`, `hx_postings`, `hx_format`, `hx_version`), built as
  a DLL/.so for Python (ctypes) and as WebAssembly (138 KB + 10 KB JS) for the phone. `tests/same_everywhere.py`
  parses 529 sentences with both builds: **0 differences**.
- Tests: **31 tests, 2,268 checks** — 50 real sentences with their exact meaning, every Hindi amount up to a crore
  (4,000 random) and every English one up to a lakh read back, the BK-tree against a full scan, every date
  1900–2200 round-tripping, ledger invariants over 2,000 random entries + full undo, 30,000 random inputs
  (invalid UTF-8, symbols, mixed scripts) never crash or give an impossible answer. **~12 µs per sentence.**

### Step 2: Server foundation (`server/`)
- **Schema** (`schema.sql`, applied idempotently at start): users, OTP codes, devices, sessions, cards, entries,
  postings, words. Every synced table has the same four sync columns: phone-made `id`, `deleted` tombstone,
  `clock` (per-field-group hybrid logical clock) and `seq` (the user's change number).
- **Double entry in the database too:** a deferred constraint trigger checks at commit that every entry's
  postings sum to zero, so even a bug or a manual SQL edit can't leave the books unbalanced. Postings are
  derived by the C++ core loaded with ctypes: the same code the phone runs.
- **One write path** (`Store.apply`, Template Method over `Entity` subclasses): merges per field group, last
  writer wins by hybrid logical clock; replays are no-ops; validates the merged row with the C++ factory;
  bumps the user's change counter under a row lock so changes commit in counter order (a device that saw change
  N saw everything before it).
- **Phone + OTP:** codes are 6 random digits, stored as HMAC, 5 minutes, 5 tries; wrong tries are counted in
  their own committed transaction (a rollback would erase the count); Redis rate limits (1 per 30 s and 5 an
  hour per number, 20 an hour per IP); sessions are random tokens stored as SHA-256 in an httpOnly SameSite
  cookie, revocable at once (sign out, remove a lost phone); cookie writes need an app header (CSRF).
- **API:** sign in, me, devices, parse (with your cards, people and taught words as context), entries
  (idempotent create by id, 409 on a reused id with other content, PATCH completes touched groups, tombstone
  delete, keyset pagination on (day, created, id)), balances, cards, words. One error shape `{error, message}`.
- Tests: **74 tests** against real PostgreSQL and Redis: OTP flow, lockout persisting across failed requests,
  expiry, one-use codes, every rate limit, CSRF, revocation, scopes; balances over salary/card/bill/loan;
  idempotency; nonsense entries refused; the database trigger refusing unbalanced postings; pagination covering
  every entry once; users isolated; clock monotonicity, carry, observe; per-group merge, replays, tombstones.

### Step 3: App (`app/`)
- React + TypeScript, built with Vite: ~94 KB of JavaScript gzipped, plus the C++ core as WebAssembly (55 KB
  gzipped) and SQLite as WebAssembly. Installable (manifest, icons, service worker that caches every built file,
  so it opens with no network).
- **SQLite on the phone** in a Web Worker, stored in the Origin Private File System (the "SAH pool" VFS: no
  special headers, works in Safari 16.4+). If a browser can't keep it, the app says so instead of pretending.
- **One input bar** for everything: each key press is parsed on the phone (microseconds), the words that were
  read are highlighted in place, and the preview shows chips (amount, category, day, account, person) that are
  one tap from fixing. Missing fields are asked for, never guessed; "kal petrol 500 aur chai 20" becomes two
  entries. A category picked by hand is remembered as your word, and the app says so.
- Screens: Today (month/week/day spend, balances, safe to spend, coming up, recent entries by day, money with
  people), Coming up, Insights, Me (name, Hindi/English, cards, reminders, taught words, devices, sign out).
  Every delete and add has Undo. Phone + OTP sign-in (test mode shows the code until an SMS provider is set up).
- Checked in headless Chrome at iPhone size: sign in, three sentences, balances and sync all correct.

### Step 4: Offline sync
- Every write goes to SQLite and an outbox in one transaction. `POST /api/sync` takes the outbox and returns
  everything changed after the phone's cursor; each change is applied in its own savepoint, so one bad change
  is refused alone and answered with the server's row, which the phone puts back.
- The phone merges with the same per-group rule as the server; `shared/merge-cases.json` is run by both test
  suites, so the two implementations can't drift.
- Sync engine: debounced after writes, on reconnect, on returning to the app, every minute; exponential backoff
  with jitter; one sync at a time.
- **Simulation tests against the real server:** 3-5 phones with clocks up to an hour wrong make random adds,
  edits, deletes, undeletes and cards while going offline, losing replies after the server acted, and sending
  requests twice. Afterwards every phone holds exactly the same rows, postings and balances as the server, every
  outbox is empty and the books sum to zero (seeds 1, 2, 3 with 160 steps; seed 42 with 5 phones and 400 steps).

### Step 5: Money features
- Plans (bills, rent, money owed either way, monthly or one-off) are a fourth synced table. Card dues come from
  what each card owes in the ledger. "Mark paid" records the right entry (a card bill is a transfer to the card;
  paying back a friend you borrowed from is a repayment, not an expense) and moves a monthly plan on; Undo
  reverses both.
- Safe to spend = bank + cash − everything due before the month ends (expected income isn't counted).
- Reminders: web push (VAPID keys kept in the database), at 9 am local time the day before and on the day,
  in the user's language, exactly once per item per day; dead subscriptions are removed.
- Tests: server 106, app 42 (including the timeline, settling and undo).

### Step 6: Ask your wallet + analysis
- The C++ core reads a question into a query (Interpreter pattern): what (spent, received, average, top,
  compare, balance, due, owed, afford, list), over which days ("pichle hafte", "november me", "last 7 days"),
  and which filters (category, person, cash/bank/a card). Nothing is generated: the phone runs the query as
  SQL over its own postings (offline), the server runs the same query over PostgreSQL for Siri.
- 27 shared questions (`shared/ask-cases.json`) give the same query and the same numbers in C++, in the app
  (WebAssembly + SQLite) and on the server (ctypes + PostgreSQL).
- The answer card shows the number and what was understood (the days and filters), so a misreading is
  visible at once.
- Insights: this month / last month / 3 months; spent vs the same days before; received, saved, per day;
  categories; day by day (week by week for 3 months) with the average line; most frequent items; paid from;
  weekdays; the last 6 months. One hue (validated), tooltips on tap/hover/focus, a table view for each chart,
  and a tap on a category or an account opens its entries.
- Found and fixed: the server looked up the app's files once at start, and a missing script got index.html
  with a one-year cache header. Files are now looked up per request (inside the app folder only), and a
  missing asset is a 404.
- Tests: core 34 (2,361 checks), server 137, app 67.

### Step 7: Voice + Siri
- In the app, the mic fills the input bar (Web Speech, en-IN or hi-IN) and the usual preview follows.
- Siri: an iPhone Shortcut (Dictate Text → POST /api/quick → speak the reply). Me → Set up Siri makes a key
  that can only add entries and ask questions (scope 'add'), shows it once (only its SHA-256 is stored), lists
  when each key was last used, and removes it. At most 5 keys; 120 requests an hour per key.
- Siri can't show the preview, so the server saves only what is complete. Missing amount, name or date, or
  two amounts heard: nothing is saved and Siri asks again. The one default is the category (Other), and the
  reply says so. Questions get the same answers as the app.
- Retries are safe: each item's id comes from the key, the request's Idempotency-Key (or the words and the
  minute) and its position, so a repeated request finds the rows it already made ("Already added").
- The server turns parsed text into entries with the same rules as the phone (`server/app/drafts.py` and
  `app/src/lib/drafts.ts`); 16 shared sentences (`shared/draft-cases.json`) check that both agree.
- Checked end to end in headless Chrome: key made in the app, sentences sent as the Shortcut sends them, the
  entry and the reminder reached the phone by sync.
- Tests: server 162, app 88 (including the sync simulation against the real server).

### Step 8: Ship (no deploy)
- `Dockerfile` (the core built and tested, the app built, the server serving both, as a non-root user) and
  `docker-compose.yml` (PostgreSQL 17, Redis, the app). Docker isn't installed on the development machine,
  so the image is built by CI.
- CI (`.github/workflows/ci.yml`): the C++ tests, again under ASan + UBSan; the WebAssembly build compared
  sentence by sentence with the native one (and with the committed app copy); pytest on PostgreSQL 17 and
  Redis; the app's typecheck, tests and build; the Docker image.
- `README.md`, `docs/DESIGN.md` (design, sync protocol, security), `docs/BENCHMARKS.md`, screenshots.
- Usage report: `python -m app.stats` (counts only: active users, entries per active user a week,
  corrections per 100 entries, share added through Siri).
- Found and fixed while taking the screenshots: "compare with last month", "spending this week", "average
  daily spend" and "nimbus card ka balance" were answered by the question reader but not flagged as questions
  by the input bar. Those words now mark a question when no amount is said ("spending 200 on chai" is still an
  entry), and a test checks that the parser flags every shared question.
- Tests: core 34 (2,393 checks), server 163, app 88.

### After step 8: free sign-in with passkeys
- Asked for: a login that costs nothing. SMS codes cost money per message (and DLT registration in India), so
  sign-in is now **passkeys**: Face ID, a fingerprint or the screen lock, no password, no SMS, no limit.
- Server (`server/app/passkeys.py`, py_webauthn): sign up (name → passkey → account + recovery code), sign in
  with no username, add or remove passkeys, recovery code that works once and is replaced. New tables
  `passkeys` and `recovery_codes`; `users.phone` is now optional. Phone + OTP stays, off unless `HISAAB_SMS`
  is set (`GET /api/auth/methods` tells the app which to show).
- 23 tests with a software authenticator built from the spec: wrong origin or domain, no user verification,
  forged signature, replayed answer, cloned key (counter going backwards), another user's ticket, a removed
  passkey, recovery code reuse and guessing limits. Deliberately breaking the origin and verification checks
  makes them fail.
- App: new sign-in screen (passkey first, create account, recovery code, phone only if offered) and
  Me → Sign-in. Checked end to end in Chrome with a virtual passkey device (`app/e2e/passkey.mjs`, 11 checks):
  sign up, sign out and back in, lose the phone, recover with the code, add a passkey on the new phone,
  remove the lost one, old code refused.
- Tests: server 186, app 93.

### Ready for personal use
- Daily database backups (`server/app/backup.py`, newest 14 kept, restore tested) and server errors with a
  reference shown in the app and the details in a log file.
- Running on the development laptop for the owner: its own database (`hisaab_live`, apart from test data),
  started from a desktop shortcut. Hosting on jusjos.com comes later, with the other projects.
- Tests: server 192, app 93.

### Refinement: your own categories
- Asked for: own categories instead of generic ones, with sub-categories (Food › Zomato, Swiggy) and new ones
  (Cigarettes).
- A `categories` table that syncs like the rest (field groups, tombstones). Entries name your categories
  `e:<id>` / `i:<id>`; the C++ core, the server and the phone accept them, and their words go to the parser
  first: "zomato 450 aur swiggy 300 aur sutta 50" is three entries in three of your categories.
- Food's questions, top list and Insights count what is under it; tapping Food shows the split. The picker
  opens Food to show Zomato and Swiggy and can make a new category on the spot; Me › Categories edits them all
  (name, emoji, where it sits, words, hide, delete). Siri uses your names and skips hidden categories.
- Checked in Chrome (`app/e2e/categories.mjs`, 11 checks). Tests: core 37 (2422 checks), server 205, app 105.

### Refinement: long sentences
- Measured on 48 long Hinglish sentences first; 9 were wrong. Fixed in the core:
  - lists said without "aur" ("chai 20 samosa 30 auto 50", "500 on groceries 200 on fruits") are cut so each
    piece has one amount and names its own thing; if no cut does ("3 cigarette 60", "bill 2400 mera share 800")
    it stays one entry and the app asks which amount;
  - "7 baje", "3 kg", "2 mahine" count something else, not rupees;
  - "usne" / "usko" mean the person just named ("Rohan ko 2000 diye aur usne 500 wapas kiye": collect from Rohan);
  - "uber se ghar aaya 350" is a ride (aaya: came), "salary aayi" is still income;
  - a 4-letter typo keeps its first letter ("cold drink" is not gold);
  - more words (popcorn, jacket, maid, protein, hotel, vegetables) and fewer filler words in notes.
- Still not read: your own words typed in Devanagari ("ज़ोमैटो" for zomato); "1 jan ko emi 12000" said in
  December is last January (as "25/12 cake" is), fixed with one tap on the date.
- Tests: core 38 (15 long sentences), server 205, app 105.

### Refinement: one person at a glance
- Asked for: "how much do I owe a person" with an insight and KPIs. "Rohan ka kitna dena hai" (or tapping a
  name in "who owes me") opens a card computed from Rohan's two ledger accounts (`app/src/lib/person.ts`): the
  balance and who owes whom; what you gave (lent + paid back) and got (borrowed + got back); the next plan;
  the last change; the balance over time as a step line around zero (one hue, the last value labelled, every
  dot tappable); and every change with the balance after it, as the chart's table.
- Found on the way: "who owes me" listed a person twice when money went both ways (owes you ₹1,500 and you
  owe ₹2,000); it now nets each person (you owe ₹500), on the phone and on the server.
- Checked in Chrome (`app/e2e/person.mjs`, 7 checks). Tests: server 206, app 107.
