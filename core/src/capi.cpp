#include "hisaab/hisaab.h"

#include <string>

#include "hisaab/ask.hpp"
#include "hisaab/json.hpp"
#include "hisaab/ledger.hpp"
#include "hisaab/parser.hpp"

using namespace hisaab;

namespace {

thread_local std::string g_out;

const char* error(std::string_view message) {
    JsonWriter w;
    w.begin_object().key("error").value(message).end_object();
    g_out = w.str();
    return g_out.c_str();
}

constexpr std::size_t kMaxText = 2000;  // a line someone typed, not a document

}  // namespace

extern "C" const char* hx_parse(const char* text, const char* context_json) {
    if (!text || !context_json) return error("text and context are required");
    const std::string_view t(text);
    if (t.size() > kMaxText) return error("text is too long");
    const auto j = parse_json(context_json);
    if (!j) return error("context is not valid JSON");
    const auto ctx = ParseContext::from_json(*j);
    if (!ctx) return error("context needs \"today\" as YYYY-MM-DD");
    static const Parser parser;
    JsonWriter w;
    w.begin_object().key("entries").begin_array();
    for (const ParseResult& r : parser.parse(t, *ctx)) r.write(w);
    w.end_array().end_object();
    g_out = w.str();
    return g_out.c_str();
}

extern "C" const char* hx_ask(const char* text, const char* context_json) {
    if (!text || !context_json) return error("text and context are required");
    const std::string_view t(text);
    if (t.size() > kMaxText) return error("text is too long");
    const auto j = parse_json(context_json);
    if (!j) return error("context is not valid JSON");
    const auto ctx = ParseContext::from_json(*j);
    if (!ctx) return error("context needs \"today\" as YYYY-MM-DD");
    static const Asker asker;
    JsonWriter w;
    asker.ask(t, *ctx).write(w);
    g_out = w.str();
    return g_out.c_str();
}

extern "C" const char* hx_postings(const char* entry_json) {
    if (!entry_json) return error("entry is required");
    const auto j = parse_json(entry_json);
    if (!j) return error("entry is not valid JSON");
    std::string why;
    const auto entry = Entry::from_json(*j, why);
    if (!entry) return error(why);
    JsonWriter w;
    w.begin_object().key("kind").value(entry->kind()).key("postings").begin_array();
    for (const Posting& p : entry->postings())
        w.begin_object().key("account").value(p.account.path()).key("paise").value(p.amount.paise()).end_object();
    w.end_array().end_object();
    g_out = w.str();
    return g_out.c_str();
}

extern "C" const char* hx_format(long long paise) {
    g_out = Money::from_paise(paise).format();
    return g_out.c_str();
}

extern "C" const char* hx_version(void) { return "hisaab-core 0.1.0"; }
