# Benchmarks

Measured on 15 Dec 2026 on a laptop: AMD Ryzen 7 4800H, 8 GB RAM, Windows 11, PostgreSQL 17 and Redis on the
same machine, one uvicorn worker. Numbers are from single runs; treat them as orders of magnitude.

## Reading a sentence (the C++ core)

| Build | Time per sentence | How |
|---|---|---|
| Native (the server, g++ -O3) | **12–13 µs** | `core/build/hisaab_tests` (prints it), mixed Hindi/English sentences |
| WebAssembly (the phone), Node 26 | **18 µs**, JSON in and out included | `node core/tests/bench_wasm.mjs core/build-wasm/hisaab.mjs` |

So the preview can re-read the input on every key press: a sentence costs about a fiftieth of a millisecond.
Both builds give byte-identical output for 529 sentences (`core/tests/same_everywhere.py`, also run in CI).

## Server

`cd server && python bench.py http://127.0.0.1:8000 5000` (needs a server in test SMS mode):

| What | Result |
|---|---|
| Sync push: 5,000 new entries in batches of 200, each validated by the C++ core, merged per field group, given its postings and checked by the double-entry trigger | **570 entries/s** (8.8 s) |
| Sync pull: a new phone downloading all 5,000 from cursor 0 | **21,564 rows/s** (0.23 s) |
| Books still balance to zero afterwards | yes |
| `/api/parse` "kal petrol 500 aur chai 20" (HTTP + session + C++) | p50 **6.8 ms**, p95 8.1 ms |
| `/api/ask` "is saal food pe kitna gaya" over 5,000 entries | p50 **12.7 ms**, p95 15.2 ms |

Where push time goes: each change runs in its own savepoint (so one bad change is refused alone) and takes
about five statements (lock the row, merge, write, postings, sequence number). That is ~1.8 ms a change on this
machine, plenty for a phone that sends a handful at a time. Batching the postings insert across a request
would be the first thing to change if a bulk import ever needed to be faster.

## App size

From `vite build`: the page's JavaScript is 330 KB (102 KB gzipped), CSS 16 KB (4 KB), the core's WebAssembly
158 KB (62 KB), SQLite's WebAssembly 909 KB (420 KB). The service worker caches all of it on first visit, so
later opens and offline use load nothing from the network.
