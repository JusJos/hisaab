import random
import uuid

import pytest

from app import clock as hlc
from app.clock import HybridClock
from app.errors import BadRequest, NotFound
from app.money import Ledger


class FakeTime:
    def __init__(self, ms: int):
        self.ms = ms

    def __call__(self) -> int:
        return self.ms


def test_stamps_only_go_forward_even_when_the_wall_clock_does_not():
    t = FakeTime(1_000_000)
    c = HybridClock("a", t)
    stamps = [c.tick()]
    for step in (0, 0, -500, 10, -10_000, 1):
        t.ms += step
        stamps.append(c.tick())
    assert stamps == sorted(stamps) and len(set(stamps)) == len(stamps)


def test_the_counter_carries_into_the_next_millisecond():
    c = HybridClock("a", FakeTime(5))
    stamps = [c.tick() for _ in range(10_003)]
    assert stamps == sorted(stamps) and len(set(stamps)) == len(stamps)
    assert all(len(s) == len(stamps[0]) for s in stamps)  # fixed width: string order is clock order


def test_after_seeing_a_stamp_the_next_one_is_later():
    a, b = HybridClock("a", FakeTime(1_000)), HybridClock("b", FakeTime(9_000))  # b's clock runs ahead
    seen = b.tick()
    a.observe(seen)
    assert a.tick() > seen


def test_string_order_is_clock_order():
    rng = random.Random(7)
    stamps = [(rng.randrange(10**13), rng.randrange(10_000), rng.choice("abc")) for _ in range(2000)]
    assert sorted(stamps) == sorted(stamps, key=lambda s: hlc.encode(*s))


@pytest.mark.parametrize("stamp", [None, 5, "", "garbage", "0000000000000001-0000-", "1-2-3",
                                   hlc.encode(10**15, 0, "phone"), hlc.encode(1, 10_000, "x")])
def test_bad_or_far_future_stamps_are_refused(stamp):
    assert not hlc.valid(stamp, now_ms=1_000_000)


def stamp(ms, node="phone"):
    return hlc.encode(ms, 0, node)


@pytest.fixture
def ledger(app, user):
    with app.state.db.tx() as conn:
        yield Ledger(conn, app.state.core, app.state.clock), uuid.UUID(user.id)


NEW = {"kind": "expense", "category": "food", "person": None, "from_account": "bank", "to_account": None,
       "amount_paise": 2000, "occurred_on": "2026-12-15", "note": "chai", "said": ""}
ALL = {"what": stamp(100), "amount": stamp(100), "date": stamp(100), "note": stamp(100), "said": stamp(100)}


def test_a_later_write_wins_per_group_and_an_older_one_is_ignored(ledger):
    money, uid = ledger
    rid = uuid.uuid4()
    money.store.apply(money.entries, uid, rid, NEW, ALL)
    # the laptop fixed the amount at t=300; the phone's older edit of the amount (t=200) arrives later
    money.store.apply(money.entries, uid, rid, {"amount_paise": 3000}, {"amount": stamp(300, "laptop")})
    old = money.store.apply(money.entries, uid, rid, {"amount_paise": 2500, "note": "masala chai"},
                            {"amount": stamp(200), "note": stamp(200)})
    assert old.changed  # the note was newer
    assert (old.row["amount_paise"], old.row["note"]) == (3000, "masala chai")


def test_applying_the_same_change_twice_changes_nothing(ledger):
    money, uid = ledger
    rid = uuid.uuid4()
    first = money.store.apply(money.entries, uid, rid, NEW, ALL)
    again = money.store.apply(money.entries, uid, rid, NEW, ALL)
    assert not again.changed and again.row["seq"] == first.row["seq"]


def test_a_delete_beats_older_edits_and_keeps_its_tombstone(ledger):
    money, uid = ledger
    rid = uuid.uuid4()
    money.store.apply(money.entries, uid, rid, NEW, ALL)
    money.store.apply(money.entries, uid, rid, {"deleted": True}, {"deleted": stamp(500)})
    late = money.store.apply(money.entries, uid, rid, {"amount_paise": 9000}, {"amount": stamp(600)})
    assert late.row["deleted"] and late.row["amount_paise"] == 9000
    assert money.conn.execute("SELECT count(*) AS n FROM postings WHERE entry_id = %s", (rid,)).fetchone()["n"] == 0


def test_a_change_to_a_row_never_seen_is_not_a_new_row(ledger):
    money, uid = ledger
    with pytest.raises(NotFound):
        money.store.apply(money.entries, uid, uuid.uuid4(), {"deleted": True}, {"deleted": stamp(5)})


def test_every_group_written_needs_a_valid_stamp(ledger):
    money, uid = ledger
    with pytest.raises(BadRequest):
        money.store.apply(money.entries, uid, uuid.uuid4(), NEW, {**ALL, "note": "yesterday"})
    with pytest.raises(BadRequest):
        money.store.apply(money.entries, uid, uuid.uuid4(), {"colour": "red"}, ALL)


def test_changes_come_back_in_order(ledger):
    money, uid = ledger
    ids = [uuid.uuid4() for _ in range(5)]
    for rid in ids:
        money.store.apply(money.entries, uid, rid, NEW, ALL)
    money.store.apply(money.entries, uid, ids[0], {"note": "edited"}, {"note": stamp(900)})
    rows = money.store.changed_since(money.entries, uid, 2, 100)
    assert [r["id"] for r in rows] == ids[2:] + ids[:1]
    assert [r["seq"] for r in rows] == [3, 4, 5, 6]
