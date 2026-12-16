#include <chrono>

#include "check.hpp"
#include "hisaab/parser.hpp"

using namespace hisaab;

namespace {

// Tuesday, 15 December 2026
ParseContext base() {
    ParseContext c;
    c.today = *Date::from_ymd(2026, 12, 15);
    return c;
}

struct Want {
    const char* text;
    const char* intent;
    long long rupees;          // -1: no amount
    const char* category;      // nullptr: none
    const char* person;        // nullptr: none
    const char* date;          // nullptr: today, not said
    const char* account;       // nullptr: none; else the kind
};

// Real sentences, the way people type or dictate them, and what they must mean.
const Want kSentences[] = {
    {"250 spent on rapido", "expense", 250, "travel", nullptr, nullptr, nullptr},
    {"chai ke 210", "expense", 210, "food", nullptr, nullptr, nullptr},
    {"210 spent on chai", "expense", 210, "food", nullptr, nullptr, nullptr},
    {"salary 50k aayi", "income", 50000, "salary", nullptr, nullptr, nullptr},
    {"received 50 k salary", "income", 50000, "salary", nullptr, nullptr, nullptr},
    {"hdfc card ka 30k bill 5 ko", "bill_due", 30000, nullptr, nullptr, "2027-01-05", "card"},
    {"Rohan ko 4000 dene hain 20 ko", "owe", 4000, nullptr, "Rohan", "2026-12-20", nullptr},
    {"kal petrol 500", "expense", 500, "fuel", nullptr, "2026-12-14", nullptr},
    {"dhai sau ka petrol", "expense", 250, "fuel", nullptr, nullptr, nullptr},
    {"swiggy 450 upi", "expense", 450, "food", nullptr, nullptr, "upi"},
    {"mummy ko 2000 diye", "pay_to", 2000, nullptr, "Mummy", nullptr, nullptr},
    {"Rohan se 500 udhaar liye", "borrow", 500, nullptr, "Rohan", nullptr, nullptr},
    {"Rohan ko 500 udhaar diye", "lend", 500, nullptr, "Rohan", nullptr, nullptr},
    {"lent Rohan 500", "lend", 500, nullptr, "Rohan", nullptr, nullptr},
    {"Rohan owes me 500", "owed", 500, nullptr, "Rohan", nullptr, nullptr},
    {"I owe Rohan 500", "owe", 500, nullptr, "Rohan", nullptr, nullptr},
    {"Rohan ne mujhe 500 diye", "receive_from", 500, nullptr, "Rohan", nullptr, nullptr},
    {"Rohan ne 500 wapas diye", "collect", 500, nullptr, "Rohan", nullptr, nullptr},
    {"Rohan ko 500 wapas diye", "repay", 500, nullptr, "Rohan", nullptr, nullptr},
    {"gave 500 to Rohan", "pay_to", 500, nullptr, "Rohan", nullptr, nullptr},
    {"got 500 from Rohan", "receive_from", 500, nullptr, "Rohan", nullptr, nullptr},
    {"kal 500 lene hain Rohan se", "owed", 500, nullptr, "Rohan", "2026-12-16", nullptr},
    {"Rohan Sharma ko 300 diye", "pay_to", 300, nullptr, "Rohan Sharma", nullptr, nullptr},
    {"agle somvar Rohan ko 1000 dene hain", "owe", 1000, nullptr, "Rohan", "2026-12-21", nullptr},
    {"2000 nikale atm se", "withdraw", 2000, nullptr, nullptr, nullptr, nullptr},
    {"bijli bill 1200", "expense", 1200, "bills", nullptr, nullptr, nullptr},
    {"bijli ka bill 1200 bharna hai 10 tarikh tak", "bill_due", 1200, nullptr, nullptr, "2027-01-10", nullptr},
    {"paid credit card bill 30000", "bill_paid", 30000, nullptr, nullptr, nullptr, "card"},
    {"is mahine food pe kitna gaya?", "question", -1, "food", nullptr, nullptr, nullptr},
    {"can I afford 3k shoes?", "question", 3000, "shopping", nullptr, nullptr, nullptr},
    {"spending this week", "question", -1, nullptr, nullptr, nullptr, nullptr},
    {"average daily spend", "question", -1, nullptr, nullptr, nullptr, nullptr},
    {"compare with last month", "question", -1, nullptr, nullptr, nullptr, nullptr},
    {"spending 200 on chai", "expense", 200, "food", nullptr, nullptr, nullptr},
    {"total 500 chai", "expense", 500, "food", nullptr, nullptr, nullptr},
    {"rapdio 120", "expense", 120, "travel", nullptr, nullptr, nullptr},
    {"रैपिडो 250", "expense", 250, "travel", nullptr, nullptr, nullptr},
    {"चाय के 20 रुपये", "expense", 20, "food", nullptr, nullptr, nullptr},
    {"दो सौ पचास का पेट्रोल", "expense", 250, "fuel", nullptr, nullptr, nullptr},
    {"parso movie 600", "expense", 600, "entertainment", nullptr, "2026-12-13", nullptr},
    {"pichhle shukravar dinner 1200", "expense", 1200, "food", nullptr, "2026-12-11", nullptr},
    {"3 din pehle groceries 800", "expense", 800, "groceries", nullptr, "2026-12-12", nullptr},
    {"5 jan ko rent 15000 dena hai", "expense", 15000, "rent", nullptr, "2027-01-05", nullptr},
    {"on 5th paid 200 for parking", "expense", 200, "travel", nullptr, "2026-12-05", nullptr},
    {"zomato 1,250.50", "expense", 1250, "food", nullptr, nullptr, nullptr},
    {"refund 799 from amazon", "income", 799, "refund", nullptr, nullptr, nullptr},
    {"petrol", "expense", -1, "fuel", nullptr, nullptr, nullptr},
    {"uber eats 300", "expense", 300, "food", nullptr, nullptr, nullptr},
    {"ghar ka kiraya 8000", "expense", 8000, "rent", nullptr, nullptr, nullptr},
    {"dukaan se saman liya 200", "expense", 200, nullptr, nullptr, nullptr, nullptr},
    {"25/12 cake 900", "expense", 900, "food", nullptr, "2025-12-25", nullptr},
    {"medicine 340 cash", "expense", 340, "health", nullptr, nullptr, "cash"},
    {"netflix 649 card se", "expense", 649, "entertainment", nullptr, nullptr, "card"},
    {"papa ne 5000 bheje", "receive_from", 5000, nullptr, "Papa", nullptr, nullptr},
    {"cashback 50 mila", "income", 50, "cashback", nullptr, nullptr, nullptr},
};

}  // namespace

TEST(sentences_mean_what_people_mean) {
    const Parser p;
    for (const Want& w : kSentences) {
        const auto rs = p.parse(w.text, base());
        if (rs.size() != 1) {
            check::fail(__FILE__, __LINE__, std::string(w.text) + ": " + std::to_string(rs.size()) + " entries");
            continue;
        }
        const ParseResult& r = rs[0];
        auto bad = [&](const std::string& what, const std::string& got, const std::string& want) {
            check::fail(__FILE__, __LINE__, std::string("\"") + w.text + "\" " + what + ": got " + got + ", want " + want);
        };
        ++check::checks();
        if (r.intent != w.intent) bad("intent", r.intent, w.intent);
        const long long got = r.amount ? r.amount->paise() / 100 : -1;
        if (got != w.rupees) bad("amount", std::to_string(got), std::to_string(w.rupees));
        const std::string cat = r.category.value_or("-"), want_cat = w.category ? w.category : "-";
        if (cat != want_cat) bad("category", cat, want_cat);
        const std::string person = r.person.value_or("-"), want_person = w.person ? w.person : "-";
        if (person != want_person) bad("person", person, want_person);
        const std::string date = r.date.iso(), want_date = w.date ? w.date : "2026-12-15";
        if (date != want_date) bad("date", date, want_date);
        if (static_cast<bool>(w.date) != r.date_said) bad("date_said", r.date_said ? "yes" : "no", w.date ? "yes" : "no");
        const std::string acc = r.account ? r.account->kind : "-", want_acc = w.account ? w.account : "-";
        if (acc != want_acc) bad("account", acc, want_acc);
    }
}

TEST(kal_is_yesterday_for_a_spend_and_tomorrow_for_a_due) {
    const Parser p;
    CHECK_EQ(p.parse("kal chai 20", base())[0].date.iso(), std::string("2026-12-14"));
    CHECK_EQ(p.parse("kal Rohan ko 500 dene hain", base())[0].date.iso(), std::string("2026-12-16"));
    CHECK_EQ(p.parse("parso bijli ka bill bharna hai 900", base())[0].date.iso(), std::string("2026-12-17"));
    CHECK(p.parse("kal Rohan ko 500 dene hain", base())[0].future);
}

TEST(your_cards_and_words_come_first) {
    ParseContext c = base();
    c.cards.push_back({"c1", "HDFC Millennia", {"hdfc"}});
    c.cards.push_back({"c2", "Amazon Pay ICICI", {"amazon card", "icici"}});
    c.words.emplace_back("bhaiya ki dukaan", "groceries");
    c.people.push_back("Anjali");
    const Parser p;
    auto r = p.parse("uber 340 hdfc card se", c)[0];
    CHECK(r.account.has_value());
    if (r.account) CHECK_EQ(r.account->id, std::string("c1"));
    r = p.parse("icici se 1200 shopping", c)[0];
    if (r.account) CHECK_EQ(r.account->id, std::string("c2"));
    else CHECK(false);
    r = p.parse("hdfcc card 500 petrol", c)[0];  // a typo in the card's name still finds it
    if (r.account) CHECK_EQ(r.account->id, std::string("c1"));
    else CHECK(false);
    r = p.parse("bhaiya ki dukaan 450", c)[0];
    CHECK_EQ(r.category.value_or("-"), std::string("groceries"));
    CHECK_EQ(r.category_source, std::string("yours"));
    r = p.parse("anjali 700", c)[0];  // someone you've paid before needs no "ko"
    CHECK_EQ(r.person.value_or("-"), std::string("Anjali"));
}

TEST(one_line_can_hold_several_entries) {
    const Parser p;
    auto rs = p.parse("chai 20, samosa 30", base());
    CHECK_EQ(rs.size(), 2u);
    if (rs.size() == 2) {
        CHECK_EQ(rs[0].amount->paise(), 2000);
        CHECK_EQ(rs[1].amount->paise(), 3000);
        CHECK_EQ(rs[1].note, std::string("Samosa"));
    }
    rs = p.parse("kal petrol 500 aur chai 20", base());
    CHECK_EQ(rs.size(), 2u);
    if (rs.size() == 2) {
        CHECK_EQ(rs[1].date.iso(), std::string("2026-12-14"));  // "kal" was said once, for both
        CHECK_EQ(rs[1].category.value_or("-"), std::string("food"));
    }
    rs = p.parse("200 chai aur samosa", base());  // one amount: one entry
    CHECK_EQ(rs.size(), 1u);
    CHECK_EQ(rs[0].note, std::string("Chai samosa"));
    rs = p.parse("two hundred and fifty on chai", base());  // "and" inside a number
    CHECK_EQ(rs.size(), 1u);
    CHECK_EQ(rs[0].amount->paise(), 25000);
}

TEST(what_it_could_not_read_is_listed_not_guessed) {
    const Parser p;
    auto r = p.parse("xyzabc 500", base())[0];
    CHECK_EQ(r.intent, std::string("expense"));
    CHECK(!r.category);
    CHECK(r.missing == std::vector<std::string>{"category"});
    CHECK_EQ(r.note, std::string("Xyzabc"));
    r = p.parse("Rohan ko dene hain", base())[0];
    CHECK(r.missing == std::vector<std::string>{"amount"});
    r = p.parse("31 feb ko 500", base())[0];
    CHECK(std::find(r.missing.begin(), r.missing.end(), "date") != r.missing.end());
    r = p.parse("2 samosa 3 chai", base())[0];  // two small numbers, no way to tell
    CHECK(r.amount_ambiguous);
    r = p.parse("bijli ka bill bharna hai 900", base())[0];
    CHECK(std::find(r.missing.begin(), r.missing.end(), "date") != r.missing.end());
}

TEST(spans_point_at_the_words) {
    const auto r = Parser{}.parse("250 spent on rapido kal", base())[0];
    bool amount = false, category = false, date = false;
    for (const auto& s : r.spans) {
        if (s.role == "amount") amount = s.begin == 0 && s.end == 3;
        if (s.role == "category") category = s.begin == 13 && s.end == 19;
        if (s.role == "date") date = s.begin == 20 && s.end == 23;
    }
    CHECK(amount);
    CHECK(category);
    CHECK(date);
}

TEST(parsing_is_fast) {
    const Parser p;
    const ParseContext c = base();
    const auto start = std::chrono::steady_clock::now();
    int n = 0;
    for (int rep = 0; rep < 200; ++rep)
        for (const Want& w : kSentences) {
            n += static_cast<int>(p.parse(w.text, c).size());
        }
    const double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count() / n;
    std::cout << "      " << us << " us per sentence\n";
#ifdef HISAAB_SANITIZED
    CHECK(n > 0);  // a Debug build under ASan + UBSan: the time measures the sanitizers, so only finishing counts
#else
    CHECK(us < 500);
#endif
}

// Your own categories: words you give a category ("zomato" → Food › Zomato, "sutta" → Cigarettes) beat the
// built-in words, and an income word never lands on a spend.
TEST(your_own_categories) {
    ParseContext c = base();
    c.words.emplace_back("zomato", "e:zomato");
    c.words.emplace_back("swiggy", "e:swiggy");
    c.words.emplace_back("cigarettes", "e:cig");
    c.words.emplace_back("sutta", "e:cig");
    c.words.emplace_back("freelance", "i:freelance");
    c.words.emplace_back("broken", "x:nope");  // not a category id: ignored
    const Parser p;
    auto r = p.parse("zomato 450", c)[0];
    CHECK_EQ(r.category.value_or("-"), std::string("e:zomato"));
    CHECK_EQ(r.category_source, std::string("yours"));
    r = p.parse("swiggy pe 300 upi", c)[0];  // built in, swiggy is food; yours wins
    CHECK_EQ(r.category.value_or("-"), std::string("e:swiggy"));
    r = p.parse("2 sutta 40", c)[0];
    CHECK_EQ(r.category.value_or("-"), std::string("e:cig"));
    r = p.parse("freelance ke 20000 aaye", c)[0];
    CHECK_EQ(r.intent, std::string("income"));
    CHECK_EQ(r.category.value_or("-"), std::string("i:freelance"));
    r = p.parse("broken 100", c)[0];
    CHECK(r.category.value_or("-") != "x:nope");
    const auto several = p.parse("zomato 450 aur cigarettes 200", c);
    CHECK_EQ(several.size(), std::size_t{2});
    if (several.size() == 2) {
        CHECK_EQ(several[0].category.value_or("-"), std::string("e:zomato"));
        CHECK_EQ(several[1].category.value_or("-"), std::string("e:cig"));
    }
}

// Long sentences, as people say them: several entries, with or without "aur" between them.
TEST(long_sentences_become_every_entry_in_them) {
    ParseContext c = base();
    c.people = {"Rohan", "Meher"};
    c.words.emplace_back("zomato", "e:zomato");
    c.words.emplace_back("swiggy", "e:swiggy");
    c.words.emplace_back("cigarettes", "e:cig");
    c.words.emplace_back("cigarette", "e:cig");
    c.words.emplace_back("sutta", "e:cig");
    struct Long {
        const char* text;
        std::vector<std::string> want;  // intent amount category-or-person per entry
    };
    const std::vector<Long> cases = {
        {"aaj zomato pe 450, swiggy 300, cigarettes 200 aur Rohan ko 500 diye",
         {"expense 450 e:zomato", "expense 300 e:swiggy", "expense 200 e:cig", "pay_to 500 Rohan"}},
        {"aaj ka kharcha: chai 20 samosa 30 auto 50", {"expense 20 food", "expense 30 food", "expense 50 travel"}},
        {"breakfast 120 lunch 250 dinner 400", {"expense 120 food", "expense 250 food", "expense 400 food"}},
        {"uber 230 ola 180 rapido 90", {"expense 230 travel", "expense 180 travel", "expense 90 travel"}},
        {"yesterday i spent 500 on groceries 200 on fruits and 100 on milk",
         {"expense 500 groceries", "expense 200 groceries", "expense 100 groceries"}},
        {"2.5k ka jacket liya 1.2k ke shoes", {"expense 2500 shopping", "expense 1200 shopping"}},
        {"kal raat dinner 1200 ka hua aur uber se ghar aaya 350", {"expense 1200 food", "expense 350 travel"}},
        {"Rohan ko 2000 udhaar diye aur usne 500 wapas kar diye", {"lend 2000 Rohan", "collect 500 Rohan"}},
        {"aaj office ke paas momos 80 khaye, cold drink 40 aur cigarette 30",
         {"expense 80 food", "expense 40 food", "expense 30 e:cig"}},
        {"salary 50000 aayi aur usme se 15000 rent diya", {"income 50000 salary", "expense 15000 rent"}},
        {"is mahine ka rent 15000 aur maid ko 3000", {"expense 15000 rent", "expense 3000 bills"}},
        // one entry, not a list: a count, a share of a bill, a time, a weight
        {"aaj 3 cigarette li 60 ki", {"expense 60 e:cig"}},
        {"aaj subah 7 baje chai 20 pi", {"expense 20 food"}},
        {"3 kg aloo 60", {"expense 60 groceries"}},
        {"2 mahine ka rent 30000", {"expense 30000 rent"}},
    };
    const Parser p;
    for (const Long& l : cases) {
        const auto rs = p.parse(l.text, c);
        std::vector<std::string> got;
        for (const ParseResult& r : rs)
            got.push_back(r.intent + " " + (r.amount ? std::to_string(r.amount->paise() / 100) : "-") + " " +
                          r.category.value_or(r.person.value_or("-")));
        if (got != l.want) {
            std::string g;
            for (const auto& x : got) g += "[" + x + "] ";
            check::fail(__FILE__, __LINE__, std::string(l.text) + " -> " + g);
        }
        ++check::checks();
    }
    // the list's ambiguity stays visible when nothing names the pieces apart
    CHECK(p.parse("bill 2400 aaya mera share 800", c)[0].amount_ambiguous);
}
