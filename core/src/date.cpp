#include "hisaab/date.hpp"

namespace hisaab {
namespace {

std::int32_t days_from_civil(int y, unsigned m, unsigned d) {
    y -= m <= 2;
    const int era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = static_cast<unsigned>(y - era * 400);
    const unsigned doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<int>(doe) - 719468;
}

}  // namespace

int Date::days_in_month(int y, int m) {
    static constexpr int kDays[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    return m == 2 && leap(y) ? 29 : kDays[m - 1];
}

std::optional<Date> Date::from_ymd(int y, int m, int d) {
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m)) return std::nullopt;
    Date out;
    out.serial_ = days_from_civil(y, static_cast<unsigned>(m), static_cast<unsigned>(d));
    out.y_ = static_cast<std::int16_t>(y);
    out.m_ = static_cast<std::int8_t>(m);
    out.d_ = static_cast<std::int8_t>(d);
    return out;
}

Date Date::from_serial(std::int32_t z) {
    Date out;
    out.serial_ = z;
    z += 719468;
    const int era = (z >= 0 ? z : z - 146096) / 146097;
    const unsigned doe = static_cast<unsigned>(z - era * 146097);
    const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const unsigned mp = (5 * doy + 2) / 153;
    const unsigned d = doy - (153 * mp + 2) / 5 + 1;
    const unsigned m = mp < 10 ? mp + 3 : mp - 9;
    out.y_ = static_cast<std::int16_t>(static_cast<int>(yoe) + era * 400 + (m <= 2));
    out.m_ = static_cast<std::int8_t>(m);
    out.d_ = static_cast<std::int8_t>(d);
    return out;
}

std::optional<Date> Date::parse_iso(std::string_view s) {
    if (s.size() != 10 || s[4] != '-' || s[7] != '-') return std::nullopt;
    auto num = [&](std::size_t at, std::size_t len) {
        int v = 0;
        for (std::size_t i = at; i < at + len; ++i) {
            if (s[i] < '0' || s[i] > '9') return -1;
            v = v * 10 + (s[i] - '0');
        }
        return v;
    };
    const int y = num(0, 4), m = num(5, 2), d = num(8, 2);
    if (y < 0 || m < 0 || d < 0) return std::nullopt;
    return from_ymd(y, m, d);
}

int Date::weekday() const {
    // 1970-01-01 was a Thursday (3 when Monday is 0).
    return static_cast<int>(((serial_ % 7) + 7 + 3) % 7);
}

std::string Date::iso() const {
    std::string s = std::to_string(y_);
    s += m_ < 10 ? "-0" : "-";
    s += std::to_string(m_);
    s += d_ < 10 ? "-0" : "-";
    s += std::to_string(d_);
    return s;
}

}  // namespace hisaab
