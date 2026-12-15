// The parser is a pipeline of small recognizers (Chain of Responsibility). Each one looks at the words nobody
// has claimed yet, claims the ones it understands and records what they mean:
//
//   lexicon lookup → dates → amount → account → person → category words → intent → category → date → note
//
// Dates go before the amount so "20" in "20 ko" (on the 20th) is never read as ₹20. The intent comes late
// because it depends on everything else ("Rohan ko 500 diye" is a payment to a person, "chai 500 diye" is
// an expense), and the date is resolved last because "kal" means yesterday for a spend and tomorrow for a
// bill that is due.
#include "hisaab/parser.hpp"

#include <algorithm>
#include <array>
#include <limits>
#include <memory>

#include "hisaab/fuzzy.hpp"
#include "hisaab/lexicon.hpp"
#include "hisaab/text.hpp"

namespace hisaab {
namespace {

// A word or a phrase after lexicon lookup: "dene hain" is one unit, "4000" is one unit.
struct Unit {
    std::uint32_t begin = 0, end = 0;
    std::string key, raw;
    std::vector<LexValue> roles;
    bool number = false;  // written with digits
    bool integer = false;
    std::optional<Money> value;
    bool symbol = false;
    bool glued = false;
    bool capitalised = false;
    bool devanagari = false;
    std::string claim;  // who took it
    mutable int fuzzy = -2;  // spelling_match's answer, kept: -2 not asked yet, -1 none, else the category

    bool has(Role r) const {
        return std::any_of(roles.begin(), roles.end(), [&](const LexValue& v) { return v.role == r; });
    }
    std::optional<std::int32_t> get(Role r) const {
        for (const LexValue& v : roles)
            if (v.role == r) return v.value;
        return std::nullopt;
    }
    bool post(Post p) const {
        return std::any_of(roles.begin(), roles.end(),
                           [&](const LexValue& v) { return v.role == Role::Post && v.value == static_cast<int>(p); });
    }
    bool cue(Cue c) const {
        return std::any_of(roles.begin(), roles.end(),
                           [&](const LexValue& v) { return v.role == Role::Cue && v.value == static_cast<int>(c); });
    }
    bool is_symbol(std::string_view s) const { return symbol && key == s; }
    bool word() const { return !number && !symbol; }
    bool unknown() const { return word() && roles.empty() && claim.empty(); }
    bool numberish() const {
        return number || has(Role::Number) || has(Role::Multiplier) || has(Role::Modifier) || has(Role::Quarters);
    }
    // The day number in "20 ko" / "5th": an integer 1..31 with no decimals.
    int day() const {
        if (!number || !integer || !value) return 0;
        const std::int64_t p = value->paise();
        return p % 100 == 0 && p >= 100 && p <= 3100 ? static_cast<int>(p / 100) : 0;
    }
};

std::vector<Unit> make_units(const std::vector<Token>& toks) {
    const Lexicon& lex = Lexicon::builtin();
    std::vector<std::string> keys;
    keys.reserve(toks.size());
    for (const Token& t : toks) keys.push_back(t.kind == Token::Kind::Word ? t.key : std::string());
    std::vector<Unit> units;
    for (std::size_t i = 0; i < toks.size();) {
        const Token& t = toks[i];
        Unit u;
        std::size_t len = 1;
        if (t.kind == Token::Kind::Word) {
            if (const auto m = lex.phrases.longest(keys, i); m.length > 0) {
                len = m.length;
                u.roles = *m.values;
            }
        } else if (t.kind == Token::Kind::Number) {
            u.number = true;
            u.value = Money::parse(t.text);
            u.integer = t.text.find('.') == std::string::npos;
        } else {
            u.symbol = true;
            if (t.text == "\xE2\x82\xB9") u.roles.push_back({Role::Currency, 0});
        }
        for (std::size_t k = i; k < i + len; ++k) {
            if (k > i) u.key += ' ', u.raw += ' ';
            u.key += toks[k].key;
            u.raw += toks[k].raw;
        }
        u.begin = t.begin;
        u.end = toks[i + len - 1].end;
        u.glued = t.glued;
        u.capitalised = t.capitalised;
        u.devanagari = t.devanagari;
        units.push_back(std::move(u));
        i += len;
    }
    return units;
}

struct DateExpr {
    enum class Kind { None, Offset, Kal, Parso, DayOfMonth, DayMonth, Weekday, Days } kind = Kind::None;
    int offset = 0;               // Offset: days from today
    int day = 0, month = 0, year = 0;
    int weekday = 0, direction = 0;  // direction: -1 last, +1 next, 0 not said
    int days = 0;                 // Days: signed count ("3 din pehle" = -3)
    std::uint32_t begin = 0, end = 0;
};

struct CategoryFound {
    int unit;
    std::string id;  // built-in ("food") or the user's own ("e:...", "i:...")
    bool income;
    int priority;  // 0 your words, 1 built-in words, 2 spelling match
};

enum class PersonRole { None, Recipient, Source, Subject, Owner };

// Everything the recognizers share while reading one entry.
struct Sentence {
    Sentence(const ParseContext& c, std::vector<Unit>& u, std::size_t f, std::size_t t) : ctx(c), units(u), from(f), to(t) {}
    const ParseContext& ctx;
    std::vector<Unit>& units;
    std::size_t from, to;  // this entry's units: [from, to)
    ParseResult r;
    DateExpr date;
    std::array<bool, kCueCount> cues{};
    bool question = false;
    int person_unit = -1;
    PersonRole person_role = PersonRole::None;
    std::vector<CategoryFound> categories;
    int category_unit = -1;
    std::string previous_person;  // named in the entry before: "usne" / "usko" mean them

    bool cue(Cue c) const { return cues[static_cast<std::size_t>(c)]; }
    Unit* at(std::size_t i) { return i >= from && i < to ? &units[i] : nullptr; }
    void claim(std::size_t i, const char* who) {
        if (i >= from && i < to && units[i].claim.empty()) units[i].claim = who;
    }
    void span(std::uint32_t b, std::uint32_t e, const char* role) { r.spans.push_back({b, e, role}); }
};

class Recognizer {
public:
    virtual ~Recognizer() = default;
    virtual void run(Sentence& s) const = 0;
};

// ---------------------------------------------------------------------------------------------------- dates

class DateRecognizer final : public Recognizer {
public:
    void run(Sentence& s) const override {
        for (std::size_t i = s.from; i < s.to && s.date.kind == DateExpr::Kind::None; ++i) {
            Unit& u = s.units[i];
            if (!u.claim.empty()) continue;
            if (auto w = u.get(Role::DateWord)) {
                word(s, i, static_cast<DateWordKind>(*w));
            } else if (u.day() > 0) {
                number(s, i);
            } else if (auto m = u.get(Role::Month)) {
                if (Unit* n = s.at(i + 1); n && n->day() > 0 && n->claim.empty()) {
                    set_day_month(s, i, i + 1, n->day(), *m);
                    year_after(s, i + 2);
                }
            } else if (auto wd = u.get(Role::Weekday)) {
                DateExpr& d = s.date;
                d.kind = DateExpr::Kind::Weekday;
                d.weekday = *wd;
                d.begin = u.begin;
                d.end = u.end;
                if (Unit* p = s.at(i - 1); p && p->claim.empty() && (p->has(Role::Next) || p->has(Role::Last))) {
                    d.direction = p->has(Role::Next) ? 1 : -1;
                    d.begin = p->begin;
                    s.claim(i - 1, "date");
                }
                s.claim(i, "date");
                claim_trailing_post(s, i + 1);
            }
        }
        if (s.date.kind != DateExpr::Kind::None) s.span(s.date.begin, s.date.end, "date");
    }

private:
    static void word(Sentence& s, std::size_t i, DateWordKind w) {
        DateExpr& d = s.date;
        switch (w) {
            case DateWordKind::Today: d.kind = DateExpr::Kind::Offset; d.offset = 0; break;
            case DateWordKind::Yesterday: d.kind = DateExpr::Kind::Offset; d.offset = -1; break;
            case DateWordKind::Tomorrow: d.kind = DateExpr::Kind::Offset; d.offset = 1; break;
            case DateWordKind::DayBeforeYesterday: d.kind = DateExpr::Kind::Offset; d.offset = -2; break;
            case DateWordKind::DayAfterTomorrow: d.kind = DateExpr::Kind::Offset; d.offset = 2; break;
            case DateWordKind::Kal: d.kind = DateExpr::Kind::Kal; break;
            case DateWordKind::Parso: d.kind = DateExpr::Kind::Parso; break;
        }
        d.begin = s.units[i].begin;
        d.end = s.units[i].end;
        s.claim(i, "date");
        claim_trailing_post(s, i + 1);
    }

    // "20 ko", "5th", "20 tarikh", "5 jan", "5/1", "5-1-2027", "3 din pehle", "2 din baad", "on 5"
    static void number(Sentence& s, std::size_t i) {
        Unit& u = s.units[i];
        const int n = u.day();
        Unit* next = s.at(i + 1);
        Unit* prev = s.at(i - 1);
        auto free = [](Unit* x) { return x && x->claim.empty(); };

        // 5/1, 5/1/2027, 5-1-2027 (day first, as written in India): all glued together
        if (free(next) && next->glued && (next->is_symbol("/") || next->is_symbol("-"))) {
            Unit* m = s.at(i + 2);
            if (free(m) && m->glued && m->number && m->integer && m->value) {
                const std::int64_t mp = m->value->paise();
                if (mp % 100 == 0 && mp >= 100 && mp <= 1200) {
                    set_day_month(s, i, i + 2, n, static_cast<int>(mp / 100));
                    s.claim(i + 1, "date");
                    Unit* sep = s.at(i + 3);
                    Unit* y = s.at(i + 4);
                    if (free(sep) && sep->glued && sep->key == next->key && free(y) && y->glued && y->number) {
                        int year = static_cast<int>(y->value ? y->value->paise() / 100 : 0);
                        if (year < 100) year += 2000;
                        s.date.year = year;
                        s.date.end = y->end;
                        s.claim(i + 3, "date");
                        s.claim(i + 4, "date");
                    }
                    return;
                }
            }
        }
        if (free(next) && next->has(Role::Month)) {  // 5 jan [2027]
            set_day_month(s, i, i + 1, n, *next->get(Role::Month));
            year_after(s, i + 2);
            claim_trailing_post(s, i + 2);
            return;
        }
        if (free(next) && next->has(Role::DateMarker) && (next->glued || *next->get(Role::DateMarker) == 0)) {
            // 5th / 20 tarikh [ko] / 5th jan
            if (Unit* m = s.at(i + 2); free(m) && m->has(Role::Month)) {
                set_day_month(s, i, i + 2, n, *m->get(Role::Month));
                s.claim(i + 1, "date");
                year_after(s, i + 3);
                return;
            }
            set_day(s, i, i + 1, n);
            claim_trailing_post(s, i + 2);
            return;
        }
        if (free(next) && (next->post(Post::Ko) || next->post(Post::Tak))) {  // 20 ko, 20 tak
            set_day(s, i, i + 1, n);
            return;
        }
        if (free(next) && next->has(Role::DayUnit)) {  // 3 din pehle, 2 days ago, 2 din baad
            Unit* dir = s.at(i + 2);
            if (free(dir) && (dir->has(Role::Ago) || dir->has(Role::After))) {
                set_days(s, i, i + 2, dir->has(Role::Ago) ? -n : n);
                return;
            }
            if (free(prev) && prev->has(Role::In)) {  // in 2 days
                set_days(s, i - 1, i + 1, n);
                return;
            }
        }
        // "on 5" / "by 5": only at the end, or before a month, so "200 on 5 samosas" stays an amount
        if (free(prev) && (prev->post(Post::On) || prev->post(Post::By)) && (i + 1 >= s.to)) {
            set_day(s, i - 1, i, n);
        }
    }

    static void year_after(Sentence& s, std::size_t i) {
        if (Unit* y = s.at(i); y && y->claim.empty() && y->number && y->integer && y->value) {
            const std::int64_t v = y->value->paise() / 100;
            if (v >= 1900 && v <= 2200) {
                s.date.year = static_cast<int>(v);
                s.date.end = y->end;
                s.claim(i, "date");
            }
        }
    }

    static void claim_trailing_post(Sentence& s, std::size_t i) {
        if (Unit* p = s.at(i); p && p->claim.empty() && (p->post(Post::Ko) || p->has(Role::DateMarker)))
            s.claim(i, "date");
    }

    static void set_day(Sentence& s, std::size_t a, std::size_t b, int day) {
        s.date.kind = DateExpr::Kind::DayOfMonth;
        s.date.day = day;
        cover(s, a, b);
    }
    static void set_day_month(Sentence& s, std::size_t a, std::size_t b, int day, int month) {
        s.date.kind = DateExpr::Kind::DayMonth;
        s.date.day = day;
        s.date.month = month;
        cover(s, a, b);
    }
    static void set_days(Sentence& s, std::size_t a, std::size_t b, int days) {
        s.date.kind = DateExpr::Kind::Days;
        s.date.days = days;
        cover(s, a, b);
    }
    static void cover(Sentence& s, std::size_t a, std::size_t b) {
        s.date.begin = s.units[a].begin;
        s.date.end = s.units[b].end;
        for (std::size_t k = a; k <= b; ++k) s.claim(k, "date");
    }
};

// --------------------------------------------------------------------------------------------------- amount

struct AmountGroup {
    std::size_t first = 0, end = 0;  // units [first, end)
    std::int64_t paise = 0;
    bool digits = false, multiplier = false, fraction = false;
    int words = 0;
    bool all_ambiguous = true;
};

// Reads one number starting at unit i: "2,500", "50k", "1.5 lakh", "2 hazaar 500", "dhai sau", "saade teen
// hazaar", "two hundred and fifty", "two fifty". Counts are kept in paise so halves and quarters stay exact
// (saade = +½, sava = +¼, paune = -¼, dedh = 1½, dhai = 2½), and multipliers must get smaller as the number
// goes on (lakh, then hazaar, then sau).
std::optional<AmountGroup> read_amount(const Sentence& s, std::size_t i) {
    AmountGroup g;
    g.first = i;
    std::int64_t total = 0, cur = 0;
    bool cur_set = false, after_hundred = false;
    int word_value = -1;  // the last number word, for "twenty five" and "two fifty"
    int modifier = 0;
    std::int64_t last_multiplier = std::numeric_limits<std::int64_t>::max();
    std::size_t count_start = i, end = i;
    std::size_t j = i;
    for (; j < s.to; ++j) {
        const Unit& u = s.units[j];
        if (!u.claim.empty()) break;
        if (u.number) {
            if (!u.value || modifier != 0 || (cur_set && !after_hundred)) break;
            if (cur_set) {
                cur += u.value->paise();
                after_hundred = false;
            } else {
                cur = u.value->paise();
                cur_set = true;
                count_start = j;
            }
            word_value = -1;
            g.digits = true;
            end = j + 1;
        } else if (auto n = u.get(Role::Number)) {
            const LexValue* lv = nullptr;
            for (const LexValue& v : u.roles)
                if (v.role == Role::Number) lv = &v;
            if (cur_set && after_hundred) {  // two hundred fifty (seven)
                cur += *n * 100;
                after_hundred = false;
                word_value = *n >= 20 && *n % 10 == 0 ? *n : -1;
            } else if (cur_set && word_value >= 20 && word_value % 10 == 0 && *n < 10 && modifier == 0) {
                cur += *n * 100;  // twenty five
                word_value = -1;
            } else if (cur_set && word_value >= 1 && word_value <= 9 && *n >= 10) {
                cur = (word_value * 100 + *n) * 100;  // two fifty = 250
                word_value = -1;
            } else if (cur_set) {
                break;
            } else {
                cur = (*n * 4 + modifier) * 25;
                modifier = 0;
                cur_set = true;
                count_start = j;
                word_value = *n;
            }
            ++g.words;
            if (lv && !lv->ambiguous_number) g.all_ambiguous = false;
            end = j + 1;
        } else if (auto m = u.get(Role::Modifier)) {
            if (cur_set || modifier != 0) break;
            modifier = *m;
            g.fraction = true;
        } else if (auto q = u.get(Role::Quarters)) {
            if (cur_set || modifier != 0) break;
            cur = *q * 25;
            cur_set = true;
            count_start = j;
            word_value = -1;
            g.fraction = true;
            g.all_ambiguous = false;
            end = j + 1;
        } else if (u.has(Role::Multiplier) || (u.has(Role::CountedMultiplier) && cur_set)) {
            const std::int64_t mult = u.has(Role::Multiplier) ? *u.get(Role::Multiplier) : *u.get(Role::CountedMultiplier);
            if (!cur_set) {  // "hazaar rupaye", "sava lakh": a count of one (plus the modifier)
                cur = (4 + modifier) * 25;
                modifier = 0;
                cur_set = true;
                count_start = j;
            }
            if (cur > Money::kMaxPaise / mult) return std::nullopt;
            if (mult == 100) {
                if (after_hundred) break;
                cur *= 100;
                after_hundred = true;
            } else {
                if (mult >= last_multiplier) {  // "50 hazaar 2 lakh": the "2" is not part of this number
                    end = count_start;
                    cur = 0;
                    cur_set = false;
                    break;
                }
                total += cur * mult;
                cur = 0;
                cur_set = false;
                after_hundred = false;
                last_multiplier = mult;
            }
            word_value = -1;
            g.multiplier = true;
            g.all_ambiguous = false;
            end = j + 1;
        } else if (u.has(Role::And) && j + 1 < s.to && s.units[j + 1].claim.empty() &&
                   (s.units[j + 1].has(Role::Number) || s.units[j + 1].number) && (cur_set || total > 0) &&
                   !s.units[j - 1].number) {
            continue;  // "two hundred and fifty", "do hazaar aur paanch sau"
        } else {
            break;
        }
    }
    g.end = end;
    g.paise = total + (cur_set ? cur : 0);
    if (g.end <= g.first || g.paise <= 0 || g.paise > Money::kMaxPaise) return std::nullopt;
    return g;
}

class AmountRecognizer final : public Recognizer {
public:
    void run(Sentence& s) const override {
        struct Candidate {
            AmountGroup g;
            int score = 0;
            std::size_t currency_before = 0, currency_after = 0;  // units of currency on each side
        };
        std::vector<Candidate> found;
        for (std::size_t i = s.from; i < s.to;) {
            const Unit& u = s.units[i];
            if (!u.claim.empty() || !u.numberish()) {
                ++i;
                continue;
            }
            auto g = read_amount(s, i);
            if (!g) {
                ++i;
                continue;
            }
            if (Unit* m = s.at(g->end); m && m->has(Role::Measure)) {  // "7 baje", "3 kg", "12 months"
                i = g->end;
                continue;
            }
            Candidate c{*g};
            if (Unit* p = s.at(g->first - 1); p && p->claim.empty() && p->has(Role::Currency)) c.currency_before = 1;
            if (Unit* a = s.at(g->end); a && a->claim.empty()) {
                if (a->has(Role::Currency)) c.currency_after = 1;
                else if (a->is_symbol("/") && s.at(g->end + 1) && s.at(g->end + 1)->is_symbol("-")) c.currency_after = 2;
            }
            const bool currency = c.currency_before || c.currency_after;
            if (currency) c.score += 3;
            if (Unit* a = s.at(g->end + c.currency_after); a && a->post(Post::Ka)) c.score += 2;  // "40 ke 2 samose"
            if (Unit* a = s.at(g->end); g->digits && !g->multiplier && g->end - g->first == 1 && g->paise <= 2000 &&
                                        a && a->word() && (a->has(Role::Category) || a->unknown()))
                c.score -= 1;  // "2 samosa 40": the 2 is how many
            if (!g->digits && !g->multiplier && !g->fraction && !currency && g->words < 2) c.score -= 10;  // single word
            if (!g->digits && !g->multiplier && !g->fraction && !currency && g->all_ambiguous) c.score -= 100;
            found.push_back(c);
            i = g->end;
        }
        // A lone number word ("pachaas") counts only if nothing better was written with digits.
        const bool any_digits =
            std::any_of(found.begin(), found.end(), [](const Candidate& c) { return c.g.digits || c.g.multiplier; });
        found.erase(std::remove_if(found.begin(), found.end(),
                                   [&](const Candidate& c) { return c.score <= -100 || (c.score <= -10 && any_digits); }),
                    found.end());
        if (found.empty()) return;
        auto best = std::max_element(found.begin(), found.end(), [](const Candidate& a, const Candidate& b) {
            return a.score != b.score ? a.score < b.score : a.g.paise < b.g.paise;
        });
        for (const Candidate& c : found)
            if (&c != &*best && c.score == best->score && c.g.paise != best->g.paise) s.r.amount_ambiguous = true;

        const std::size_t a = best->g.first - best->currency_before, b = best->g.end + best->currency_after;
        for (std::size_t k = a; k < b; ++k) s.claim(k, "amount");
        s.r.amount = Money::from_paise(best->g.paise);
        s.span(s.units[a].begin, s.units[b - 1].end, "amount");
    }
};

// -------------------------------------------------------------------------------------------------- account

// Your own cards are matched first ("hdfc millennia", or an alias), then the generic ways to pay.
class AccountRecognizer final : public Recognizer {
public:
    void run(Sentence& s) const override {
        for (const ParseContext::Card& card : s.ctx.cards) {
            std::vector<std::string> names = card.aliases;
            names.push_back(card.name);
            for (const std::string& name : names)
                if (auto range = find_phrase(s, name)) {
                    set(s, "card", card.id, "", range->first, range->second);
                    return;
                }
        }
        for (std::size_t i = s.from; i < s.to; ++i) {
            Unit& u = s.units[i];
            auto m = u.get(Role::Method);
            if (!u.claim.empty() || !m) continue;
            const auto method = static_cast<Method>(*m);
            std::string kind = method == Method::Cash ? "cash" : method == Method::Upi ? "upi" : method == Method::Bank ? "bank" : "card";
            std::size_t first = i;
            std::string hint, id;
            if (kind == "card")
                if (Unit* p = s.at(i - 1); p && p->unknown() && !p->devanagari) {  // "hdfc card"
                    hint = normalise_word(p->raw);
                    first = i - 1;
                    id = match_card(s.ctx, p->key);
                }
            set(s, kind, id, hint, first, i);
            return;
        }
    }

private:
    static std::optional<std::pair<std::size_t, std::size_t>> find_phrase(Sentence& s, const std::string& name) {
        std::string target;
        for (const Token& t : tokenize(name))
            if (t.kind != Token::Kind::Symbol) target += (target.empty() ? "" : " ") + t.key;
        if (target.empty()) return std::nullopt;
        for (std::size_t a = s.from; a < s.to; ++a) {
            std::string joined;
            for (std::size_t b = a; b < s.to && s.units[b].claim.empty(); ++b) {
                joined += (joined.empty() ? "" : " ") + s.units[b].key;
                if (joined == target) return std::make_pair(a, b);
                if (joined.size() >= target.size()) break;
            }
        }
        return std::nullopt;
    }

    static std::string match_card(const ParseContext& ctx, const std::string& key) {
        for (const ParseContext::Card& card : ctx.cards) {
            std::vector<std::string> names = card.aliases;
            names.push_back(card.name);
            for (const std::string& name : names)
                for (const Token& t : tokenize(name))
                    if (t.kind == Token::Kind::Word && t.key.size() >= 3 && osa_distance(to_u32(t.key), to_u32(key)) <= 1)
                        return card.id;
        }
        return "";
    }

    static void set(Sentence& s, std::string kind, std::string id, std::string hint, std::size_t a, std::size_t b) {
        if (Unit* n = s.at(b + 1); n && n->claim.empty() && n->get(Role::Method) &&
                                   static_cast<Method>(*n->get(Role::Method)) == Method::Card)
            ++b;  // "hdfc millennia card"
        // take "card se" / "via upi" / "from hdfc card" along with it
        if (Unit* n = s.at(b + 1); n && n->claim.empty() && (n->post(Post::Se) || n->post(Post::With))) ++b;
        if (Unit* p = s.at(a - 1);
            p && p->claim.empty() && (p->post(Post::From) || p->post(Post::With) || p->post(Post::By) || p->post(Post::Se)))
            --a;
        for (std::size_t k = a; k <= b; ++k) s.claim(k, "account");
        s.r.account = ParseResult::Account{std::move(kind), std::move(id), std::move(hint)};
        s.span(s.units[a].begin, s.units[b].end, "account");
    }
};

// ------------------------------------------------------------------------------------------------- category

bool spelling_match(const Unit& u, int& category);

// Strategy: where a category can come from, most trusted first.
class CategorySource {
public:
    virtual ~CategorySource() = default;
    virtual void find(Sentence& s) const = 0;
};

class YourWords final : public CategorySource {
public:
    void find(Sentence& s) const override {
        for (const auto& [word, id] : s.ctx.words) {
            const std::optional<bool> income = category_income(id);  // yours may be custom categories too
            if (!income) continue;
            std::string target;
            for (const Token& t : tokenize(word))
                if (t.kind == Token::Kind::Word) target += (target.empty() ? "" : " ") + t.key;
            for (std::size_t a = s.from; a < s.to && !target.empty(); ++a) {
                std::string joined;
                for (std::size_t b = a; b < s.to && s.units[b].word(); ++b) {
                    joined += (joined.empty() ? "" : " ") + s.units[b].key;
                    if (joined == target) s.categories.push_back({static_cast<int>(a), id, *income, 0});
                    if (joined.size() >= target.size()) break;
                }
            }
        }
    }
};

class BuiltinWords final : public CategorySource {
public:
    void find(Sentence& s) const override {
        for (std::size_t i = s.from; i < s.to; ++i)
            if (s.units[i].claim.empty())
                for (const LexValue& v : s.units[i].roles)
                    if (v.role == Role::Category)
                        s.categories.push_back({static_cast<int>(i), kCategories[v.value].id, kCategories[v.value].income, 1});
    }
};

class SpellingMatch final : public CategorySource {
public:
    void find(Sentence& s) const override {
        for (std::size_t i = s.from; i < s.to; ++i) {
            int cat = -1;
            if (s.units[i].unknown() && spelling_match(s.units[i], cat))
                s.categories.push_back({static_cast<int>(i), kCategories[cat].id, kCategories[cat].income, 2});
        }
    }
};

// One wrong, missing, extra or swapped letter in a word of 4-7 letters (not the first of 4), two from 8 letters. If the nearest
// words belong to different categories, it is not a match: better to ask than to guess.
bool spelling_match(const Unit& u, int& category) {
    if (u.fuzzy != -2) {  // the person and category recognizers both ask about the same word
        category = u.fuzzy;
        return u.fuzzy >= 0;
    }
    u.fuzzy = -1;
    if (u.devanagari || u.number) return false;
    const Lexicon& lex = Lexicon::builtin();
    const std::u32string q = to_u32(u.key);
    const int allowed = q.size() >= 8 ? 2 : q.size() >= 4 ? 1 : 0;
    if (allowed == 0) return false;
    // In a 4-letter word one changed letter is often another word ("cold" is not "gold"); people rarely
    // mistype the first letter, so it has to match.
    const auto first_ok = [&](const std::u32string& w) { return q.size() > 4 || (!w.empty() && w[0] == q[0]); };
    int best = allowed + 1;
    int cat = -1;
    bool tie = false;
    for (const auto& [node, lev] : lex.fuzzy.within(q, 2 * allowed)) {
        (void)lev;
        if (!first_ok(lex.fuzzy.word(node))) continue;
        const int d = osa_distance(q, lex.fuzzy.word(node));
        if (d > allowed) continue;
        const int c = lex.fuzzy_words[lex.fuzzy.id(node)].second;
        if (d < best) best = d, cat = c, tie = false;
        else if (d == best && c != cat) tie = true;
    }
    if (cat < 0 || tie) return false;
    category = u.fuzzy = cat;
    return true;
}

class CategoryRecognizer final : public Recognizer {
public:
    CategoryRecognizer() {
        sources_.push_back(std::make_unique<YourWords>());
        sources_.push_back(std::make_unique<BuiltinWords>());
        sources_.push_back(std::make_unique<SpellingMatch>());
    }
    void run(Sentence& s) const override {
        for (const auto& src : sources_) src->find(s);
    }

private:
    std::vector<std::unique_ptr<CategorySource>> sources_;
};

// --------------------------------------------------------------------------------------------------- person

class PersonRecognizer final : public Recognizer {
public:
    void run(Sentence& s) const override {
        for (std::size_t i = s.from; i < s.to; ++i) {
            Unit& u = s.units[i];
            if (!u.claim.empty() || !u.word()) continue;
            const bool known = std::any_of(s.ctx.people.begin(), s.ctx.people.end(), [&](const std::string& p) {
                return lookup_key(normalise_word(p)) == u.key;
            });
            const bool relation = u.has(Role::Relation);
            PersonRole role = role_from_neighbours(s, i);
            int cat = -1;
            const bool name_like = u.unknown() && !spelling_match(u, cat) && u.key.size() >= 2;
            if (known || relation || (name_like && role != PersonRole::None && money_between_people(s, i, role))) {
                take(s, i, role);
                return;
            }
        }
        if (s.previous_person.empty()) return;
        for (std::size_t i = s.from; i < s.to; ++i) {  // "... aur usne 500 wapas kiye": the person just named
            const Unit& u = s.units[i];
            const std::optional<std::int32_t> v = u.get(Role::Pronoun);
            if (!u.claim.empty() || !v) continue;
            const auto role = static_cast<PersonRole>(*v);
            if (!money_between_people(s, i, role)) continue;
            s.claim(i, "person");
            s.person_unit = static_cast<int>(i);
            s.person_role = role;
            s.r.person = s.previous_person;
            s.span(u.begin, u.end, "person");
            return;
        }
    }

private:
    static bool any_cue(const Sentence& s, std::initializer_list<Cue> cues) {
        for (std::size_t i = s.from; i < s.to; ++i)
            for (Cue c : cues)
                if (s.units[i].cue(c)) return true;
        return false;
    }

    // An unknown word next to "ko" / "se" / "ka" is a name only if the sentence is about money moving
    // between people: "ghar ka kiraya 8000" is rent, "dukaan se saman liya" is shopping, but
    // "Rohan ke 4000 dene hain" and "Rohan se 500 udhaar liye" are about Rohan.
    static bool money_between_people(const Sentence& s, std::size_t at, PersonRole role) {
        switch (role) {
            case PersonRole::Recipient:
                return any_cue(s, {Cue::Gave, Cue::Paid, Cue::ToGive, Cue::Owe, Cue::Loan, Cue::Return, Cue::Must, Cue::Remind});
            case PersonRole::Source: {
                if (any_cue(s, {Cue::Received, Cue::Loan, Cue::Return, Cue::ToTake})) return true;
                if (!any_cue(s, {Cue::Took})) return false;
                for (std::size_t i = s.from; i < s.to; ++i)  // "X se saman liya" names what was bought
                    if (i != at && (s.units[i].has(Role::Category) || s.units[i].unknown())) return false;
                return true;
            }
            case PersonRole::Subject: return any_cue(s, {Cue::Gave, Cue::Paid, Cue::Return, Cue::Loan, Cue::Owes});
            case PersonRole::Owner: return any_cue(s, {Cue::ToGive, Cue::ToTake});
            case PersonRole::None: return false;
        }
        return false;
    }

    static PersonRole role_from_neighbours(Sentence& s, std::size_t i) {
        if (Unit* n = s.at(i + 1); n && n->claim.empty()) {
            if (n->post(Post::Ko)) return PersonRole::Recipient;
            if (n->post(Post::Se)) return PersonRole::Source;
            if (n->post(Post::Ne)) return PersonRole::Subject;
            if (n->post(Post::Ka)) return PersonRole::Owner;
            if (n->cue(Cue::Owes) || n->cue(Cue::Return)) return PersonRole::Subject;  // "Rohan owes me", "Rohan returned"
            if ((n->cue(Cue::Gave) || n->cue(Cue::Paid)) && s.at(i + 2) && s.at(i + 2)->cue(Cue::Me))
                return PersonRole::Subject;  // "Rohan gave me", "Rohan paid me back"
        }
        if (Unit* p = s.at(i - 1); p && p->claim.empty()) {
            if (p->post(Post::To)) return PersonRole::Recipient;
            if (p->post(Post::From)) return PersonRole::Source;
            if (p->cue(Cue::Gave) || p->cue(Cue::Paid) || p->cue(Cue::Owe) || p->cue(Cue::Loan) || p->cue(Cue::Return))
                return PersonRole::Recipient;  // "paid Rohan", "owe Rohan", "lent Rohan", "paid back Rohan"
        }
        return PersonRole::None;
    }

    static void take(Sentence& s, std::size_t i, PersonRole role) {
        std::size_t a = i;
        // two-word names: "Rohan Sharma ko"
        if (Unit* p = s.at(i - 1); p && p->unknown() && p->capitalised && s.units[i].capitalised) a = i - 1;
        std::string name;
        for (std::size_t k = a; k <= i; ++k) {
            std::string w = s.units[k].raw;
            if (!w.empty() && w[0] >= 'a' && w[0] <= 'z') w[0] = static_cast<char>(w[0] - 'a' + 'A');
            name += (name.empty() ? "" : " ") + w;
            s.claim(k, "person");
        }
        if (Unit* n = s.at(i + 1); n && n->claim.empty() && !n->roles.empty() && n->has(Role::Post)) s.claim(i + 1, "person");
        s.person_unit = static_cast<int>(i);
        s.person_role = role;
        s.r.person = name;
        s.span(s.units[a].begin, s.units[i].end, "person");
    }
};

// --------------------------------------------------------------------------------------------------- intent

class IntentRecognizer final : public Recognizer {
public:
    void run(Sentence& s) const override {
        for (std::size_t i = s.from; i < s.to; ++i) {
            const Unit& u = s.units[i];
            for (const LexValue& v : u.roles)
                if (v.role == Role::Cue) s.cues[static_cast<std::size_t>(v.value)] = true;
            if (u.has(Role::Question) || u.is_symbol("?")) s.question = true;
            if (u.has(Role::AskWord) && !s.r.amount) s.question = true;
        }
        if (s.cue(Cue::Afford)) s.question = true;
        s.r.intent = decide(s);
    }

private:
    static std::string decide(Sentence& s) {
        const bool any_income = std::any_of(s.categories.begin(), s.categories.end(),
                                            [](const CategoryFound& c) { return c.income; });
        const bool any_expense = std::any_of(s.categories.begin(), s.categories.end(),
                                             [](const CategoryFound& c) { return !c.income; });
        if (s.question) return "question";
        const bool person = s.person_unit >= 0;
        if (s.cue(Cue::Withdraw) && !person) return "withdraw";

        const bool card = s.r.account && s.r.account->kind == "card";
        const bool spent = s.cue(Cue::Paid) || s.cue(Cue::Gave) || s.cue(Cue::Spent);
        const bool ahead = s.cue(Cue::Due) || s.cue(Cue::Must) || s.cue(Cue::Remind) || s.cue(Cue::ToGive);
        if ((s.cue(Cue::Bill) || (card && s.cue(Cue::Due))) && !person) {
            if (spent && !ahead) return "bill_paid";
            const bool dated_ahead = s.date.kind == DateExpr::Kind::DayOfMonth || s.date.kind == DateExpr::Kind::DayMonth ||
                                     (s.date.kind == DateExpr::Kind::Weekday && s.date.direction >= 0);
            if (ahead || card || s.cue(Cue::Received) || dated_ahead) return "bill_due";
            return "expense";  // "bijli bill 1200": paid it
        }
        if (person) {
            const PersonRole role = s.person_role;
            const bool give = spent, ret = s.cue(Cue::Return), loan = s.cue(Cue::Loan);
            const bool must = s.cue(Cue::Must) || s.cue(Cue::Remind) || s.cue(Cue::Due);
            if (s.cue(Cue::ToGive) || s.cue(Cue::Owe) || (role == PersonRole::Recipient && must)) return "owe";
            if (s.cue(Cue::ToTake) || s.cue(Cue::Owes) || ((role == PersonRole::Source || role == PersonRole::Subject) && must))
                return "owed";
            if (role == PersonRole::Subject) return ret ? "collect" : loan ? "borrow" : "receive_from";
            if (role == PersonRole::Source) {
                if (ret) return "collect";
                if (loan) return "borrow";
                return s.cue(Cue::Took) && !s.cue(Cue::Received) ? "borrow" : "receive_from";
            }
            if (ret) return "repay";
            if (loan) return "lend";
            if (give) return "pay_to";
            if (s.cue(Cue::Received)) return "receive_from";
            return "pay_to";
        }
        // "salary aayi", "50k aaye" are income; "uber se ghar aaya 350" is a ride home (aaya: came)
        if (!spent && (any_income || (s.cue(Cue::Received) && !any_expense))) return "income";
        if (s.r.amount || any_expense || spent || s.cue(Cue::Took)) return "expense";
        return "unknown";
    }
};

// ---------------------------------------------------------------------------------- category for the intent

class CategoryChooser final : public Recognizer {
public:
    void run(Sentence& s) const override {
        const std::string& intent = s.r.intent;
        const bool income = intent == "income" || intent == "receive_from";
        const bool expense = intent == "expense" || intent == "pay_to";
        const bool any = intent == "question";  // "salary kitni aayi?" asks about an income category
        std::vector<CategoryFound> fit;
        for (const CategoryFound& c : s.categories)
            if (any || (income && c.income) || (expense && !c.income))
                fit.push_back(c);
        if (fit.empty()) {
            if (intent == "income") {
                s.r.category = "income_other";
                s.r.category_source = "";
            }
            return;
        }
        std::stable_sort(fit.begin(), fit.end(),
                         [](const CategoryFound& a, const CategoryFound& b) { return a.priority < b.priority; });
        const CategoryFound& best = fit.front();
        s.r.category = best.id;
        s.r.category_source = best.priority == 0 ? "yours" : best.priority == 1 ? "words" : "spelling";
        s.category_unit = best.unit;
        for (const CategoryFound& c : fit) {
            const std::string& id = c.id;
            if (id != *s.r.category &&
                std::find(s.r.category_alternatives.begin(), s.r.category_alternatives.end(), id) ==
                    s.r.category_alternatives.end() &&
                s.r.category_alternatives.size() < 2)
                s.r.category_alternatives.push_back(id);
        }
        const Unit& u = s.units[static_cast<std::size_t>(best.unit)];
        s.span(u.begin, u.end, "category");
    }
};

// ----------------------------------------------------------------------------------------------- resolve date

class DateResolver final : public Recognizer {
public:
    void run(Sentence& s) const override {
        const std::string& in = s.r.intent;
        s.r.future = in == "owe" || in == "owed" || in == "bill_due" || s.cue(Cue::Must) || s.cue(Cue::Remind) ||
                     s.cue(Cue::Due) || s.cue(Cue::ToGive) || s.cue(Cue::ToTake);
        const Date today = s.ctx.today;
        const DateExpr& d = s.date;
        std::optional<Date> out;
        const bool fut = s.r.future;
        switch (d.kind) {
            case DateExpr::Kind::None: break;
            case DateExpr::Kind::Offset: out = today.plus_days(d.offset); break;
            case DateExpr::Kind::Kal: out = today.plus_days(fut ? 1 : -1); break;
            case DateExpr::Kind::Parso: out = today.plus_days(fut ? 2 : -2); break;
            case DateExpr::Kind::Days: out = today.plus_days(d.days); break;
            case DateExpr::Kind::DayOfMonth: {
                // the nearest such day: this month or the one before for a spend, this month or next for a due
                int y = today.year(), m = today.month();
                for (int tries = 0; tries < 3 && !out; ++tries) {
                    auto c = Date::from_ymd(y, m, d.day);
                    if (c && (fut ? *c >= today : *c <= today)) out = c;
                    m += fut ? 1 : -1;
                    if (m == 13) m = 1, ++y;
                    if (m == 0) m = 12, --y;
                }
                break;
            }
            case DateExpr::Kind::DayMonth: {
                if (d.year) {
                    out = Date::from_ymd(d.year, d.month, d.day);
                } else {
                    auto c = Date::from_ymd(today.year(), d.month, d.day);
                    if (c && (fut ? *c < today : *c > today)) c = Date::from_ymd(today.year() + (fut ? 1 : -1), d.month, d.day);
                    out = c;
                }
                break;
            }
            case DateExpr::Kind::Weekday: {
                const bool forward = d.direction > 0 || (d.direction == 0 && fut);
                for (int k = 1; k <= 7; ++k) {
                    const Date c = today.plus_days(forward ? k : -k);
                    if (c.weekday() == d.weekday) {
                        out = c;
                        break;
                    }
                }
                break;
            }
        }
        if (d.kind != DateExpr::Kind::None && !out) s.r.missing.push_back("date");  // "31 feb"
        s.r.date = out.value_or(today);
        s.r.date_said = out.has_value();
    }
};

// ------------------------------------------------------------------------------------------- note + missing

class NoteBuilder final : public Recognizer {
public:
    void run(Sentence& s) const override {
        std::string note;
        for (std::size_t i = s.from; i < s.to; ++i) {
            const Unit& u = s.units[i];
            const bool keep = (u.claim.empty() && (u.has(Role::Category) || u.unknown())) ||
                              (static_cast<int>(i) == s.category_unit && u.claim.empty());
            const bool quantity = u.claim.empty() && u.number && u.integer && i + 1 < s.to &&
                                  (s.units[i + 1].has(Role::Category) || s.units[i + 1].unknown()) &&
                                  s.units[i + 1].claim.empty();
            if (!keep && !quantity) continue;
            std::string w = u.raw;
            if (note.empty() && !w.empty() && w[0] >= 'a' && w[0] <= 'z') w[0] = static_cast<char>(w[0] - 'a' + 'A');
            note += (note.empty() ? "" : " ") + w;
        }
        s.r.note = note;

        const std::string& in = s.r.intent;
        if (in == "question" || in == "unknown") {
            if (in == "unknown" && !s.r.amount) s.r.missing.push_back("amount");
            return;
        }
        if (!s.r.amount) s.r.missing.push_back("amount");
        if (in == "expense" && !s.r.category) s.r.missing.push_back("category");
        if (!s.r.person && (in == "owe" || in == "owed" || in == "lend" || in == "borrow" || in == "repay" ||
                            in == "collect" || in == "pay_to" || in == "receive_from"))
            s.r.missing.push_back("person");
        if (in == "bill_due" && !s.r.date_said) s.r.missing.push_back("date");
    }
};

// --------------------------------------------------------------------------------------------------- driver

const std::vector<std::unique_ptr<Recognizer>>& chain() {
    static const std::vector<std::unique_ptr<Recognizer>> c = [] {
        std::vector<std::unique_ptr<Recognizer>> v;
        v.push_back(std::make_unique<DateRecognizer>());
        v.push_back(std::make_unique<AmountRecognizer>());
        v.push_back(std::make_unique<AccountRecognizer>());
        v.push_back(std::make_unique<PersonRecognizer>());
        v.push_back(std::make_unique<CategoryRecognizer>());
        v.push_back(std::make_unique<IntentRecognizer>());
        v.push_back(std::make_unique<CategoryChooser>());
        v.push_back(std::make_unique<DateResolver>());
        v.push_back(std::make_unique<NoteBuilder>());
        return v;
    }();
    return c;
}

bool is_separator(const std::vector<Unit>& units, std::size_t i) {
    const Unit& u = units[i];
    if (u.is_symbol(",") || u.is_symbol(";") || u.is_symbol("\n")) return true;
    if (!u.has(Role::And)) return false;
    // "two hundred and fifty" / "do hazaar aur paanch sau" is one number, not two entries
    const bool before = i > 0 && !units[i - 1].number && units[i - 1].numberish();
    const bool after = i + 1 < units.size() && !units[i + 1].number && units[i + 1].numberish();
    return !(before && after);
}

// Does this stretch of words hold an amount of its own? (A trial run of the first two recognizers.)
bool has_amount(const ParseContext& ctx, std::vector<Unit> units, std::size_t from, std::size_t to) {
    Sentence s(ctx, units, from, to);
    DateRecognizer{}.run(s);
    AmountRecognizer{}.run(s);
    return s.r.amount.has_value();
}

// A word that names what money was for: a category word, a name, a shop, anything not in the lexicon.
// Little words, verbs, dates, amounts and ways to pay are not.
bool is_item(const Unit& u) {
    return u.word() && u.claim.empty() && (u.has(Role::Category) || u.has(Role::Relation) || u.roles.empty());
}

// "chai 20 samosa 30 auto 50" and "500 on groceries 200 on fruits" are lists said without "aur". A stretch
// with several amounts is cut so that each piece has one amount and names its own thing; if no cut does that
// ("3 cigarette 60", "bill 2400 mera share 800"), it stays one entry and the app asks which amount.
std::vector<std::pair<std::size_t, std::size_t>> split_list(const ParseContext& ctx, const std::vector<Unit>& all,
                                                            std::size_t from, std::size_t to) {
    // most entries hold one number: nothing to cut, and no copy of the words to make
    if (std::count_if(all.begin() + static_cast<std::ptrdiff_t>(from), all.begin() + static_cast<std::ptrdiff_t>(to),
                      [](const Unit& u) { return u.number; }) < 2)
        return {{from, to}};
    std::vector<Unit> units = all;  // the trial run below claims words
    Sentence s(ctx, units, from, to);
    DateRecognizer{}.run(s);  // "20 dec ko" is a date, not ₹20
    std::vector<std::pair<std::size_t, std::size_t>> amounts;
    for (std::size_t i = from; i < to;) {
        if (!units[i].claim.empty() || !units[i].numberish()) {
            ++i;
            continue;
        }
        const auto g = read_amount(s, i);
        if (!g) {
            ++i;
            continue;
        }
        Unit* next = s.at(g->end);
        const bool count = g->digits && !g->multiplier && g->paise < 1000 &&  // "2 samosa 3 chai": how many
                           !(next && next->has(Role::Currency)) && !(s.at(g->first - 1) && s.at(g->first - 1)->has(Role::Currency));
        if ((g->digits || g->multiplier) && !count && !(next && next->has(Role::Measure))) {  // not "ek chai", "7 baje"
            std::size_t a = g->first, b = g->end;
            if (Unit* p = s.at(a - 1); p && p->claim.empty() && p->has(Role::Currency)) --a;
            if (next && next->claim.empty() && next->has(Role::Currency)) ++b;
            amounts.emplace_back(a, b);
        }
        i = g->end;
    }
    if (amounts.size() < 2) return {{from, to}};
    const auto items = [&](std::size_t a, std::size_t b) {
        return std::count_if(units.begin() + static_cast<std::ptrdiff_t>(a), units.begin() + static_cast<std::ptrdiff_t>(b), is_item);
    };
    const auto all_named = [&](const std::vector<std::pair<std::size_t, std::size_t>>& pieces) {
        return std::all_of(pieces.begin(), pieces.end(), [&](const auto& p) { return items(p.first, p.second) > 0; });
    };
    // the thing before its amount: "chai 20 | samosa 30" (the verbs after an amount stay with it)
    std::vector<std::pair<std::size_t, std::size_t>> before;
    bool ok_before = true;
    std::size_t start = from;
    for (std::size_t k = 0; k + 1 < amounts.size() && ok_before; ++k) {
        std::size_t cut = amounts[k].second;
        while (cut < amounts[k + 1].first && !is_item(units[cut])) ++cut;
        if (cut == amounts[k + 1].first) ok_before = false;
        before.emplace_back(start, cut);
        start = cut;
    }
    before.emplace_back(start, to);
    ok_before = ok_before && all_named(before);
    // the thing after its amount: "500 on groceries | 200 on fruits"
    std::vector<std::pair<std::size_t, std::size_t>> after;
    start = from;
    for (std::size_t k = 0; k + 1 < amounts.size(); ++k) {
        after.emplace_back(start, amounts[k + 1].first);
        start = amounts[k + 1].first;
    }
    after.emplace_back(start, to);
    const bool ok_after = all_named(after);
    if (ok_before && ok_after) {  // both read: go by the ends ("spent 500 on groceries 200 on fruits")
        const bool lead = items(from, amounts.front().first) > 0, trail = items(amounts.back().second, to) > 0;
        return !lead && trail ? after : before;
    }
    if (ok_before) return before;
    if (ok_after) return after;
    return {{from, to}};
}

}  // namespace

std::vector<ParseResult> Parser::parse(std::string_view text, const ParseContext& ctx) const {
    std::vector<Unit> units = make_units(tokenize(text));

    // Split "chai 20, samosa 30" / "petrol 500 aur chai 20" into entries; a piece without its own amount
    // stays with the one before it ("chai 20 and samosa" is one entry).
    std::vector<std::pair<std::size_t, std::size_t>> pieces;
    std::size_t start = 0;
    for (std::size_t i = 0; i <= units.size(); ++i)
        if (i == units.size() || is_separator(units, i)) {
            if (i > start) pieces.emplace_back(start, i);
            start = i + 1;
        }
    std::vector<std::pair<std::size_t, std::size_t>> entries;
    for (const auto& p : pieces) {
        if (!entries.empty() && !has_amount(ctx, units, p.first, p.second)) entries.back().second = p.second;
        else if (entries.size() == 1 && !has_amount(ctx, units, entries[0].first, entries[0].second)) entries[0].second = p.second;
        else entries.push_back(p);
    }
    if (entries.empty()) entries.emplace_back(0, units.size());
    std::vector<std::pair<std::size_t, std::size_t>> listed;  // lists said without "aur"
    for (const auto& [from, to] : entries)
        for (const auto& piece : split_list(ctx, units, from, to)) listed.push_back(piece);
    entries = std::move(listed);

    std::vector<ParseResult> results;
    std::vector<DateExpr> dates;
    for (const auto& [from, to] : entries) {
        Sentence s(ctx, units, from, to);
        if (!results.empty() && results.back().person) s.previous_person = *results.back().person;
        for (const auto& r : chain()) r->run(s);
        dates.push_back(s.date);
        results.push_back(std::move(s.r));
    }
    // What was said once applies to every entry: "kal petrol 500 aur chai 20 card se"
    if (results.size() > 1) {
        const ParseResult* dated = nullptr;
        const ParseResult* paid = nullptr;
        for (const ParseResult& r : results) {
            if (!dated && r.date_said) dated = &r;
            if (!paid && r.account) paid = &r;
        }
        for (ParseResult& r : results) {
            if (dated && !r.date_said) r.date = dated->date, r.date_said = true;
            if (paid && !r.account) r.account = paid->account;
        }
    }
    return results;
}

std::optional<ParseContext> ParseContext::from_json(const Json& j) {
    if (j.type != Json::Type::Object) return std::nullopt;
    ParseContext ctx;
    auto today = Date::parse_iso(j.str("today"));
    if (!today) return std::nullopt;
    ctx.today = *today;
    if (const Json* cards = j.get("cards"); cards && cards->type == Json::Type::Array)
        for (const Json& c : cards->items) {
            Card card{std::string(c.str("id")), std::string(c.str("name")), {}};
            if (const Json* al = c.get("aliases"); al && al->type == Json::Type::Array)
                for (const Json& a : al->items)
                    if (a.type == Json::Type::String) card.aliases.push_back(a.s);
            if (!card.id.empty() && !card.name.empty()) ctx.cards.push_back(std::move(card));
        }
    if (const Json* people = j.get("people"); people && people->type == Json::Type::Array)
        for (const Json& p : people->items)
            if (p.type == Json::Type::String && !p.s.empty()) ctx.people.push_back(p.s);
    if (const Json* words = j.get("words"); words && words->type == Json::Type::Object)
        for (const auto& [w, cat] : words->fields)
            if (cat.type == Json::Type::String) ctx.words.emplace_back(w, cat.s);
    return ctx;
}

void ParseResult::write(JsonWriter& w) const {
    w.begin_object();
    w.key("intent").value(intent);
    w.key("amount_paise");
    if (amount) w.value(amount->paise());
    else w.null();
    w.key("amount_ambiguous").value(amount_ambiguous);
    w.key("category");
    if (category) w.value(*category);
    else w.null();
    w.key("category_source").value(category_source);
    w.key("category_alternatives").begin_array();
    for (const auto& c : category_alternatives) w.value(c);
    w.end_array();
    w.key("note").value(note);
    w.key("person");
    if (person) w.value(*person);
    else w.null();
    w.key("account");
    if (account) {
        w.begin_object().key("kind").value(account->kind);
        w.key("card_id");
        if (account->id.empty()) w.null();
        else w.value(account->id);
        w.key("hint").value(account->hint).end_object();
    } else {
        w.null();
    }
    w.key("date").value(date.iso());
    w.key("date_said").value(date_said);
    w.key("future").value(future);
    w.key("missing").begin_array();
    for (const auto& m : missing) w.value(m);
    w.end_array();
    w.key("spans").begin_array();
    for (const Span& sp : spans)
        w.begin_object().key("start").value(static_cast<std::int64_t>(sp.begin)).key("end").value(static_cast<std::int64_t>(sp.end)).key("role").value(sp.role).end_object();
    w.end_array();
    w.end_object();
}

}  // namespace hisaab
