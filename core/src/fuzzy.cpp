#include "hisaab/fuzzy.hpp"

#include <algorithm>

namespace hisaab {

int levenshtein(std::u32string_view a, std::u32string_view b) {
    std::vector<int> prev(b.size() + 1), cur(b.size() + 1);
    for (std::size_t j = 0; j <= b.size(); ++j) prev[j] = static_cast<int>(j);
    for (std::size_t i = 1; i <= a.size(); ++i) {
        cur[0] = static_cast<int>(i);
        for (std::size_t j = 1; j <= b.size(); ++j)
            cur[j] = std::min({prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1])});
        std::swap(prev, cur);
    }
    return prev[b.size()];
}

int osa_distance(std::u32string_view a, std::u32string_view b) {
    const std::size_t n = a.size(), m = b.size();
    std::vector<int> d((n + 1) * (m + 1));
    auto at = [&](std::size_t i, std::size_t j) -> int& { return d[i * (m + 1) + j]; };
    for (std::size_t i = 0; i <= n; ++i) at(i, 0) = static_cast<int>(i);
    for (std::size_t j = 0; j <= m; ++j) at(0, j) = static_cast<int>(j);
    for (std::size_t i = 1; i <= n; ++i)
        for (std::size_t j = 1; j <= m; ++j) {
            const int cost = a[i - 1] != b[j - 1];
            at(i, j) = std::min({at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost});
            if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1])
                at(i, j) = std::min(at(i, j), at(i - 2, j - 2) + 1);
        }
    return at(n, m);
}

void BkTree::insert(std::u32string word, std::uint32_t id) {
    if (nodes_.empty()) {
        nodes_.push_back({std::move(word), id, {}});
        return;
    }
    std::uint32_t at = 0;
    for (;;) {
        const int d = levenshtein(word, nodes_[at].word);
        if (d == 0) return;  // already there: the first id wins
        auto it = nodes_[at].kids.find(d);
        if (it == nodes_[at].kids.end()) {
            nodes_[at].kids.emplace(d, static_cast<std::uint32_t>(nodes_.size()));
            nodes_.push_back({std::move(word), id, {}});
            return;
        }
        at = it->second;
    }
}

std::vector<std::pair<std::uint32_t, int>> BkTree::within(std::u32string_view q, int radius) const {
    std::vector<std::pair<std::uint32_t, int>> found;
    if (nodes_.empty()) return found;
    std::vector<std::uint32_t> stack{0};
    while (!stack.empty()) {
        const Node& node = nodes_[stack.back()];
        const std::uint32_t here = stack.back();
        stack.pop_back();
        const int d = levenshtein(q, node.word);
        if (d <= radius) found.emplace_back(here, d);
        for (auto it = node.kids.lower_bound(d - radius); it != node.kids.end() && it->first <= d + radius; ++it)
            stack.push_back(it->second);
    }
    return found;
}

}  // namespace hisaab
