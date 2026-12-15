// Questions read into queries: every case in shared/ask-cases.json (the app and the server compute the
// answers from these queries and are tested on the same file).
#include <fstream>
#include <sstream>

#include "check.hpp"
#include "hisaab/ask.hpp"
#include "hisaab/hisaab.h"
#include "hisaab/parser.hpp"

using namespace hisaab;

namespace {

Json load_cases() {
    std::ifstream in(HISAAB_SHARED_DIR "/ask-cases.json", std::ios::binary);
    std::stringstream ss;
    ss << in.rdbuf();
    auto j = parse_json(ss.str());
    CHECK(j.has_value());
    return j ? *j : Json{};
}

ParseContext context(const Json& all) {
    ParseContext ctx;
    ctx.today = *Date::parse_iso(all.str("today"));
    for (const Json& c : all.get("cards")->items) {
        ParseContext::Card card{std::string(c.str("id")), std::string(c.str("name")), {}};
        for (const Json& a : c.get("aliases")->items) card.aliases.push_back(a.s);
        ctx.cards.push_back(card);
    }
    for (const char* list : {"entries", "plans"})
        for (const Json& e : all.get(list)->items)
            if (!e.str("person").empty()) ctx.people.emplace_back(e.str("person"));
    return ctx;
}

}  // namespace

TEST(questions_become_the_shared_queries) {
    const Json all = load_cases();
    const ParseContext ctx = context(all);
    const Asker asker;
    const Parser parser;
    for (const Json& c : all.get("cases")->items) {
        const std::string text(c.str("text"));
        // the input bar shows an answer only for what the parser calls a question
        const auto parsed = parser.parse(text, ctx);
        if (parsed.size() != 1 || parsed[0].intent != "question")
            check::fail(__FILE__, __LINE__, "\"" + text + "\" is not read as a question");
        ++check::checks();
        const Query q = asker.ask(text, ctx);
        JsonWriter w;
        q.write(w);
        const Json got = *parse_json(w.str());
        for (const auto& [key, want] : c.get("query")->fields) {
            std::string have;
            if (key == "account") have = q.account ? q.account->kind : "";
            else if (key == "amount_paise") have = q.amount ? std::to_string(q.amount->paise()) : "";
            else have = std::string(got.str(key));
            const std::string expect = want.type == Json::Type::String ? want.s : std::to_string(want.i);
            if (have != expect) check::fail(__FILE__, __LINE__, "\"" + text + "\" " + key + ": got " + have + ", want " + expect);
            ++check::checks();
        }
    }
}

TEST(questions_over_the_c_api) {
    const char* out = hx_ask("pichle mahine food pe kitna gaya?", R"({"today":"2026-12-15"})");
    const auto j = parse_json(out);
    CHECK(j.has_value());
    CHECK_EQ(std::string(j->str("kind")), std::string("spent"));
    CHECK_EQ(std::string(j->str("from")), std::string("2026-11-01"));
    CHECK_EQ(std::string(j->str("category")), std::string("food"));
    CHECK(std::string(hx_ask("x", "{}")).find("error") != std::string::npos);
}

TEST(january_last_month_is_december) {
    ParseContext ctx;
    ctx.today = *Date::from_ymd(2027, 1, 10);
    const Query q = Asker{}.ask("last month spend", ctx);
    CHECK_EQ(q.from.iso(), std::string("2026-12-01"));
    CHECK_EQ(q.to.iso(), std::string("2026-12-31"));
    const Query c = Asker{}.ask("compare", ctx);
    CHECK_EQ(c.compare_from->iso(), std::string("2026-12-01"));
    CHECK_EQ(c.compare_to->iso(), std::string("2026-12-10"));
    const Query d = Asker{}.ask("december me kitna kharcha", ctx);  // a month not yet come this year: last year's
    CHECK_EQ(d.from.iso(), std::string("2026-12-01"));
}
