#include "hisaab/money.hpp"

namespace hisaab {

std::optional<Money> Money::parse(std::string_view s) {
    std::int64_t rupees = 0;
    int digits = 0;
    std::size_t i = 0;
    for (; i < s.size() && s[i] != '.'; ++i) {
        const char c = s[i];
        if (c == ',' && digits > 0) continue;
        if (c < '0' || c > '9') return std::nullopt;
        rupees = rupees * 10 + (c - '0');
        if (++digits > 13) return std::nullopt;  // ₹10^13 is already past the limit; also guards overflow
    }
    if (digits == 0) return std::nullopt;
    std::int64_t paise = 0;
    if (i < s.size()) {  // s[i] == '.'
        int decimals = 0;
        for (++i; i < s.size(); ++i, ++decimals) {
            const char c = s[i];
            if (c < '0' || c > '9') return std::nullopt;
            if (decimals < 2) paise = paise * 10 + (c - '0');
            else if (c != '0') return std::nullopt;  // ₹1.505 is not an amount of money
        }
        if (decimals == 0) return std::nullopt;
        if (decimals == 1) paise *= 10;
    }
    const std::int64_t total = rupees * 100 + paise;
    if (total > kMaxPaise) return std::nullopt;
    return Money(total);
}

std::string Money::format(bool symbol) const {
    const std::int64_t a = paise_ < 0 ? -paise_ : paise_;
    const std::string whole = std::to_string(a / 100);
    std::string grouped;
    // Indian grouping: 12,34,56,789 — the last three digits, then groups of two.
    const std::size_t n = whole.size();
    for (std::size_t i = 0; i < n; ++i) {
        grouped += whole[i];
        const std::size_t left = n - 1 - i;  // digits still to come
        if (left > 0 && (left == 3 || (left > 3 && (left - 3) % 2 == 0))) grouped += ',';
    }
    std::string out;
    if (paise_ < 0) out += '-';
    if (symbol) out += "\xE2\x82\xB9";  // ₹
    out += grouped;
    if (const std::int64_t p = a % 100; p != 0) {
        out += '.';
        out += static_cast<char>('0' + p / 10);
        out += static_cast<char>('0' + p % 10);
    }
    return out;
}

}  // namespace hisaab
