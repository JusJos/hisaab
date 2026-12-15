#include "check.hpp"
#include "hisaab/date.hpp"
#include "hisaab/money.hpp"

using namespace hisaab;

TEST(money_parses_rupees_and_paise_exactly) {
    CHECK_EQ(Money::parse("250")->paise(), 25000);
    CHECK_EQ(Money::parse("250.5")->paise(), 25050);
    CHECK_EQ(Money::parse("250.50")->paise(), 25050);
    CHECK_EQ(Money::parse("0.05")->paise(), 5);
    CHECK_EQ(Money::parse("1,20,000")->paise(), 12000000);
    CHECK_EQ(Money::parse("1.500")->paise(), 150);  // extra zeros are fine
    CHECK(!Money::parse("1.505"));                  // a third paise digit is not money
    CHECK(!Money::parse(""));
    CHECK(!Money::parse("."));
    CHECK(!Money::parse("12a"));
    CHECK(!Money::parse("99999999999999"));  // past ₹1,000 crore
    CHECK_EQ(Money::parse("10000000000")->paise(), Money::kMaxPaise);
    // 0.1 + 0.2 == 0.3: the reason money is never a float
    CHECK(*Money::parse("0.1") + *Money::parse("0.2") == *Money::parse("0.3"));
}

TEST(money_formats_with_indian_grouping) {
    CHECK_EQ(Money::from_paise(25000).format(), std::string("₹250"));
    CHECK_EQ(Money::from_paise(25050).format(), std::string("₹250.50"));
    CHECK_EQ(Money::from_rupees(1000).format(), std::string("₹1,000"));
    CHECK_EQ(Money::from_rupees(120000).format(), std::string("₹1,20,000"));
    CHECK_EQ(Money::from_rupees(12345678).format(), std::string("₹1,23,45,678"));
    CHECK_EQ(Money::from_paise(-5).format(), std::string("-₹0.05"));
    CHECK_EQ(Money::from_rupees(999).format(false), std::string("999"));
}

TEST(dates_round_trip_every_day_1900_to_2200) {
    int bad = 0;
    for (int y = 1900; y <= 2200; ++y)
        for (int m = 1; m <= 12; ++m)
            for (int d = 1; d <= Date::days_in_month(y, m); ++d) {
                const Date a = *Date::from_ymd(y, m, d);
                const Date b = Date::from_serial(a.serial());
                if (b.year() != y || b.month() != m || b.day() != d) ++bad;
                if (a.plus_days(1).serial() != a.serial() + 1) ++bad;
            }
    CHECK_EQ(bad, 0);
}

TEST(dates_know_calendars) {
    CHECK(!Date::from_ymd(2026, 2, 29));
    CHECK(Date::from_ymd(2028, 2, 29));
    CHECK(!Date::from_ymd(2100, 2, 29));  // not a leap year
    CHECK(Date::from_ymd(2000, 2, 29));   // is one
    CHECK(!Date::from_ymd(2026, 4, 31));
    CHECK_EQ(Date::from_ymd(2026, 12, 15)->weekday(), 1);  // Tuesday
    CHECK_EQ(Date::from_ymd(1970, 1, 1)->weekday(), 3);    // Thursday
    CHECK_EQ(Date::parse_iso("2026-12-15")->iso(), std::string("2026-12-15"));
    CHECK(!Date::parse_iso("2026-13-01"));
    CHECK(!Date::parse_iso("15-12-2026"));
    CHECK_EQ(Date::from_ymd(2026, 12, 31)->plus_days(1).iso(), std::string("2027-01-01"));
}
