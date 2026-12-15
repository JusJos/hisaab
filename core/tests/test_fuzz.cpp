// Random input must never crash the parser or make it say something impossible. Inputs mix real words from
// every role, digits, symbols, Devanagari and raw bytes (including invalid UTF-8).
#include <random>

#include "check.hpp"
#include "hisaab/hisaab.h"
#include "hisaab/json.hpp"
#include "hisaab/parser.hpp"
#include "hisaab/text.hpp"

using namespace hisaab;

namespace {

const char* kPieces[] = {
    "chai", "250", "50k", "1,20,000.50", "₹", "rs", "kal", "parso", "ko", "se", "ne", "ka", "dene", "hain",
    "Rohan", "mummy", "udhaar", "wapas", "diye", "liye", "mile", "bill", "card", "hdfc", "upi", "cash", "sau",
    "hazaar", "lakh", "dhai", "saade", "sava", "paune", "do", "saath", "pachaas", "and", "aur", ",", "?", "/",
    "-", "5th", "20", "tarikh", "jan", "agle", "somvar", "din", "pehle", "baad", "kitna", "afford", "salary",
    "रैपिडो", "चाय", "के", "दो", "सौ", "हज़ार", "२५०", "atm", "nikale", "bharna", "due", "owes", "me", "owe",
    "\xFF", "\xE0\xA4", "\xF0\x9F\x98\x80", "\n", "  ", "k", "cr", "999999999999999", "0", "0.5", "31", "feb",
};

}  // namespace

TEST(random_input_never_breaks_the_parser) {
    std::mt19937 rng(2026);
    const Parser p;
    ParseContext c;
    c.today = *Date::from_ymd(2026, 12, 15);
    c.cards.push_back({"c1", "HDFC Millennia", {"hdfc"}});
    int impossible = 0;
    for (int i = 0; i < 30000; ++i) {
        std::string text;
        const int n = 1 + static_cast<int>(rng() % 12);
        for (int k = 0; k < n; ++k) {
            if (rng() % 10 == 0) {
                text += static_cast<char>(rng() % 256);  // a raw byte
            } else {
                text += kPieces[rng() % std::size(kPieces)];
                text += rng() % 4 ? " " : "";
            }
        }
        std::uint32_t length = 0;
        for (const Token& t : tokenize(text)) length = std::max(length, t.end);
        for (const ParseResult& r : p.parse(text, c)) {
            if (r.amount && (r.amount->paise() <= 0 || r.amount->paise() > Money::kMaxPaise)) ++impossible;
            if (r.date.year() < 2020 || r.date.year() > 2030) ++impossible;
            for (const auto& s : r.spans)
                if (s.begin >= s.end || s.end > length) ++impossible;
        }
    }
    CHECK_EQ(impossible, 0);
}

TEST(the_c_interface_always_answers_json) {
    std::mt19937 rng(9);
    int broken = 0;
    for (int i = 0; i < 3000; ++i) {
        std::string text;
        for (int k = 0; k < 6; ++k) text += kPieces[rng() % std::size(kPieces)] + std::string(" ");
        if (!parse_json(hx_parse(text.c_str(), R"({"today":"2026-12-15"})"))) ++broken;
    }
    CHECK_EQ(broken, 0);
    CHECK(parse_json(hx_parse("chai 20", "not json"))->get("error"));
    CHECK(parse_json(hx_parse("chai 20", R"({"today":"yesterday"})"))->get("error"));
    CHECK(parse_json(hx_parse(std::string(5000, 'a').c_str(), R"({"today":"2026-12-15"})"))->get("error"));
    CHECK(parse_json(hx_postings("{}"))->get("error"));
    CHECK_EQ(std::string(hx_format(12000050)), std::string("₹1,20,000.50"));
}
