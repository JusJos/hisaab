# Fold

Track money by typing or saying it the way you'd say it, in Hindi, English or both:
"250 spent on rapido", "kal petrol 500 aur chai 20", "salary 50k aayi", "Rohan ko 4000 dene hain 20 ko".
Fold reads the amount, the category, the day and the person, shows it before saving, and works offline.
Ask it "food pe kitna gaya is mahine?" and it answers with exact numbers from your own entries.

<p>
  <img src="docs/screenshots/preview.png" width="200" alt="Typing 'kal petrol 500 aur chai 20' shows two entries, highlighted in the text, before saving">
  <img src="docs/screenshots/home.png" width="200" alt="Home: this month's spending in big type, bank, cash and cards as labels, what is safe to spend a day, and where the money went as things on the page, each labelled with its total">
  <img src="docs/screenshots/ask.png" width="200" alt="Asking 'food pe kitna gaya is mahine' answers ₹800 from 4 entries, with the period and the category shown">
  <img src="docs/screenshots/timeline.png" width="200" alt="Coming up: money to receive and a card bill, with when each is due">
</p>

## What it does

- **One input bar.** Every key press is parsed on the phone in about 18 µs, the words it understood are
  highlighted, and each field is a chip one tap from fixing. Nothing is saved until you press Add.
- **Exact and explainable.** Amounts in integer paise ("dhai sau", "1.5 lakh", "50k"), typos forgiven
  ("rapdio"), categories from your own past corrections first, then a word list. If something is missing,
  it asks.
- **Your own categories.** Make Cigarettes, put Zomato and Swiggy under Food, give each its words (sutta,
  instamart), rename or hide the built-in ones. Food's totals count everything under it, and a tap opens the split.
- **Offline first.** Your books live in SQLite on the phone; sync merges changes from all your devices
  field by field.
- **Cards, bills, salary, money owed.** A timeline of what's due, "safe to spend" until month end, card
  dues from what each card owes, one tap to mark something paid (with undo), and push reminders at 9 am.
- **Ask your wallet.** Spent, received, average per day, top categories, compare with last month, balance,
  what's due, who owes whom, "can I afford 30000?". Each answer shows what it understood. "Rohan ka kitna
  dena hai" opens Rohan's card: the balance, what went each way, the next plan, the last change and the
  balance over time.
- **Insights.** Categories, day by day with the average, weekdays, last 6 months, most frequent items; every
  chart has a table view and a tap shows the entries behind it.
- **Siri.** "Hey Siri, Fold" → "chai 20" or "bank me kitna hai", through an iPhone Shortcut with a key
  that can only add and ask.
- **Free sign-in with passkeys.** Face ID, a fingerprint or the screen lock: no SMS bill, no password,
  nothing to phish. A one-time recovery code covers a lost phone. Phone number + OTP is built in too, and
  stays off until an SMS provider is set up. English and Hindi screens.

<p>
  <img src="docs/screenshots/signin.png" width="200" alt="Sign-in: Sign in with passkey (Face ID, fingerprint or screen lock), create account, or use a recovery code">
  <img src="docs/screenshots/insights.png" width="200" alt="Insights: spent, got, saved and spent a day; categories as coloured cards with one dot per spend; day by day with the average; six months">
  <img src="docs/screenshots/compare.png" width="200" alt="Asking 'compare with last month'">
  <img src="docs/screenshots/insights-tooltip.png" width="200" alt="Tapping a day shows its total">
</p>

## How it's built

| Part | What | Notes |
|---|---|---|
| `core/` | C++20 | Parser (tokenizer, phrase trie, BK-tree typo matching, number grammar, Chain of Responsibility recognizers), entry types with double-entry postings, question reader. Compiled to **WebAssembly** for the phone and a **shared library** for the server: the same code reads every sentence on both. |
| `server/` | Python, FastAPI, PostgreSQL 17, Redis | Passkey (WebAuthn) and OTP sign-in, sessions, the sync endpoint, a deferred trigger that checks every entry balances, reminders (web push), Siri quick add, questions. The C++ core through ctypes. |
| `app/` | TypeScript, React 19, Vite | Installable web app. SQLite (WebAssembly) in a worker with OPFS storage, a sync engine with backoff, a service worker for offline, charts in plain SVG. |
| `shared/` | JSON | Cases that several implementations must agree on: merge rules (Python and TypeScript), questions (C++, TypeScript and Python), sentence → entry (TypeScript and Python). |

The design, the sync protocol and the security choices are in [docs/DESIGN.md](docs/DESIGN.md); the plan
with each step's results is in [docs/PLAN.md](docs/PLAN.md).

**Tests:** C++ 38 tests (2,438 checks, including fuzzing; also run under ASan and UBSan in CI), server 220,
app 103. The app's tests include a simulation of several phones going offline and online against the real
server, with lost replies and repeated requests, that must end with identical books on every device.

**Speed** ([docs/BENCHMARKS.md](docs/BENCHMARKS.md)): 12 µs a sentence natively, 18 µs in WebAssembly; sync
push 570 entries/s and pull 21,500 rows/s on a laptop; questions over 5,000 entries answered in 13 ms (p50).

## Run it

Fold was built under the name Hisaab, so the code, the database and the settings (`HISAAB_*`) still use it.

With Docker:

```sh
HISAAB_SECRET=$(openssl rand -hex 32) docker compose up --build
```

Then open http://localhost:8000 and create an account with a passkey. The database is backed up once a day into
the `backups` volume (newest 14 kept). Use `localhost`, not `127.0.0.1`:
browsers allow passkeys only on `https://` addresses and on `localhost`.

Without Docker (what development used): build the core, then start the server and the app.

```sh
cmake -S core -B core/build -G Ninja && cmake --build core/build && core/build/hisaab_tests

cd server
python -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
HISAAB_DATABASE_URL=postgresql://postgres:<password>@localhost:5432/hisaab \
HISAAB_SECRET=dev-only-secret .venv/bin/python -m uvicorn app.main:app --port 8000
# add HISAAB_SMS=test to also offer phone sign-in, with the code shown on screen (development only)
# add HISAAB_BACKUP_DIR=backups for a daily pg_dump (python -m app.backup makes one now) and HISAAB_LOG_DIR=logs

cd app && npm ci && npm run dev      # http://localhost:5173, the API is proxied to :8000
```

Tests: `core/build/hisaab_tests`; `cd server && python -m pytest` (needs PostgreSQL with a `hisaab_test`
database and starts its own Redis, or set `HISAAB_TEST_DATABASE_URL` and `HISAAB_TEST_REDIS_URL`);
`cd app && npx vitest run` (add `HISAAB_SIM_URL=http://127.0.0.1:8000` to run the sync simulation against a
running server started with `HISAAB_SMS=test`). End to end in Chrome, with a virtual passkey device:
`node app/e2e/passkey.mjs`, `look.mjs` and `siri.mjs`. The WebAssembly build needs Emscripten: `emcmake cmake -S core -B core/build-wasm && cmake
--build core/build-wasm && cd app && npm run core`.

Demo: `cd app && npm run build:demo` builds the app into `app/dist-demo` for jusjos.com/fold: no sign-in, made-up
books typed through the real parser on every visit, kept in memory, and no server calls (`node app/e2e/demo.mjs <site>`).

## Put it online

On any Ubuntu 24.04 server whose domain points at it (I use Oracle Cloud's free tier):
`sudo bash deploy/setup.sh fold.example.com`. It installs Docker, opens ports 80 and 443, makes the secrets
(`deploy/.env`, never committed) and starts [deploy/compose.yml](deploy/compose.yml): Caddy in front with automatic
HTTPS, then the app, PostgreSQL and Redis, each restarting on its own. Passkeys are tied to that domain.

**Updating** is one command from your own computer: `bash deploy/update.sh ubuntu@fold.example.com`
(`SSH_KEY=<key>` to pick a key). It sends the newest commit, backs the database up, keeps `deploy/.env` and the data,
rebuilds and restarts, and waits until the app is healthy. The replaced code stays in `~/fold.old` on the server.
New tables and columns need no migration step: the server applies `server/schema.sql` (all `IF NOT EXISTS`) on start.

**Invites.** With `HISAAB_INVITE_ONLY=1` in `deploy/.env`, new accounts need an invite code. Someone without one taps
"No code? Ask for one"; a single-use code (48 hours) is emailed to `HISAAB_OWNER_EMAIL` and to no one else, and the
owner passes it on. Asking is limited to 3 an hour per address and 10 a day in all. Existing accounts sign in as
before. The email goes out over SMTP: `HISAAB_MAIL=smtp`, `HISAAB_SMTP_HOST`, `HISAAB_SMTP_PORT` (587),
`HISAAB_SMTP_USER`, `HISAAB_SMTP_PASSWORD` and `HISAAB_MAIL_FROM` (an approved sender; I use Oracle Email Delivery).

**Backups off the server.** Every daily backup is also sent with a `PUT` to `HISAAB_BACKUP_UPLOAD_URL` + its file
name, e.g. an Oracle Object Storage pre-authenticated write-only link to a private bucket, so the books survive
losing the server. A failed upload is logged without the link. `python -m app.backup --upload` sends the newest now.

## Siri

In the app, Me → Set up Siri makes a key and shows the Shortcut steps: Dictate Text → Get Contents of URL
(`POST /api/quick`, `Authorization: Bearer <key>`, JSON `{"text": …}`) → Get Dictionary Value `say` →
Speak Text. Siri saves only complete sentences; if the amount, the name or the date is missing it asks
instead.

## Status

In use at https://fold.jusjos.com on an Oracle Cloud free server, invite only. The demo at
https://jusjos.com/fold needs no sign-in. Passkeys belong to the domain (`HISAAB_RP_ID`, `HISAAB_ORIGINS`), and
sign-in costs nothing. Phone sign-in is optional and needs an SMS provider (in India, with DLT registration).
