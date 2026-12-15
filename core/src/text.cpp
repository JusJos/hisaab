#include "hisaab/text.hpp"

namespace hisaab {
namespace {

struct Cp {
    char32_t c;
    std::uint32_t u16;   // UTF-16 offset of this code point
    std::uint32_t byte;  // byte offset in the input
};

bool cont(unsigned char b) { return (b & 0xC0) == 0x80; }

// Decodes UTF-8, replacing anything malformed (overlong, surrogate, truncated) with U+FFFD one byte at a time.
std::vector<Cp> decode(std::string_view s, std::uint32_t& total_u16) {
    std::vector<Cp> out;
    out.reserve(s.size());
    std::uint32_t u16 = 0;
    for (std::size_t i = 0; i < s.size();) {
        const auto b = static_cast<unsigned char>(s[i]);
        char32_t c = 0xFFFD;
        std::size_t n = 1;
        auto at = [&](std::size_t k) { return static_cast<unsigned char>(s[i + k]); };
        if (b < 0x80) {
            c = b;
        } else if ((b >> 5) == 0x6 && i + 1 < s.size() && cont(at(1))) {
            const char32_t v = ((b & 0x1Fu) << 6) | (at(1) & 0x3Fu);
            if (v >= 0x80) c = v, n = 2;
        } else if ((b >> 4) == 0xE && i + 2 < s.size() && cont(at(1)) && cont(at(2))) {
            const char32_t v = ((b & 0x0Fu) << 12) | ((at(1) & 0x3Fu) << 6) | (at(2) & 0x3Fu);
            if (v >= 0x800 && (v < 0xD800 || v > 0xDFFF)) c = v, n = 3;
        } else if ((b >> 3) == 0x1E && i + 3 < s.size() && cont(at(1)) && cont(at(2)) && cont(at(3))) {
            const char32_t v = ((b & 0x07u) << 18) | ((at(1) & 0x3Fu) << 12) | ((at(2) & 0x3Fu) << 6) | (at(3) & 0x3Fu);
            if (v >= 0x10000 && v <= 0x10FFFF) c = v, n = 4;
        }
        out.push_back({c, u16, static_cast<std::uint32_t>(i)});
        u16 += c > 0xFFFF ? 2 : 1;
        i += n;
    }
    total_u16 = u16;
    return out;
}

enum class Cls { Latin, Deva, Digit, Joiner, Apostrophe, Symbol, Separator };

Cls classify(char32_t c) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) return Cls::Latin;
    if (c >= 0xC0 && c <= 0x24F && c != 0xD7 && c != 0xF7) return Cls::Latin;  // accented names (José)
    if ((c >= '0' && c <= '9') || (c >= 0x966 && c <= 0x96F)) return Cls::Digit;
    if (c >= 0x900 && c <= 0x97F && c != 0x964 && c != 0x965 && c != 0x970) return Cls::Deva;
    if (c == 0x200C || c == 0x200D) return Cls::Joiner;
    if (c == '\'' || c == 0x2019) return Cls::Apostrophe;
    if (c == 0x20B9 || c == '?' || c == '/' || c == '-' || c == ',' || c == ';' || c == '\n') return Cls::Symbol;
    return Cls::Separator;
}

char digit_of(char32_t c) { return static_cast<char>('0' + (c >= 0x966 ? c - 0x966 : c - '0')); }

// Devanagari spelled several ways means the same word: nukta forms (ज़ = ज + ़, or precomposed U+095B)
// lose the nukta, chandrabindu becomes anusvara (पाँच/पांच), joiners disappear.
void append_normalised(std::string& out, char32_t c) {
    if (c >= 'A' && c <= 'Z') c = c - 'A' + 'a';
    if (c == 0x93C || c == 0x200C || c == 0x200D) return;
    if (c >= 0x958 && c <= 0x95F) {
        static constexpr char32_t kBase[] = {0x915, 0x916, 0x917, 0x91C, 0x921, 0x922, 0x92B, 0x92F};
        c = kBase[c - 0x958];
    }
    if (c == 0x901) c = 0x902;
    append_utf8(out, c);
}

}  // namespace

void append_utf8(std::string& out, char32_t c) {
    if (c < 0x80) {
        out += static_cast<char>(c);
    } else if (c < 0x800) {
        out += static_cast<char>(0xC0 | (c >> 6));
        out += static_cast<char>(0x80 | (c & 0x3F));
    } else if (c < 0x10000) {
        out += static_cast<char>(0xE0 | (c >> 12));
        out += static_cast<char>(0x80 | ((c >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (c & 0x3F));
    } else {
        out += static_cast<char>(0xF0 | (c >> 18));
        out += static_cast<char>(0x80 | ((c >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((c >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (c & 0x3F));
    }
}

std::u32string to_u32(std::string_view s) {
    std::uint32_t n = 0;
    std::u32string out;
    for (const Cp& cp : decode(s, n)) out += cp.c;
    return out;
}

std::string normalise_word(std::string_view s) {
    std::uint32_t n = 0;
    std::string out;
    for (const Cp& cp : decode(s, n)) {
        if (classify(cp.c) == Cls::Apostrophe) continue;
        if (classify(cp.c) == Cls::Digit) out += digit_of(cp.c);
        else append_normalised(out, cp.c);
    }
    return out;
}

std::string skeleton(std::string_view w) {
    std::string a;
    a.reserve(w.size());
    for (std::size_t i = 0; i < w.size(); ++i) {
        const char c = w[i], next = i + 1 < w.size() ? w[i + 1] : '\0';
        if (c == 'e' && next == 'e') { a += 'i'; ++i; continue; }
        if (c == 'o' && next == 'o') { a += 'u'; ++i; continue; }
        if (c == 'p' && next == 'h') { a += 'f'; ++i; continue; }
        if (c == 'c' && next == 'k') { a += 'k'; ++i; continue; }
        a += c == 'q' ? 'k' : c;
    }
    std::string b;
    b.reserve(a.size());
    for (const char c : a)
        if (b.empty() || b.back() != c) b += c;
    return b;
}

std::string lookup_key(std::string_view w) {
    for (const char c : w)
        if (static_cast<unsigned char>(c) >= 0x80) return std::string(w);  // Devanagari (or accented): as is
    return skeleton(w);
}

std::vector<Token> tokenize(std::string_view s) {
    std::uint32_t total_u16 = 0;
    const std::vector<Cp> cps = decode(s, total_u16);
    const std::size_t n = cps.size();
    auto cls = [&](std::size_t k) { return k < n ? classify(cps[k].c) : Cls::Separator; };
    auto u16_at = [&](std::size_t k) { return k < n ? cps[k].u16 : total_u16; };
    auto byte_at = [&](std::size_t k) { return k < n ? cps[k].byte : static_cast<std::uint32_t>(s.size()); };

    std::vector<Token> out;
    bool space_before = true;
    std::size_t i = 0;
    while (i < n) {
        const Cls c = cls(i);
        if (c == Cls::Separator || c == Cls::Joiner || c == Cls::Apostrophe) {
            space_before = true;
            ++i;
            continue;
        }
        Token t;
        t.begin = cps[i].u16;
        t.glued = !space_before && !out.empty();
        std::size_t j = i;
        if (c == Cls::Digit) {
            t.kind = Token::Kind::Number;
            bool dot = false;
            while (j < n) {
                const Cls cj = cls(j);
                if (cj == Cls::Digit) {
                    t.text += digit_of(cps[j].c);
                    ++j;
                } else if (cps[j].c == ',' && cls(j + 1) == Cls::Digit) {
                    ++j;  // 1,20,000 — grouping commas vanish
                } else if (cps[j].c == '.' && !dot && cls(j + 1) == Cls::Digit) {
                    dot = true;
                    t.text += '.';
                    ++j;
                } else {
                    break;
                }
            }
        } else if (c == Cls::Latin) {
            t.capitalised = cps[i].c >= 'A' && cps[i].c <= 'Z';
            while (j < n && (cls(j) == Cls::Latin || (cls(j) == Cls::Apostrophe && cls(j + 1) == Cls::Latin))) {
                if (cls(j) == Cls::Latin) append_normalised(t.text, cps[j].c);
                ++j;
            }
        } else if (c == Cls::Deva) {
            t.devanagari = true;
            while (j < n && (cls(j) == Cls::Deva || cls(j) == Cls::Joiner)) append_normalised(t.text, cps[j++].c);
        } else {  // Symbol
            t.kind = Token::Kind::Symbol;
            append_utf8(t.text, cps[j++].c);
        }
        t.end = u16_at(j);
        t.raw = std::string(s.substr(byte_at(i), byte_at(j) - byte_at(i)));
        t.key = t.kind == Token::Kind::Word ? lookup_key(t.text) : t.text;
        out.push_back(std::move(t));
        space_before = false;
        i = j;
    }
    return out;
}

}  // namespace hisaab
