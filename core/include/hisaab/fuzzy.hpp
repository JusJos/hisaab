#pragma once
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace hisaab {

// Classic edit distance: insert, delete, substitute. A true metric, which the BK-tree needs.
int levenshtein(std::u32string_view a, std::u32string_view b);

// Damerau-Levenshtein (optimal string alignment): also counts swapping two neighbours ("rapdio") as one
// edit, which is how people mistype on a phone. Not a metric, so it only ranks what the BK-tree finds.
int osa_distance(std::u32string_view a, std::u32string_view b);

// BK-tree: every child edge is labelled with its Levenshtein distance from the parent, so a search for
// words within distance r of q only descends edges labelled in [d-r, d+r] (triangle inequality) and skips
// most of the vocabulary. One OSA edit is at most two Levenshtein edits, so callers search with radius
// 2 × the OSA distance they accept, then filter by OSA.
class BkTree {
public:
    void insert(std::u32string word, std::uint32_t id);
    // (node, levenshtein) for every word within radius; read it with word(node) and id(node).
    std::vector<std::pair<std::uint32_t, int>> within(std::u32string_view q, int radius) const;
    const std::u32string& word(std::uint32_t node) const { return nodes_[node].word; }
    std::uint32_t id(std::uint32_t node) const { return nodes_[node].id; }
    std::size_t size() const { return nodes_.size(); }

private:
    struct Node {
        std::u32string word;
        std::uint32_t id;
        std::map<int, std::uint32_t> kids;  // distance → child node
    };
    std::vector<Node> nodes_;
};

}  // namespace hisaab
