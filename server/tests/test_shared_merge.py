"""The server and the app merge with the same rule: both run shared/merge-cases.json."""
import json

import pytest

from app.config import ROOT
from app.core import Core
from app.money import CATEGORIES
from app.store import Cards, Entries, Plans, Words, merge

SHARED = json.loads((ROOT / "shared" / "merge-cases.json").read_text(encoding="utf-8"))
ENTITIES = {"entries": Entries(core=None), "cards": Cards(), "words": Words(set(CATEGORIES["expense"])),
            "plans": Plans(set(CATEGORIES["expense"]))}


@pytest.mark.parametrize("name", list(SHARED["entities"]))
def test_groups_are_the_shared_ones(name):
    e = ENTITIES[name]
    assert {g: list(cols) for g, cols in e.groups.items()} == SHARED["entities"][name]["groups"]
    assert e.defaults == SHARED["entities"][name]["defaults"]


@pytest.mark.parametrize("case", SHARED["cases"], ids=[c["name"] for c in SHARED["cases"]])
def test_merge_case(case):
    s = SHARED["stamps"]
    current = None
    if case["current"]:
        current = {**case["current"]["row"], "clock": {g: s[v] for g, v in case["current"]["clock"].items()}}
    row, clock, changed = merge(ENTITIES[case["entity"]], current, case["values"],
                                {g: s[v] for g, v in case["stamps"].items()})
    assert changed == case["changed"]
    assert {k: row.get(k) for k in case["row"]} == case["row"]
    assert clock == {g: s[v] for g, v in case["clock"].items()}
