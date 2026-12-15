#pragma once
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace hisaab {

// A trie over whole words: "day before yesterday", "dene hain", "credit card" are paths of three, two and
// two edges. Matching walks the input's words from a position and remembers the deepest node that ends a
// phrase, so the longest phrase wins ("uber eats" is food even though "uber" alone is travel).
template <typename V>
class PhraseTrie {
public:
    void insert(const std::vector<std::string>& words, V value) {
        std::uint32_t at = 0;
        for (const std::string& w : words) {
            auto it = nodes_[at].next.find(w);
            if (it == nodes_[at].next.end()) {
                it = nodes_[at].next.emplace(w, static_cast<std::uint32_t>(nodes_.size())).first;
                nodes_.emplace_back();
            }
            at = it->second;
        }
        nodes_[at].values.push_back(value);
    }

    struct Match {
        std::size_t length = 0;  // words matched
        const std::vector<V>* values = nullptr;
    };

    // keys[i], keys[i+1]... are the lookup keys of consecutive words; stops at the first empty key.
    Match longest(const std::vector<std::string>& keys, std::size_t i) const {
        Match best;
        std::uint32_t at = 0;
        for (std::size_t k = i; k < keys.size() && !keys[k].empty(); ++k) {
            auto it = nodes_[at].next.find(keys[k]);
            if (it == nodes_[at].next.end()) break;
            at = it->second;
            if (!nodes_[at].values.empty()) best = {k - i + 1, &nodes_[at].values};
        }
        return best;
    }

    std::size_t nodes() const { return nodes_.size(); }

private:
    struct Node {
        std::map<std::string, std::uint32_t, std::less<>> next;
        std::vector<V> values;
    };
    std::vector<Node> nodes_{1};
};

}  // namespace hisaab
