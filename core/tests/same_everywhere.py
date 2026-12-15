"""The phone (WebAssembly) and the server (shared library) must read every sentence identically.

python same_everywhere.py <hisaab.dll|libhisaab.so> <build-wasm/hisaab.mjs>
Parses the same sentences (plus random mixes of them) with both builds and compares the JSON byte for byte.
"""
import ctypes
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path

SENTENCES = [
    "250 spent on rapido", "chai ke 210", "salary 50k aayi", "received 50 k salary", "hdfc card ka 30k bill 5 ko",
    "Rohan ko 4000 dene hain 20 ko", "kal petrol 500 aur chai 20", "dhai sau ka petrol", "swiggy 450 upi",
    "mummy ko 2000 diye", "Rohan se 500 udhaar liye", "Rohan owes me 500", "2000 nikale atm se",
    "bijli ka bill 1200 bharna hai 10 tarikh tak", "is mahine food pe kitna gaya?", "can I afford 3k shoes?",
    "रैपिडो 250", "चाय के 20 रुपये", "दो सौ पचास का पेट्रोल", "agle somvar Rohan ko 1000 dene hain",
    "25/12 cake 900", "saade teen hazaar ka phone recharge", "two hundred and fifty on chai", "rapdio 120",
    "😀 chai ÿ 20", "", "   ", "₹", "1,20,000.50",
]
TODAY = "2026-12-15"


def main(lib_path: str, wasm_module: str) -> int:
    lib = ctypes.CDLL(str(Path(lib_path).resolve()))
    lib.hx_parse.restype = ctypes.c_char_p
    lib.hx_parse.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
    rng = random.Random(1)
    words = " ".join(SENTENCES).split()
    sentences = SENTENCES + [" ".join(rng.choice(words) for _ in range(rng.randint(1, 8))) for _ in range(500)]
    context = json.dumps({"today": TODAY}).encode()
    native = [json.loads(lib.hx_parse(s.encode(), context)) for s in sentences]

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "sentences.json"
        path.write_text(json.dumps(sentences, ensure_ascii=False), encoding="utf-8")
        here = Path(__file__).parent
        out = subprocess.run(["node", str(here / "wasm_parse.mjs"), wasm_module, str(path), TODAY],
                             capture_output=True, text=True, encoding="utf-8", check=True).stdout
    wasm = json.loads(out)

    different = [(s, n, w) for s, n, w in zip(sentences, native, wasm) if n != w]
    for s, n, w in different[:3]:
        print(f"DIFFERENT: {s!r}\n  native {n}\n  wasm   {w}")
    print(f"{len(sentences)} sentences, {len(different)} different")
    return 1 if different else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2]))
