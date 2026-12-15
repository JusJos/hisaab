#pragma once
#include <compare>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace hisaab {

// A calendar day with no time zone (the phone decides what "today" is). Stored as days since 1970-01-01,
// so comparing and adding days is integer arithmetic; year/month/day come from Howard Hinnant's
// days_from_civil / civil_from_days algorithms (exact for the proleptic Gregorian calendar).
class Date {
public:
    constexpr Date() = default;
    static std::optional<Date> from_ymd(int y, int m, int d);  // nullopt for 31 Feb, year outside 1900..2200
    static std::optional<Date> parse_iso(std::string_view s);  // "2026-12-15"
    static Date from_serial(std::int32_t days);

    std::int32_t serial() const { return serial_; }
    int year() const { return y_; }
    int month() const { return m_; }
    int day() const { return d_; }
    int weekday() const;  // 0 = Monday ... 6 = Sunday
    Date plus_days(int n) const { return from_serial(serial_ + n); }
    std::string iso() const;

    static int days_in_month(int y, int m);
    static bool leap(int y) { return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0; }

    auto operator<=>(const Date& o) const { return serial_ <=> o.serial_; }
    bool operator==(const Date& o) const { return serial_ == o.serial_; }

private:
    std::int32_t serial_ = 0;
    std::int16_t y_ = 1970;
    std::int8_t m_ = 1, d_ = 1;
};

}  // namespace hisaab
