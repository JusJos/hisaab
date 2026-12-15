"""Benchmarks against a running server started with HISAAB_SMS=test (one phone sign-in; nothing else is touched).

python bench.py http://127.0.0.1:8000 [entries]

* sync push: N new entries sent as a phone sends them (batches of 200 ops), each one validated by the C++ core,
  merged per field group, given postings, and checked by the double-entry trigger at commit.
* sync pull: a new phone of the same person downloads everything from cursor 0.
* latency of reading a sentence (/api/parse) and answering a question over those N entries (/api/ask).
"""
from __future__ import annotations

import random
import statistics
import sys
import time
import uuid

import httpx

from app.clock import encode

CATEGORIES = ["food", "groceries", "travel", "fuel", "shopping", "bills", "health", "entertainment"]


def sign_in(c: httpx.Client, phone: str, device: str) -> dict[str, str]:
    code = c.post("/api/auth/code", json={"phone": phone}).raise_for_status().json()["test_code"]
    r = c.post("/api/auth/verify", json={"phone": phone, "code": code, "device": device}).raise_for_status()
    token = r.cookies["hisaab_session"]
    c.cookies.clear()
    return {"Authorization": f"Bearer {token}"}


def timed(fn, n: int) -> tuple[float, float]:
    times = []
    for _ in range(n):
        start = time.perf_counter()
        fn()
        times.append((time.perf_counter() - start) * 1000)
    times.sort()
    return statistics.median(times), times[int(len(times) * 0.95) - 1]


def main(base: str, n: int) -> None:
    rnd = random.Random(7)
    phone = "9" + "".join(str(random.randrange(10)) for _ in range(9))  # a new person each run
    with httpx.Client(base_url=base, timeout=60) as c:
        phone_a = sign_in(c, phone, "bench phone A")
        ops = []
        for i in range(n):
            values = {"kind": "expense", "category": rnd.choice(CATEGORIES), "person": None, "from_account": "bank",
                      "to_account": None, "amount_paise": rnd.randrange(1_000, 500_000), "note": "bench", "said": "",
                      "occurred_on": f"2026-{rnd.randrange(1, 13):02d}-{rnd.randrange(1, 29):02d}"}
            stamp = encode(1_700_000_000_000 + i, 0, "bencha")
            ops.append({"op": str(uuid.uuid4()), "entity": "entries", "id": str(uuid.uuid4()), "values": values,
                        "stamps": {g: stamp for g in ("what", "amount", "date", "note", "said")}})
        start, cursor = time.perf_counter(), 0
        for i in range(0, n, 200):
            r = c.post("/api/sync", json={"cursor": cursor, "ops": ops[i:i + 200]}, headers=phone_a).raise_for_status().json()
            assert all(x["ok"] for x in r["results"]), r["results"][:1]
            cursor = r["cursor"]
        push = time.perf_counter() - start

        phone_b = phone_a  # a pull depends on the person and the cursor, not on which phone asks
        start, cursor, rows, more = time.perf_counter(), 0, 0, True
        while more:
            r = c.post("/api/sync", json={"cursor": cursor, "ops": []}, headers=phone_b).raise_for_status().json()
            rows += sum(len(v) for v in r["changes"].values())
            cursor, more = r["cursor"], r["more"]
        pull = time.perf_counter() - start
        assert rows == n, (rows, n)

        balances = c.get("/api/balances", headers=phone_a).raise_for_status().json()
        parse = timed(lambda: c.post("/api/parse", json={"text": "kal petrol 500 aur chai 20"}, headers=phone_a).raise_for_status(), 300)
        ask = timed(lambda: c.post("/api/ask", json={"text": "is saal food pe kitna gaya"}, headers=phone_a).raise_for_status(), 300)

    print(f"entries: {n}")
    print(f"sync push: {n / push:,.0f} entries/s ({push:.2f} s, batches of 200)")
    print(f"sync pull: {rows / pull:,.0f} rows/s ({pull:.2f} s)")
    print(f"books balance to zero: {balances['balanced']}")
    print(f"/api/parse: p50 {parse[0]:.1f} ms, p95 {parse[1]:.1f} ms")
    print(f"/api/ask over {n} entries: p50 {ask[0]:.1f} ms, p95 {ask[1]:.1f} ms")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000", int(sys.argv[2]) if len(sys.argv) > 2 else 5000)
