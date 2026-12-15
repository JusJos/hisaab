#pragma once
#include <compare>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "hisaab/date.hpp"
#include "hisaab/json.hpp"
#include "hisaab/money.hpp"

namespace hisaab {

// Double-entry bookkeeping. Every entry moves money between accounts with postings that sum to zero, so
// money is never created or lost by a bug: the sum of all balances is always exactly zero.
//
// Signs: a debit is positive, a credit negative. Assets (cash, bank, money people owe you) and expenses
// grow with debits; liabilities (card dues, money you owe), income grow with credits, so their balances
// are negative: a card balance of -₹30,000 means you owe ₹30,000 on it.
enum class AccountType : std::uint8_t { Asset, Liability, Income, Expense };

struct Account {
    AccountType type;
    std::string name;  // cash, bank, card:<id>, receivable:<person>, payable:<person>, food, salary...

    std::string path() const;  // "asset:cash", "liability:card:c1", "expense:food"
    // Where money came from or went: "cash", "bank", "bank:<id>", "upi" (UPI moves bank money), "card:<id>".
    static std::optional<Account> where(std::string_view s);
    auto operator<=>(const Account&) const = default;
};

struct Posting {
    Account account;
    Money amount;
};

class Entry {
public:
    virtual ~Entry() = default;
    virtual std::string_view kind() const = 0;
    virtual std::vector<Posting> postings() const = 0;

    const std::string& id() const { return id_; }
    Date date() const { return date_; }
    Money amount() const { return amount_; }
    const std::string& note() const { return note_; }

    // Factory: builds the right class from the JSON the app stores. Returns nullptr and sets error on bad input.
    static std::unique_ptr<Entry> from_json(const Json& j, std::string& error);

protected:
    Entry(std::string id, Date date, Money amount, std::string note)
        : id_(std::move(id)), date_(date), amount_(amount), note_(std::move(note)) {}
    static std::string person_key(std::string_view person);  // "Rohan " and "rohan" are one person

private:
    std::string id_;
    Date date_;
    Money amount_;
    std::string note_;
};

class Expense final : public Entry {
public:
    Expense(std::string id, Date d, Money a, std::string note, std::string category, Account from);
    std::string_view kind() const override { return "expense"; }
    std::vector<Posting> postings() const override;
    const std::string& category() const { return category_; }

private:
    std::string category_;
    Account from_;
};

class Income final : public Entry {
public:
    Income(std::string id, Date d, Money a, std::string note, std::string category, Account to);
    std::string_view kind() const override { return "income"; }
    std::vector<Posting> postings() const override;

private:
    std::string category_;
    Account to_;
};

// Money moving between your own accounts: cash withdrawn from the bank, a card bill paid from the bank.
class Transfer final : public Entry {
public:
    Transfer(std::string id, Date d, Money a, std::string note, Account from, Account to);
    std::string_view kind() const override { return "transfer"; }
    std::vector<Posting> postings() const override;

private:
    Account from_, to_;
};

// Money between you and a person. Lending is not spending: the money is still yours, owed back to you.
class PersonEntry : public Entry {
protected:
    PersonEntry(std::string id, Date d, Money a, std::string note, std::string person, Account yours)
        : Entry(std::move(id), d, a, std::move(note)), person_(person_key(person)), yours_(std::move(yours)) {}
    Account receivable() const { return {AccountType::Asset, "receivable:" + person_}; }
    Account payable() const { return {AccountType::Liability, "payable:" + person_}; }
    std::string person_;
    Account yours_;
};

class Lend final : public PersonEntry {  // you gave a loan
public:
    Lend(std::string id, Date d, Money a, std::string note, std::string person, Account from)
        : PersonEntry(std::move(id), d, a, std::move(note), std::move(person), std::move(from)) {}
    std::string_view kind() const override { return "lend"; }
    std::vector<Posting> postings() const override { return {{receivable(), amount()}, {yours_, -amount()}}; }
};

class Borrow final : public PersonEntry {  // you took a loan
public:
    Borrow(std::string id, Date d, Money a, std::string note, std::string person, Account to)
        : PersonEntry(std::move(id), d, a, std::move(note), std::move(person), std::move(to)) {}
    std::string_view kind() const override { return "borrow"; }
    std::vector<Posting> postings() const override { return {{yours_, amount()}, {payable(), -amount()}}; }
};

class Repay final : public PersonEntry {  // you paid back what you owed
public:
    Repay(std::string id, Date d, Money a, std::string note, std::string person, Account from)
        : PersonEntry(std::move(id), d, a, std::move(note), std::move(person), std::move(from)) {}
    std::string_view kind() const override { return "repay"; }
    std::vector<Posting> postings() const override { return {{payable(), amount()}, {yours_, -amount()}}; }
};

class Collect final : public PersonEntry {  // they paid you back
public:
    Collect(std::string id, Date d, Money a, std::string note, std::string person, Account to)
        : PersonEntry(std::move(id), d, a, std::move(note), std::move(person), std::move(to)) {}
    std::string_view kind() const override { return "collect"; }
    std::vector<Posting> postings() const override { return {{yours_, amount()}, {receivable(), -amount()}}; }
};

class Ledger {
public:
    // Applies an entry. Refuses (returns false, changes nothing) if its postings don't sum to zero or any
    // posting is zero: the double-entry rule, checked here and again by the database.
    bool post(const Entry& e);
    bool reverse(const Entry& e);  // undo, for edits and deletes

    Money balance(const Account& a) const;
    Money total(AccountType t) const;
    Money net_worth() const { return total(AccountType::Asset) + total(AccountType::Liability); }
    bool balanced() const;  // all balances sum to zero
    const std::map<Account, Money>& balances() const { return balances_; }

    static bool valid(const std::vector<Posting>& ps);

private:
    void apply(const std::vector<Posting>& ps, int sign);
    std::map<Account, Money> balances_;
};

}  // namespace hisaab
