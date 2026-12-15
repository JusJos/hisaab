#pragma once
#include <optional>
#include <string>
#include <string_view>

#include "hisaab/parser.hpp"

namespace hisaab {

// A question about your money, read into an exact query (Interpreter): what to compute, over which days, for
// which category / person / account. The app and the server run the query against the books; nothing here
// guesses an answer, and the query is shown alongside it ("Food · 1–15 Dec") so a misread is visible.
struct Query {
    // spent, earned, balance, top, compare, average, due, owed, afford, list
    std::string kind = "spent";
    Date from, to;
    // today, yesterday, this_week, last_week, this_month, last_month, this_year, last_year, last_days, month,
    // day, next_week, next_month, upcoming, now
    std::string period = "this_month";
    bool period_said = false;
    std::optional<Date> compare_from, compare_to;  // compare: the period before
    std::optional<std::string> category, person;
    std::optional<ParseResult::Account> account;
    std::optional<Money> amount;  // afford: "can I afford 5000?"

    void write(JsonWriter& w) const;
};

class Asker {
public:
    Query ask(std::string_view text, const ParseContext& ctx) const;
};

}  // namespace hisaab
