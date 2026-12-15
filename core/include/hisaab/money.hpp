#pragma once
#include <compare>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace hisaab {

// Rupees held exactly, as a whole number of paise. Money is never a float: 0.10 + 0.20 must be 0.30.
// A value object: immutable, compared by value, and the only way amounts move through the core.
class Money {
public:
    // Largest amount a single entry may carry: ₹1,000 crore (10^12 paise). Sums of millions of entries
    // stay far below the int64 limit, so additions need no overflow checks.
    static constexpr std::int64_t kMaxPaise = 1'000'000'000'000LL;

    constexpr Money() = default;
    static constexpr Money from_paise(std::int64_t p) { return Money(p); }
    static constexpr Money from_rupees(std::int64_t r) { return Money(r * 100); }
    // "250", "250.5", "250.50", "1,20,000". At most 2 decimals (extra zeros allowed), at most kMaxPaise.
    static std::optional<Money> parse(std::string_view text);

    constexpr std::int64_t paise() const { return paise_; }
    constexpr bool is_zero() const { return paise_ == 0; }
    constexpr bool positive() const { return paise_ > 0; }
    constexpr Money abs() const { return Money(paise_ < 0 ? -paise_ : paise_); }

    constexpr Money operator-() const { return Money(-paise_); }
    constexpr Money operator+(Money o) const { return Money(paise_ + o.paise_); }
    constexpr Money operator-(Money o) const { return Money(paise_ - o.paise_); }
    constexpr Money& operator+=(Money o) { paise_ += o.paise_; return *this; }
    constexpr Money& operator-=(Money o) { paise_ -= o.paise_; return *this; }
    constexpr auto operator<=>(const Money&) const = default;

    // "₹1,20,000.50" with Indian grouping (last three digits, then pairs); ".00" is left out.
    std::string format(bool symbol = true) const;

private:
    constexpr explicit Money(std::int64_t p) : paise_(p) {}
    std::int64_t paise_ = 0;
};

}  // namespace hisaab
