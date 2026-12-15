"""Hybrid logical clock (Kulkarni et al., 2014).

Each write is stamped so that "later" means the same thing on every device even when phone clocks disagree:
physical time when it moves forward, a counter when it doesn't (two writes in one millisecond, or a clock that
went backwards), and the largest clock ever seen from others, so a reply is always stamped after what it
replies to. Ties between devices break on the node id.

Encoded as fixed-width text, so comparing two clocks is comparing two strings: "0001765843200000-0000-<node>".
"""
from __future__ import annotations

import threading
import time
from typing import Callable

ZERO = "0000000000000000-0000-"


def encode(ms: int, counter: int, node: str) -> str:
    return f"{ms:016d}-{counter:04d}-{node}"


def decode(stamp: str) -> tuple[int, int, str]:
    ms, counter, node = stamp.split("-", 2)
    return int(ms), int(counter), node


def valid(stamp: object, now_ms: int | None = None, max_ahead_ms: int = 24 * 3600 * 1000) -> bool:
    """Well formed, and not absurdly far in the future (a phone whose clock says 2099 must not win every merge)."""
    if not isinstance(stamp, str) or len(stamp) < 23 or len(stamp) > 80:
        return False
    try:
        ms, counter, node = decode(stamp)
    except ValueError:
        return False
    if not node or counter < 0 or counter > 9999 or ms < 0:
        return False
    now = int(time.time() * 1000) if now_ms is None else now_ms
    return ms <= now + max_ahead_ms


class HybridClock:
    def __init__(self, node: str, now: Callable[[], int] = lambda: int(time.time() * 1000)):
        self.node, self._now = node, now
        self._ms, self._counter = 0, 0
        self._lock = threading.Lock()

    def tick(self) -> str:
        """A stamp for a local write."""
        with self._lock:
            now = self._now()
            if now > self._ms:
                self._ms, self._counter = now, 0
            else:
                self._counter += 1
            self._carry()
            return encode(self._ms, self._counter, self.node)

    def _carry(self) -> None:
        if self._counter > 9999:  # keep the fixed width (string order = clock order): borrow the next millisecond
            self._ms, self._counter = self._ms + 1, 0

    def observe(self, stamp: str) -> None:
        """Move past a stamp received from elsewhere, so the next local write is ordered after it."""
        ms, counter, _ = decode(stamp)
        with self._lock:
            now = self._now()
            top = max(now, self._ms, ms)
            if top == self._ms and top == ms:
                self._counter = max(self._counter, counter) + 1
            elif top == self._ms:
                self._counter += 1
            elif top == ms:
                self._counter = counter + 1
            else:
                self._counter = 0
            self._ms = top
            self._carry()
