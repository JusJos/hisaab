#include <random>

#include "check.hpp"
#include "hisaab/parser.hpp"

using namespace hisaab;

namespace {

ParseContext ctx() {
    ParseContext c;
    c.today = *Date::from_ymd(2026, 12, 15);
    return c;
}

std::int64_t amount(const std::string& text) {
    const auto r = Parser{}.parse(text, ctx());
    return r.empty() || !r[0].amount ? -1 : r[0].amount->paise() / 100;
}

// Written independently of the lexicon (one common spelling each), to check the number grammar end to end.
const char* kHindi[100] = {
    "", "ek", "do", "teen", "char", "paanch", "chhe", "saat", "aath", "nau", "das", "gyarah", "barah", "terah",
    "chaudah", "pandrah", "solah", "satrah", "atharah", "unnis", "bees", "ikkis", "baais", "teis", "chaubis",
    "pachchis", "chhabbis", "sattais", "atthais", "untees", "tees", "ikattis", "battis", "taintis", "chautis",
    "paintis", "chhattis", "saintis", "adtis", "untalis", "chalis", "iktalis", "bayalis", "taintalis", "chavalis",
    "paintalis", "chhiyalis", "saintalis", "adtalis", "unchas", "pachaas", "ikyavan", "bavan", "tirepan",
    "chauvan", "pachpan", "chhappan", "sattavan", "atthavan", "unsath", "saath", "iksath", "basath", "tiresath",
    "chaunsath", "painsath", "chhiyasath", "sadsath", "adsath", "unhattar", "sattar", "ikhattar", "bahattar",
    "tihattar", "chauhattar", "pachhattar", "chhihattar", "sathattar", "athattar", "unasi", "assi", "ikyasi",
    "bayasi", "tirasi", "chaurasi", "pachasi", "chhiyasi", "sattasi", "atthasi", "navasi", "nabbe", "ikyanve",
    "baanve", "tiranve", "chauranve", "pachanve", "chhiyanve", "sattanve", "atthanve", "ninyanve",
};
const char* kOnes[] = {"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
                       "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"};
const char* kTens[] = {"", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"};

std::string hindi(int n) {  // 1 .. 99,99,999
    std::string s;
    auto part = [&](int v, const char* unit) {
        if (v == 0) return;
        s += (s.empty() ? "" : " ") + std::string(kHindi[v]);
        if (*unit) s += std::string(" ") + unit;
    };
    part(n / 100000, "lakh");
    part(n / 1000 % 100, "hazaar");
    part(n / 100 % 10, "sau");
    part(n % 100, "");
    return s;
}

std::string english_below_100(int n) {
    if (n < 20) return kOnes[n];
    return std::string(kTens[n / 10]) + (n % 10 ? std::string(" ") + kOnes[n % 10] : "");
}

std::string english(int n) {  // 1 .. 99,999
    std::string s;
    if (n >= 1000) s += english_below_100(n / 1000) + " thousand";
    if (n / 100 % 10) s += (s.empty() ? "" : " ") + std::string(kOnes[n / 100 % 10]) + " hundred";
    if (n % 100) s += (s.empty() ? "" : " ") + english_below_100(n % 100);
    return s;
}

}  // namespace

TEST(amounts_in_every_written_form) {
    CHECK_EQ(amount("250"), 250);
    CHECK_EQ(amount("₹250"), 250);
    CHECK_EQ(amount("rs 250"), 250);
    CHECK_EQ(amount("rs.250"), 250);
    CHECK_EQ(amount("250/-"), 250);
    CHECK_EQ(amount("1,20,000"), 120000);
    CHECK_EQ(amount("50k"), 50000);
    CHECK_EQ(amount("50 k"), 50000);
    CHECK_EQ(amount("1.5k"), 1500);
    CHECK_EQ(amount("1.5 lakh"), 150000);
    CHECK_EQ(amount("2 lakh 50 hazaar"), 250000);
    CHECK_EQ(amount("2 hazaar 500"), 2500);
    CHECK_EQ(amount("2 sau 50"), 250);
    CHECK_EQ(amount("dhai sau"), 250);
    CHECK_EQ(amount("dedh hazaar"), 1500);
    CHECK_EQ(amount("saade teen hazaar"), 3500);
    CHECK_EQ(amount("sava lakh"), 125000);
    CHECK_EQ(amount("paune do sau"), 175);
    CHECK_EQ(amount("hazaar rupaye"), 1000);
    CHECK_EQ(amount("pachaas rupaye"), 50);
    CHECK_EQ(amount("do sau pachaas"), 250);
    CHECK_EQ(amount("two fifty"), 250);
    CHECK_EQ(amount("two hundred and fifty"), 250);
    CHECK_EQ(amount("twenty five"), 25);
    CHECK_EQ(amount("ek crore"), 10000000);
    CHECK_EQ(amount("दो सौ पचास"), 250);
    CHECK_EQ(amount("ढाई हज़ार"), 2500);
    CHECK_EQ(amount("५०० रुपये"), 500);
}

TEST(numbers_that_are_not_the_amount) {
    CHECK_EQ(amount("chai 20 on 5th"), 20);        // 5th is a date
    CHECK_EQ(amount("Rohan ko 4000 dene hain 20 ko"), 4000);
    CHECK_EQ(amount("40 ke 2 samose"), 40);        // 2 is how many
    CHECK_EQ(amount("2 samosa 40"), 40);
    CHECK_EQ(amount("kal ek chai"), -1);           // "ek" is "a", not ₹1
    CHECK_EQ(amount("Rohan ke saath dinner"), -1); // "saath" is "with", not ₹60
    CHECK_EQ(amount("Rohan ke saath dinner 800"), 800);
    CHECK_EQ(amount("chai k 20"), 20);             // "k" is "ke" here, not thousand
    CHECK(Parser{}.parse("50 hazaar 2 lakh", ctx())[0].amount_ambiguous);  // two numbers: ask, don't pick
    CHECK_EQ(amount("3 din pehle 200"), 200);
    CHECK_EQ(amount("phone 9876543210123456"), -1);  // too big to be money
}

TEST(every_hindi_amount_up_to_a_crore_reads_back) {
    std::mt19937 rng(42);
    int wrong = 0, shown = 0;
    for (int k = 0; k < 4000; ++k) {
        const int n = k < 100 ? k + 1 : 1 + static_cast<int>(rng() % 9999999);
        const std::string words = hindi(n) + " rupaye";
        const auto got = amount(words);
        if (got != n) {
            ++wrong;
            if (shown++ < 5) std::cout << "      " << words << " -> " << got << " (want " << n << ")\n";
        }
    }
    CHECK_EQ(wrong, 0);
}

TEST(every_english_amount_up_to_a_lakh_reads_back) {
    int wrong = 0, shown = 0;
    for (int n = 1; n < 100000; n += (n < 1000 ? 1 : 37)) {
        const std::string words = english(n) + " rupees";
        const auto got = amount(words);
        if (got != n) {
            ++wrong;
            if (shown++ < 5) std::cout << "      " << words << " -> " << got << " (want " << n << ")\n";
        }
    }
    CHECK_EQ(wrong, 0);
}
