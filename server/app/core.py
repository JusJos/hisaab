"""The C++ core, loaded with ctypes: the server reads text and derives postings with exactly the code the phone
runs as WebAssembly, so the two can never disagree about what "dhai sau" means or how an entry balances."""
from __future__ import annotations

import ctypes
import json
from pathlib import Path
from typing import Any

from .errors import BadRequest


class Core:
    def __init__(self, lib: Path):
        if not lib.exists():
            raise RuntimeError(f"C++ core not built: {lib} (cmake -S core -B core/build && cmake --build core/build)")
        self._lib = ctypes.CDLL(str(lib))
        for name, args in (("hx_parse", [ctypes.c_char_p, ctypes.c_char_p]), ("hx_ask", [ctypes.c_char_p, ctypes.c_char_p]),
                           ("hx_postings", [ctypes.c_char_p]),
                           ("hx_format", [ctypes.c_longlong]), ("hx_version", [])):
            fn = getattr(self._lib, name)
            fn.argtypes, fn.restype = args, ctypes.c_char_p  # c_char_p results are copied out at once
        self.version = self._lib.hx_version().decode()

    def parse(self, text: str, context: dict[str, Any]) -> list[dict[str, Any]]:
        out = json.loads(self._lib.hx_parse(text.encode(), json.dumps(context).encode()))
        if "error" in out:
            raise BadRequest(out["error"], code="parse")
        return out["entries"]

    def ask(self, text: str, context: dict[str, Any]) -> dict[str, Any]:
        """Reads a question ("food pe kitna gaya is mahine") into a query: what, over which days, with which filters."""
        out = json.loads(self._lib.hx_ask(text.encode(), json.dumps(context).encode()))
        if "error" in out:
            raise BadRequest(out["error"], code="ask")
        return out

    def postings(self, entry: dict[str, Any]) -> list[dict[str, Any]]:
        """Validates an entry (the C++ factory) and returns its postings, which always sum to zero."""
        out = json.loads(self._lib.hx_postings(json.dumps(entry).encode()))
        if "error" in out:
            raise BadRequest(out["error"], code="invalid_entry")
        return out["postings"]

    def format(self, paise: int) -> str:
        return self._lib.hx_format(paise).decode()
