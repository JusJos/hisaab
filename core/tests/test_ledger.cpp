#include <random>

#include "check.hpp"
#include "hisaab/json.hpp"
#include "hisaab/ledger.hpp"

using namespace hisaab;

namespace {

std::unique_ptr<Entry> make(const std::string& json) {
    std::string why;
    auto j = parse_json(json);
    if (!j) return nullptr;
    return Entry::from_json(*j, why);
}

const Account kCash{AccountType::Asset, "cash"};
const Account kBank{AccountType::Asset, "bank"};
const Account kCard{AccountType::Liability, "card:c1"};

}  // namespace

TEST(every_entry_type_balances) {
    const char* entries[] = {
        R"({"kind":"expense","amount_paise":25000,"date":"2026-12-15","category":"travel","from":"cash"})",
        R"({"kind":"expense","amount_paise":34000,"date":"2026-12-15","category":"food","from":"card:c1"})",
        R"({"kind":"income","amount_paise":5000000,"date":"2026-12-01","category":"salary","to":"bank"})",
        R"({"kind":"transfer","amount_paise":200000,"date":"2026-12-15","from":"bank","to":"cash"})",
        R"({"kind":"lend","amount_paise":50000,"date":"2026-12-15","person":"Rohan","from":"upi"})",
        R"({"kind":"borrow","amount_paise":50000,"date":"2026-12-15","person":"Rohan","to":"cash"})",
        R"({"kind":"repay","amount_paise":50000,"date":"2026-12-15","person":"Rohan","from":"cash"})",
        R"({"kind":"collect","amount_paise":50000,"date":"2026-12-15","person":"Rohan","to":"bank"})",
    };
    for (const char* e : entries) {
        auto entry = make(e);
        CHECK(entry != nullptr);
        if (entry) CHECK(Ledger::valid(entry->postings()));
    }
}

TEST(a_month_of_money_adds_up) {
    Ledger l;
    auto post = [&](const char* json) {
        auto e = make(json);
        CHECK(e && l.post(*e));
    };
    post(R"({"kind":"income","amount_paise":5000000,"date":"2026-12-01","category":"salary","to":"bank"})");
    post(R"({"kind":"transfer","amount_paise":200000,"date":"2026-12-02","from":"bank","to":"cash"})");
    post(R"({"kind":"expense","amount_paise":25000,"date":"2026-12-03","category":"travel","from":"cash"})");
    post(R"({"kind":"expense","amount_paise":3000000,"date":"2026-12-04","category":"shopping","from":"card:c1"})");
    post(R"({"kind":"lend","amount_paise":400000,"date":"2026-12-05","person":"Rohan","from":"bank"})");
    // salary 50,000 → 2,000 cash out → 250 auto in cash → 30,000 on the card → 4,000 lent to Rohan
    CHECK_EQ(l.balance(kBank), Money::from_rupees(50000 - 2000 - 4000));
    CHECK_EQ(l.balance(kCash), Money::from_rupees(2000 - 250));
    CHECK_EQ(l.balance(kCard), Money::from_rupees(-30000));  // you owe 30,000
    CHECK_EQ(l.balance({AccountType::Asset, "receivable:rohan"}), Money::from_rupees(4000));
    CHECK_EQ(l.net_worth(), Money::from_rupees(50000 - 250 - 30000));  // lending did not make you poorer
    CHECK(l.balanced());
    // paying the card bill moves money, it is not spending again
    post(R"({"kind":"transfer","amount_paise":3000000,"date":"2026-12-20","from":"bank","to":"card:c1"})");
    CHECK_EQ(l.balance(kCard), Money());
    CHECK_EQ(l.net_worth(), Money::from_rupees(50000 - 250 - 30000));
    // Rohan pays back
    post(R"({"kind":"collect","amount_paise":400000,"date":"2026-12-25","person":"rohan ","to":"bank"})");
    CHECK_EQ(l.balance({AccountType::Asset, "receivable:rohan"}), Money());
}

TEST(undo_restores_exactly) {
    std::mt19937 rng(3);
    const char* kinds[] = {"expense", "income", "transfer", "lend", "collect"};
    Ledger l;
    std::vector<std::unique_ptr<Entry>> posted;
    for (int i = 0; i < 2000; ++i) {
        const std::string kind = kinds[rng() % 5];
        const long long paise = 1 + static_cast<long long>(rng() % 10000000);
        std::string json = R"({"kind":")" + kind + R"(","amount_paise":)" + std::to_string(paise) +
                           R"(,"date":"2026-12-15","person":"P)" + std::to_string(rng() % 5) + "\"";
        if (kind == "expense") json += R"(,"category":"food","from":"card:c1")";
        if (kind == "income") json += R"(,"category":"salary","to":"bank")";
        if (kind == "transfer") json += R"(,"from":"bank","to":"cash")";
        json += "}";
        auto e = make(json);
        CHECK(e && l.post(*e));
        posted.push_back(std::move(e));
        if (!l.balanced()) {
            CHECK(false);
            break;
        }
    }
    for (auto it = posted.rbegin(); it != posted.rend(); ++it) l.reverse(**it);
    CHECK(l.balances().empty());
}

TEST(bad_entries_are_refused_with_a_reason) {
    std::string why;
    auto bad = [&](const char* json) {
        auto j = parse_json(json);
        return !j || !Entry::from_json(*j, why);
    };
    CHECK(bad(R"({"kind":"expense","amount_paise":0,"date":"2026-12-15","category":"food"})"));
    CHECK(bad(R"({"kind":"expense","amount_paise":-5,"date":"2026-12-15","category":"food"})"));
    CHECK(bad(R"({"kind":"expense","amount_paise":100,"date":"2026-02-30","category":"food"})"));
    CHECK(bad(R"({"kind":"expense","amount_paise":100,"date":"2026-12-15","category":"salary"})"));  // income category
    CHECK(bad(R"({"kind":"income","amount_paise":100,"date":"2026-12-15","category":"food"})"));
    CHECK(bad(R"({"kind":"income","amount_paise":100,"date":"2026-12-15","to":"card:c1"})"));  // income onto a card
    CHECK(bad(R"({"kind":"lend","amount_paise":100,"date":"2026-12-15"})"));                     // to whom?
    CHECK(bad(R"({"kind":"transfer","amount_paise":100,"date":"2026-12-15","from":"bank","to":"bank"})"));
    CHECK(bad(R"({"kind":"gamble","amount_paise":100,"date":"2026-12-15"})"));
    CHECK(bad(R"({"kind":"expense","amount_paise":10.5,"date":"2026-12-15"})"));  // money is never a float
    CHECK(!why.empty());
}

TEST(your_own_categories_carry_their_kind) {
    std::string why;
    auto ok = [&](const char* json) {
        auto j = parse_json(json);
        return j && Entry::from_json(*j, why);
    };
    CHECK(ok(R"({"kind":"expense","amount_paise":45000,"date":"2026-12-15","category":"e:zomato"})"));
    CHECK(ok(R"({"kind":"income","amount_paise":100,"date":"2026-12-15","category":"i:freelance-2"})"));
    CHECK(!ok(R"({"kind":"income","amount_paise":100,"date":"2026-12-15","category":"e:zomato"})"));   // a spend category
    CHECK(!ok(R"({"kind":"expense","amount_paise":100,"date":"2026-12-15","category":"i:freelance"})"));
    CHECK(!ok(R"({"kind":"expense","amount_paise":100,"date":"2026-12-15","category":"e:"})"));        // no key
    CHECK(!ok(R"({"kind":"expense","amount_paise":100,"date":"2026-12-15","category":"e:a b"})"));     // bad letters
    CHECK(!ok(R"({"kind":"expense","amount_paise":100,"date":"2026-12-15","category":"q:zomato"})"));
}

TEST(json_round_trips_and_rejects_junk) {
    auto j = parse_json(R"({"a":[1,-2,{"b":"x\"y\u0939"}],"t":true,"f":false,"n":null})");
    CHECK(j.has_value());
    if (j) {
        CHECK_EQ(j->get("a")->items[1].i, -2);
        CHECK_EQ(j->get("a")->items[2].str("b"), std::string_view("x\"yह"));
        CHECK(j->get("t")->b);
        CHECK(!j->get("f")->b);
    }
    const std::vector<std::string> junk{"", "{", "[1,]", "{\"a\":}", "\"\\x\"", "01x", std::string(40, '[')};
    for (const std::string& j2 : junk) CHECK(!parse_json(j2));
    JsonWriter w;
    w.begin_object().key("s").value("a\"b\n").key("n").value(5).key("l").begin_array().value(true).null().end_array().end_object();
    CHECK_EQ(w.str(), std::string(R"({"s":"a\"b\n","n":5,"l":[true,null]})"));
}
