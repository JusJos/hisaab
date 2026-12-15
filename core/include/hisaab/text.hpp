#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace hisaab {

// One piece of the input. Offsets are UTF-16 code units because the app highlights what was understood
// in a JavaScript string, which counts in UTF-16.
struct Token {
    enum class Kind : std::uint8_t { Word, Number, Symbol };
    Kind kind = Kind::Word;
    std::string text;  // normalised: Latin lowercased, Devanagari without nukta, digits ASCII, no thousands commas
    std::string key;   // what the lexicon is searched with: a spelling skeleton for Latin words, else text
    std::string raw;   // exactly as written
    std::uint32_t begin = 0, end = 0;
    bool devanagari = false;
    bool capitalised = false;
    bool glued = false;  // no space before it: the "k" of "50k", the "250" of "₹250", the "th" of "5th"
};

// Splits UTF-8 text into words, numbers and the few symbols that carry meaning (₹ ? / - , ;).
// Invalid UTF-8 never crashes it: a bad byte becomes U+FFFD and acts as a separator.
std::vector<Token> tokenize(std::string_view utf8);

// The normalisation applied to every word, input and lexicon alike.
std::string normalise_word(std::string_view utf8);

// Hinglish is written many ways ("pachaas", "pachas"; "teen", "tin"; "coffee", "cofee"). The skeleton
// keeps the consonants and the vowel shape: ee→i, oo→u, ph→f, ck→k, q→k, and doubled letters collapse.
std::string skeleton(std::string_view latin_lower);

// Key used for lexicon lookups: skeleton for Latin words, the normalised text otherwise.
std::string lookup_key(std::string_view normalised);

std::u32string to_u32(std::string_view utf8);
void append_utf8(std::string& out, char32_t c);

}  // namespace hisaab
