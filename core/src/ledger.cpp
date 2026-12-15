#include "hisaab/ledger.hpp"

#include "hisaab/lexicon.hpp"
#include "hisaab/text.hpp"

namespace hisaab {

std::string Account::path() const {
    static constexpr const char* kType[] = {"asset", "liability", "income", "expense"};
    return std::string(kType[static_cast<int>(type)]) + ":" + name;
}

std::optional<Account> Account::where(std::string_view s) {
    if (s == "cash") return Account{AccountType::Asset, "cash"};
    if (s == "bank" || s == "upi") return Account{AccountType::Asset, "bank"};
    if (s.substr(0, 5) == "bank:" && s.size() > 5) return Account{AccountType::Asset, std::string(s)};
    if (s == "card") return Account{AccountType::Liability, "card"};
    if (s.substr(0, 5) == "card:" && s.size() > 5) return Account{AccountType::Liability, std::string(s)};
    return std::nullopt;
}

std::string Entry::person_key(std::string_view person) {
    std::string key;
    for (const Token& t : tokenize(person))
        if (t.kind != Token::Kind::Symbol) key += (key.empty() ? "" : " ") + t.text;
    return key;
}

Expense::Expense(std::string id, Date d, Money a, std::string note, std::string category, Account from)
    : Entry(std::move(id), d, a, std::move(note)), category_(std::move(category)), from_(std::move(from)) {}
std::vector<Posting> Expense::postings() const {
    return {{{AccountType::Expense, category_}, amount()}, {from_, -amount()}};
}

Income::Income(std::string id, Date d, Money a, std::string note, std::string category, Account to)
    : Entry(std::move(id), d, a, std::move(note)), category_(std::move(category)), to_(std::move(to)) {}
std::vector<Posting> Income::postings() const {
    return {{to_, amount()}, {{AccountType::Income, category_}, -amount()}};
}

Transfer::Transfer(std::string id, Date d, Money a, std::string note, Account from, Account to)
    : Entry(std::move(id), d, a, std::move(note)), from_(std::move(from)), to_(std::move(to)) {}
std::vector<Posting> Transfer::postings() const { return {{to_, amount()}, {from_, -amount()}}; }

std::unique_ptr<Entry> Entry::from_json(const Json& j, std::string& error) {
    if (j.type != Json::Type::Object) return error = "an entry is a JSON object", nullptr;
    const std::string kind(j.str("kind"));
    std::string id(j.str("id"));
    std::string note(j.str("note"));
    const auto paise = j.integer("amount_paise");
    if (!paise || *paise <= 0 || *paise > Money::kMaxPaise) return error = "amount_paise must be 1.." + std::to_string(Money::kMaxPaise), nullptr;
    const Money amount = Money::from_paise(*paise);
    const auto date = Date::parse_iso(j.str("date"));
    if (!date) return error = "date must be YYYY-MM-DD", nullptr;
    // Where money came from / went; UPI and unspecified mean the bank account, the usual way people pay.
    auto account = [&](std::string_view key) -> std::optional<Account> {
        return Account::where(j.str(key, "bank"));
    };
    auto category = [&](bool income) -> std::optional<std::string> {
        const std::string c(j.str("category", income ? "income_other" : "other"));
        const int i = category_index(c);
        if (i < 0 || kCategories[i].income != income) return std::nullopt;
        return c;
    };
    const std::string person(j.str("person"));
    const bool needs_person = kind == "lend" || kind == "borrow" || kind == "repay" || kind == "collect";
    if (needs_person && person.empty()) return error = kind + " needs a person", nullptr;

    if (kind == "expense") {
        auto c = category(false);
        auto from = account("from");
        if (!c || !from) return error = "expense needs an expense category and a valid 'from'", nullptr;
        return std::make_unique<Expense>(std::move(id), *date, amount, std::move(note), *c, *from);
    }
    if (kind == "income") {
        auto c = category(true);
        auto to = account("to");
        if (!c || !to || to->type != AccountType::Asset) return error = "income needs an income category and a valid 'to'", nullptr;
        return std::make_unique<Income>(std::move(id), *date, amount, std::move(note), *c, *to);
    }
    if (kind == "transfer") {
        auto from = Account::where(j.str("from"));
        auto to = Account::where(j.str("to"));
        if (!from || !to || *from == *to) return error = "transfer needs two different accounts", nullptr;
        return std::make_unique<Transfer>(std::move(id), *date, amount, std::move(note), *from, *to);
    }
    if (kind == "lend" || kind == "repay") {
        auto from = account("from");
        if (!from) return error = "invalid 'from'", nullptr;
        if (kind == "lend") return std::make_unique<Lend>(std::move(id), *date, amount, std::move(note), person, *from);
        return std::make_unique<Repay>(std::move(id), *date, amount, std::move(note), person, *from);
    }
    if (kind == "borrow" || kind == "collect") {
        auto to = account("to");
        if (!to || to->type != AccountType::Asset) return error = "invalid 'to'", nullptr;
        if (kind == "borrow") return std::make_unique<Borrow>(std::move(id), *date, amount, std::move(note), person, *to);
        return std::make_unique<Collect>(std::move(id), *date, amount, std::move(note), person, *to);
    }
    return error = "unknown kind '" + kind + "'", nullptr;
}

bool Ledger::valid(const std::vector<Posting>& ps) {
    Money sum;
    for (const Posting& p : ps) {
        if (p.amount.is_zero()) return false;
        sum += p.amount;
    }
    return ps.size() >= 2 && sum.is_zero();
}

void Ledger::apply(const std::vector<Posting>& ps, int sign) {
    for (const Posting& p : ps) {
        Money& b = balances_[p.account];
        b += sign > 0 ? p.amount : -p.amount;
        if (b.is_zero()) balances_.erase(p.account);
    }
}

bool Ledger::post(const Entry& e) {
    const auto ps = e.postings();
    if (!valid(ps)) return false;
    apply(ps, +1);
    return true;
}

bool Ledger::reverse(const Entry& e) {
    const auto ps = e.postings();
    if (!valid(ps)) return false;
    apply(ps, -1);
    return true;
}

Money Ledger::balance(const Account& a) const {
    const auto it = balances_.find(a);
    return it == balances_.end() ? Money() : it->second;
}

Money Ledger::total(AccountType t) const {
    Money sum;
    for (const auto& [a, m] : balances_)
        if (a.type == t) sum += m;
    return sum;
}

bool Ledger::balanced() const {
    Money sum;
    for (const auto& [a, m] : balances_) sum += m;
    return sum.is_zero();
}

}  // namespace hisaab
