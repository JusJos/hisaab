/* Hisaab core, C interface. The same functions are called from the phone (WebAssembly, via cwrap)
 * and from the server (Python, via ctypes), so both sides read text and compute postings identically.
 *
 * Strings are UTF-8 JSON. A returned pointer belongs to the library and stays valid until the next call on
 * the same thread: copy it before calling again. Nothing here throws or aborts on bad input; errors come
 * back as {"error": "..."}.
 */
#ifndef HISAAB_H
#define HISAAB_H

#if defined(_WIN32) && defined(HISAAB_BUILD_SHARED)
#define HX_API __declspec(dllexport)
#else
#define HX_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* text: what the person typed or said. context: {"today": "2026-12-15", "cards": [{"id","name","aliases"}],
 * "people": ["Rohan"], "words": {"xyz": "food"}}. Returns {"entries": [ ... ]}. */
HX_API const char* hx_parse(const char* text, const char* context_json);

/* A question ("pichle mahine food pe kitna gaya?") read into a query: {"kind": "spent", "from": "2026-11-01",
 * "to": "2026-11-30", "period": "last_month", "category": "food", ...}. Same context as hx_parse. */
HX_API const char* hx_ask(const char* text, const char* context_json);

/* entry: {"kind": "expense", "amount_paise": 25000, "date": "...", "category": "travel", "from": "cash"}.
 * Returns {"postings": [{"account": "expense:travel", "paise": 25000}, ...]}, which always sum to zero. */
HX_API const char* hx_postings(const char* entry_json);

/* 12000050 -> "₹1,20,000.50" */
HX_API const char* hx_format(long long paise);

HX_API const char* hx_version(void);

#ifdef __cplusplus
}
#endif
#endif
