#include "hisaab/ask.hpp"

#include <algorithm>
#include <charconv>
#include <initializer_list>
#include <set>

#include "hisaab/lexicon.hpp"
#include "hisaab/text.hpp"

namespace hisaab {

namespace {

// Words that shape a question, as lexicon keys (the same spelling skeleton the parser uses, so "mahine",
// "maheene" and "महीने" all match).
class Words {
public:
    Words(std::initializer_list<const char*> words) {
        for (const char* w : words) keys_.insert(lookup_key(normalise_word(w)));
    }
    bool has(const Token& t) const { return keys_.count(t.key) > 0; }

private:
    std::set<std::string> keys_;
};

const Words kThis{"is", "iss", "this", "current", "chalu", "yeh", "ye", "इस", "ये", "यह"};
const Words kLast{"last", "pichle", "pichhle", "pichla", "pichhla", "pichli", "previous", "prev", "पिछले", "पिछला", "पिछली"};
const Words kNext{"next", "agle", "agla", "agli", "coming", "aane", "upcoming", "अगले", "अगला", "आने"};
const Words kMonth{"month", "months", "mahina", "mahine", "mahino", "mahinon", "महीना", "महीने", "महीनों", "mnth"};
const Words kWeek{"week", "weeks", "hafta", "hafte", "hafton", "wk", "हफ़्ता", "हफ़्ते", "हफ्ता", "हफ्ते", "सप्ताह"};
const Words kYear{"year", "years", "saal", "sal", "varsh", "yr", "साल", "वर्ष"};
const Words kDays{"din", "days", "day", "दिन"};
const Words kToday{"aaj", "today", "आज"};
const Words kYesterday{"kal", "yesterday", "कल"};

const Words kAfford{"afford", "affordable", "sakta", "sakti", "sakte", "skta", "sakun", "सकता", "सकती", "सकते"};
const Words kCompare{"compare", "comparison", "vs", "versus", "mukabla", "mukable", "tulna", "than", "तुलना", "मुकाबले"};
const Words kTop{"top", "most", "sabse", "biggest", "highest", "where", "kahan", "kaha", "kidhar", "breakdown", "कहाँ", "कहां", "सबसे"};
const Words kAverage{"average", "avg", "daily", "roz", "rozana", "roj", "per", "औसत", "रोज़", "रोज", "रोज़ाना"};
const Words kDue{"due", "dena", "dene", "deni", "upcoming", "pending", "bill", "bills", "bharna", "bharne", "kab", "देना", "देने", "बिल", "कब"};
const Words kOwed{"owe", "owes", "owed", "udhar", "udhaar", "udhari", "lena", "lene", "leni", "baaki", "baki", "बाकी", "बाक़ी", "उधार", "लेना", "लेने"};
const Words kBalance{"balance", "bacha", "bache", "bachi", "bachaa", "have", "left", "worth", "networth", "remaining", "paisa", "paise",
                     "money", "funds", "बचा", "बचे", "बची", "बैलेंस", "पैसे", "पैसा"};
const Words kEarned{"earn", "earned", "earning", "earnings", "income", "kamaya", "kamai", "kamaai", "aaya", "aayi", "aaye", "aya", "ayi",
                    "mila", "mili", "mile", "received", "got", "credited", "कमाया", "कमाई", "आया", "आई", "आए", "मिला", "मिली"};
const Words kSpent{"spend", "spent", "spending", "kharcha", "kharch", "kharche", "kharchi", "gaya", "gaye", "gayi", "gya", "laga",
                   "lage", "lagi", "diya", "diye", "paid", "expense", "expenses", "खर्च", "खर्चा", "खर्चे", "गया", "गए", "लगा", "लगे", "दिया"};
const Words kList{"show", "list", "dikhao", "dikha", "entries", "transactions", "दिखाओ", "दिखा"};

int month_word(const Token& t) {
    const auto& lex = Lexicon::builtin();
    if (auto m = lex.phrases.longest(std::vector<std::string>{t.key}, 0); m.length == 1 && m.values)
        for (const LexValue& v : *m.values)
            if (v.role == Role::Month) return v.value;
    return 0;
}

// A whole number as written ("7", "2026"); 0 if it isn't one or is absurdly large (never undefined behaviour).
int small_int(std::string_view s) {
    int v = 0;
    const auto [end, ec] = std::from_chars(s.data(), s.data() + s.size(), v);
    return ec == std::errc() && end == s.data() + s.size() && v >= 0 && v < 100000 ? v : 0;
}

Date month_start(int y, int m) { return *Date::from_ymd(y, m, 1); }
Date month_end(int y, int m) { return *Date::from_ymd(y, m, Date::days_in_month(y, m)); }

}  // namespace

Query Asker::ask(std::string_view text, const ParseContext& ctx) const {
    Query q;
    const std::vector<Token> tokens = tokenize(text);
    auto any = [&](const Words& w) { return std::any_of(tokens.begin(), tokens.end(), [&](const Token& t) { return w.has(t); }); };

    // what the parser can read: category, person, account, an amount, a specific day
    static const Parser parser;
    const std::vector<ParseResult> parsed = parser.parse(text, ctx);
    const ParseResult* p = parsed.empty() ? nullptr : &parsed.front();
    if (p) {
        q.category = p->category;
        q.person = p->person;
        q.account = p->account;
        q.amount = p->amount;
    }
    const bool income_category = q.category && category_index(*q.category) >= 0 &&
                                 kCategories[category_index(*q.category)].income;

    // ---- what is asked (most specific first)
    const bool spent = any(kSpent), earned = any(kEarned) && !(q.category && !income_category);
    if (any(kAfford)) q.kind = "afford";
    else if (any(kCompare)) q.kind = "compare";
    else if (any(kAverage) && !any(kTop)) q.kind = "average";
    else if (any(kTop) && !q.category) q.kind = "top";
    else if (any(kOwed)) q.kind = "owed";
    else if (any(kDue) && !spent && !earned) q.kind = q.person ? "owed" : "due";
    else if ((any(kBalance) || (q.account && !q.category && !q.person)) && !spent && !earned) q.kind = "balance";
    else if (earned || income_category) q.kind = "earned";
    else if (any(kList)) q.kind = "list";
    else q.kind = "spent";
    if (q.kind == "afford" && !q.amount) q.kind = "balance";
    if (q.kind != "afford") q.amount.reset();  // "kitna 2 din me" is not an amount

    // ---- over which days
    const Date today = ctx.today;
    const int weekday = today.weekday();
    const Date monday = today.plus_days(-weekday);
    auto set = [&](Date from, Date to, std::string name) {
        q.from = from, q.to = to, q.period = std::move(name), q.period_said = true;
    };
    for (std::size_t i = 0; i < tokens.size(); ++i) {
        const Token& t = tokens[i];
        const Token* next = i + 1 < tokens.size() ? &tokens[i + 1] : nullptr;
        const bool last = kLast.has(t), cur = kThis.has(t), ahead = kNext.has(t);
        if ((last || cur || ahead) && next) {
            // "pichle 7 din", "last 3 months"
            if (last && next->kind == Token::Kind::Number && i + 2 < tokens.size()) {
                const int n = std::clamp(small_int(next->text), 1, 3650);
                const Token& unit = tokens[i + 2];
                if (kDays.has(unit)) set(today.plus_days(1 - n), today, "last_days");
                else if (kWeek.has(unit)) set(today.plus_days(1 - 7 * n), today, "last_days");
                else if (kMonth.has(unit)) {
                    int y = today.year(), m = today.month() - (n - 1);
                    while (m <= 0) m += 12, --y;
                    set(month_start(y, m), today, "last_days");
                }
                if (q.period_said) break;
            }
            if (kMonth.has(*next)) {
                if (last) {
                    const int y = today.month() == 1 ? today.year() - 1 : today.year(), m = today.month() == 1 ? 12 : today.month() - 1;
                    set(month_start(y, m), month_end(y, m), "last_month");
                } else if (cur) {
                    set(month_start(today.year(), today.month()), today, "this_month");
                } else {
                    const int y = today.month() == 12 ? today.year() + 1 : today.year(), m = today.month() % 12 + 1;
                    set(month_start(y, m), month_end(y, m), "next_month");
                }
                break;
            }
            if (kWeek.has(*next)) {
                if (last) set(monday.plus_days(-7), monday.plus_days(-1), "last_week");
                else if (cur) set(monday, today, "this_week");
                else set(monday.plus_days(7), monday.plus_days(13), "next_week");
                break;
            }
            if (kYear.has(*next)) {
                if (last) set(*Date::from_ymd(today.year() - 1, 1, 1), *Date::from_ymd(today.year() - 1, 12, 31), "last_year");
                else set(*Date::from_ymd(today.year(), 1, 1), today, "this_year");
                break;
            }
        }
        if (kToday.has(t)) {
            set(today, today, "today");
            break;
        }
        if (kYesterday.has(t)) {  // in a question about the past, "kal" is yesterday
            if (q.kind == "due") set(today, today.plus_days(1), "upcoming");
            else set(today.plus_days(-1), today.plus_days(-1), "yesterday");
            break;
        }
        if (const int m = month_word(t); m > 0 && t.kind == Token::Kind::Word) {
            int y = m <= today.month() ? today.year() : today.year() - 1;  // the latest such month, not a future one
            if (next && next->kind == Token::Kind::Number) {
                const int said = small_int(next->text);
                if (said >= 1900 && said <= 2200) y = said;
            }
            const Date end = month_end(y, m);
            set(month_start(y, m), end < today ? end : today, "month");
            break;
        }
    }
    if (!q.period_said && p && p->date_said) {
        q.from = q.to = p->date;
        q.period = "day";
        q.period_said = true;
    }
    if (!q.period_said) {  // the defaults: a month so far; now; the coming weeks
        if (q.kind == "balance" || q.kind == "owed" || q.kind == "afford") {
            q.from = q.to = today, q.period = "now";
        } else if (q.kind == "due") {
            q.from = today, q.to = today.plus_days(30), q.period = "upcoming";
        } else {
            q.from = month_start(today.year(), today.month()), q.to = today, q.period = "this_month";
        }
    }
    if (q.kind == "due") {  // what is due "this week" is the rest of it, from today
        if (q.period == "this_week") q.to = monday.plus_days(6);
        if (q.period == "this_month") q.to = month_end(today.year(), today.month());
        if (q.from < today) q.from = today;
        if (q.to < q.from) q.to = q.from;
    }
    if (q.kind == "compare") {
        // "compare with last month": last month is what this month is compared against
        if (q.period == "last_month") q.from = month_start(today.year(), today.month()), q.to = today, q.period = "this_month";
        if (q.period == "last_week") q.from = monday, q.to = today, q.period = "this_week";
        if (q.period == "last_year") q.from = *Date::from_ymd(today.year(), 1, 1), q.to = today, q.period = "this_year";
        const int len = q.to.serial() - q.from.serial();
        if (q.period == "this_month" || q.period == "month") {  // the same days of the month before: 1-15 Dec vs 1-15 Nov
            int y = q.from.year(), m = q.from.month() - 1;
            if (m == 0) m = 12, --y;
            const Date start = month_start(y, m);
            q.compare_from = start, q.compare_to = start.plus_days(std::min(len, Date::days_in_month(y, m) - 1));
        } else if (q.period == "this_week") {  // Monday to today, a week earlier
            q.compare_from = q.from.plus_days(-7), q.compare_to = q.to.plus_days(-7);
        } else if (q.period == "this_year") {
            q.compare_from = *Date::from_ymd(q.from.year() - 1, 1, 1);
            q.compare_to = q.compare_from->plus_days(len);
        } else {  // the same number of days just before
            q.compare_to = q.from.plus_days(-1), q.compare_from = q.from.plus_days(-1 - len);
        }
    }
    return q;
}

void Query::write(JsonWriter& w) const {
    w.begin_object();
    w.key("kind").value(kind);
    w.key("from").value(from.iso()).key("to").value(to.iso());
    w.key("period").value(period).key("period_said").value(period_said);
    w.key("compare_from");
    if (compare_from) w.value(compare_from->iso());
    else w.null();
    w.key("compare_to");
    if (compare_to) w.value(compare_to->iso());
    else w.null();
    w.key("category");
    if (category) w.value(*category);
    else w.null();
    w.key("person");
    if (person) w.value(*person);
    else w.null();
    w.key("account");
    if (account) {
        w.begin_object().key("kind").value(account->kind).key("card_id");
        if (account->id.empty()) w.null();
        else w.value(account->id);
        w.end_object();
    } else {
        w.null();
    }
    w.key("amount_paise");
    if (amount) w.value(amount->paise());
    else w.null();
    w.end_object();
}

}  // namespace hisaab
