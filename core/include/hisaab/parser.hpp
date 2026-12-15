#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "hisaab/date.hpp"
#include "hisaab/json.hpp"
#include "hisaab/money.hpp"

namespace hisaab {

// What the phone knows that the parser can't: today's date, your cards, people you've used, and the words
// you've taught it ("xyz" means food).
struct ParseContext {
    Date today;
    struct Card {
        std::string id, name;
        std::vector<std::string> aliases;
    };
    std::vector<Card> cards;
    std::vector<std::string> people;
    std::vector<std::pair<std::string, std::string>> words;  // your word → category id

    static std::optional<ParseContext> from_json(const Json& j);  // {"today": "...", "cards": [...], ...}
};

// The parser's reading of one entry. It never invents a value: whatever it could not read is listed in
// `missing`, and whatever it read with doubt is flagged, so the app asks instead of guessing.
struct ParseResult {
    // expense, income, withdraw, bill_due, bill_paid, owe, owed, lend, borrow, repay, collect, pay_to,
    // receive_from, question, unknown
    std::string intent = "unknown";
    std::optional<Money> amount;
    bool amount_ambiguous = false;  // more than one number could be the amount; the app highlights it
    std::optional<std::string> category;
    std::string category_source;  // "yours", "words", "spelling" (a typo match), or ""
    std::vector<std::string> category_alternatives;
    std::string note;  // "Rapido", "Chai"
    std::optional<std::string> person;
    struct Account {
        std::string kind;  // cash, upi, card, bank
        std::string id;    // one of your cards, if it matched
        std::string hint;  // the word before "card" ("hdfc") when no card matched
    };
    std::optional<Account> account;
    Date date;
    bool date_said = false;
    bool future = false;
    std::vector<std::string> missing;
    struct Span {
        std::uint32_t begin, end;  // UTF-16 offsets
        std::string role;          // amount, date, category, person, account
    };
    std::vector<Span> spans;

    void write(JsonWriter& w) const;
};

class Parser {
public:
    // One line can hold several entries: "chai 20, samosa 30" or "petrol 500 aur chai 20".
    std::vector<ParseResult> parse(std::string_view text, const ParseContext& ctx) const;
};

}  // namespace hisaab
