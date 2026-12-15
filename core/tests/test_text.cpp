#include <algorithm>
#include <random>

#include "check.hpp"
#include "hisaab/fuzzy.hpp"
#include "hisaab/lexicon.hpp"
#include "hisaab/text.hpp"
#include "hisaab/trie.hpp"

using namespace hisaab;

TEST(tokens_split_words_numbers_and_symbols) {
    const auto t = tokenize("₹1,20,000.50 kal Rohan ko 50k, 5th");
    CHECK_EQ(t.size(), 10u);
    CHECK_EQ(t[0].text, std::string("₹"));
    CHECK(t[1].kind == Token::Kind::Number);
    CHECK_EQ(t[1].text, std::string("120000.50"));
    CHECK(t[1].glued);
    CHECK_EQ(t[3].raw, std::string("Rohan"));
    CHECK(t[3].capitalised);
    CHECK_EQ(t[3].text, std::string("rohan"));
    CHECK_EQ(t[5].text, std::string("50"));
    CHECK_EQ(t[6].text, std::string("k"));
    CHECK(t[6].glued);
    CHECK_EQ(t[7].text, std::string(","));
    CHECK_EQ(t[9].text, std::string("th"));
}

TEST(offsets_are_utf16_for_javascript) {
    // Devanagari letters are one UTF-16 unit each (three bytes each in UTF-8)
    const auto t = tokenize("चाय 20");
    CHECK_EQ(t.size(), 2u);
    CHECK_EQ(t[0].begin, 0u);
    CHECK_EQ(t[0].end, 3u);
    CHECK_EQ(t[1].begin, 4u);
    CHECK_EQ(t[1].end, 6u);
    const auto e = tokenize("😀 chai");  // an emoji is two UTF-16 units
    CHECK_EQ(e.size(), 1u);
    CHECK_EQ(e[0].begin, 3u);
}

TEST(devanagari_spellings_and_digits_normalise) {
    CHECK_EQ(normalise_word("हज़ार"), normalise_word("हजार"));                   // nukta as a separate mark
    CHECK_EQ(normalise_word("\xE0\xA5\x9B"), normalise_word("ज"));               // precomposed ज़ (U+095B)
    CHECK_EQ(normalise_word("पाँच"), normalise_word("पांच"));                    // chandrabindu / anusvara
    const auto t = tokenize("२५०");                                              // Devanagari digits
    CHECK_EQ(t.size(), 1u);
    CHECK_EQ(t[0].text, std::string("250"));
}

TEST(bad_utf8_never_crashes) {
    const std::string junk = std::string("chai \xFF\xFE 20 \xE0\xA4") + "\xC0\x80" + " \xED\xA0\x80";
    const auto t = tokenize(junk);
    CHECK(t.size() >= 2);
    CHECK_EQ(t[0].text, std::string("chai"));
    CHECK_EQ(t[1].text, std::string("20"));
}

TEST(skeleton_absorbs_hinglish_spelling) {
    CHECK_EQ(skeleton("pachaas"), skeleton("pachas"));
    CHECK_EQ(skeleton("teen"), std::string("tin"));
    CHECK_EQ(skeleton("coffee"), skeleton("cofee"));
    CHECK_EQ(skeleton("phone"), std::string("fone"));
    CHECK(skeleton("saath") != skeleton("saat"));  // 60 and 7 must stay apart
    CHECK(skeleton("pachchis") != skeleton("pachas"));
}

TEST(edit_distances) {
    auto lev = [](const char* a, const char* b) { return levenshtein(to_u32(a), to_u32(b)); };
    auto osa = [](const char* a, const char* b) { return osa_distance(to_u32(a), to_u32(b)); };
    CHECK_EQ(lev("rapido", "rapido"), 0);
    CHECK_EQ(lev("rapido", "rapdo"), 1);
    CHECK_EQ(lev("rapido", "rapdio"), 2);
    CHECK_EQ(osa("rapido", "rapdio"), 1);  // a swap is one edit
    CHECK_EQ(lev("kitten", "sitting"), 3);
    CHECK_EQ(lev("", "abc"), 3);
    CHECK_EQ(osa("ca", "abc"), 3);  // the OSA variant does not edit a substring twice
}

TEST(bk_tree_finds_exactly_what_a_full_scan_finds) {
    std::mt19937 rng(7);
    const std::string letters = "abcdeiklmnoprstu";
    auto word = [&] {
        std::string w(3 + rng() % 6, 'a');
        for (char& c : w) c = letters[rng() % letters.size()];
        return to_u32(w);
    };
    std::vector<std::u32string> words;
    BkTree tree;
    for (std::uint32_t i = 0; i < 2000; ++i) {
        words.push_back(word());
        tree.insert(words.back(), i);
    }
    int mismatches = 0;
    for (int q = 0; q < 300; ++q) {
        const auto query = word();
        for (int r = 0; r <= 2; ++r) {
            std::size_t brute = 0;
            std::vector<std::u32string> seen;
            for (const auto& w : words)
                if (levenshtein(query, w) <= r && std::find(seen.begin(), seen.end(), w) == seen.end()) {
                    seen.push_back(w);
                    ++brute;
                }
            if (tree.within(query, r).size() != brute) ++mismatches;
        }
    }
    CHECK_EQ(mismatches, 0);
}

TEST(trie_prefers_the_longest_phrase) {
    PhraseTrie<int> t;
    t.insert({"uber"}, 1);
    t.insert({"uber", "eats"}, 2);
    t.insert({"day", "before", "yesterday"}, 3);
    const std::vector<std::string> words{"uber", "eats", "day", "before"};
    auto m = t.longest(words, 0);
    CHECK_EQ(m.length, 2u);
    CHECK_EQ((*m.values)[0], 2);
    CHECK_EQ(t.longest(words, 2).length, 0u);  // "day before" alone is not a phrase
}

TEST(lexicon_has_no_conflicting_numbers) {
    // Two spellings that collapse to the same key must never mean two different numbers ("saath" 60 / "saat" 7).
    const Lexicon& lex = Lexicon::builtin();
    CHECK_EQ(lex.number_conflicts, 0);
    CHECK(lex.entries > 1000);
}
