#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "hisaab/fuzzy.hpp"
#include "hisaab/trie.hpp"

namespace hisaab {

// What a word (or phrase) can mean. One word may have several roles ("lent" is both Loan and Gave).
enum class Role : std::uint8_t {
    Number,       // value 1..99 ("pachaas", "fifty", "पचास")
    Multiplier,   // value 100 / 1000 / 1,00,000 / 1,00,00,000 ("sau", "hazaar", "lakh", "crore")
    CountedMultiplier,  // the same but only straight after a number ("50k", "2 cr"): "k" alone is "ke"
    Modifier,     // value in quarters added to the count: saade +2, sava +1, paune -1
    Quarters,     // a whole count in quarters: dedh 6 (1½), dhai 10 (2½)
    Currency,     // rs, rupaye, ₹
    DateWord,     // value: DateWordKind
    DateMarker,   // tarikh, th/st/nd/rd
    Month,        // 1..12
    Weekday,      // 0 = Monday .. 6 = Sunday
    Next, Last, Ago, After, In, DayUnit,
    Cue,          // value: Cue
    Post,         // value: Post (postposition / preposition)
    Relation,     // mummy, bhai, dost: a person
    Method,       // value: Method
    Category,     // value: index into kCategories
    Question,
    AskWord,      // a question only when no amount is said: "spending this week" vs "spending 200 on chai"
    And,          // and / aur: joins numbers ("two hundred and fifty") or separates entries
    Stop,         // filler, left out of notes
    Pronoun,      // value: the person role (1 to, 2 from, 3 by, 4 whose): "usne", "usko" = the person just named
    Measure,      // kg, months, baje: "3 kg", "7 baje" count something, they are not rupees
};

enum class DateWordKind : std::int32_t { Today, Kal, Parso, Yesterday, Tomorrow, DayBeforeYesterday, DayAfterTomorrow };

enum class Cue : std::int32_t {
    Spent, Gave, Took, Paid, Received, ToGive, ToTake, Owe, Owes, Loan, Return,
    Bill, Due, Must, Remind, Withdraw, Me, Afford,
};
inline constexpr int kCueCount = 18;

enum class Post : std::int32_t { Ko, Se, Ne, Ka, Pe, Me, To, From, For, On, At, By, With, Tak };

enum class Method : std::int32_t { Cash, Upi, Card, CreditCard, DebitCard, Bank };

struct CategoryInfo {
    const char* id;
    bool income;
};
inline constexpr CategoryInfo kCategories[] = {
    {"food", false},     {"groceries", false},  {"travel", false},       {"fuel", false},
    {"shopping", false}, {"bills", false},      {"rent", false},         {"health", false},
    {"entertainment", false}, {"education", false}, {"personal_care", false}, {"gifts", false},
    {"emi", false},      {"insurance", false},  {"investment", false},   {"other", false},
    {"salary", true},    {"refund", true},      {"cashback", true},      {"interest", true},
    {"income_other", true},
};
int category_index(std::string_view id);  // -1 if unknown
// Is this a category, and is it for income? Built-in ids ("food") or the user's own, which carry their kind in a
// prefix so every layer can check it without a lookup: "e:<key>" for spending, "i:<key>" for income (key: 1-64
// of A-Z a-z 0-9 - _). nullopt: not a category.
std::optional<bool> category_income(std::string_view id);

struct LexValue {
    Role role;
    std::int32_t value = 0;
    bool ambiguous_number = false;  // "do", "saath", "teen": also ordinary words; never an amount on their own
};

class Lexicon {
public:
    static const Lexicon& builtin();

    PhraseTrie<LexValue> phrases;
    // Category words of 4+ letters for typo matching: BK-tree id → (key, category index)
    BkTree fuzzy;
    std::vector<std::pair<std::string, int>> fuzzy_words;
    std::size_t entries = 0;
    int number_conflicts = 0;  // one key meaning two different numbers: must stay 0 (tested)

private:
    Lexicon();
};

}  // namespace hisaab
