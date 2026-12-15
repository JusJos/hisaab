#include "hisaab/json.hpp"

#include "hisaab/text.hpp"

namespace hisaab {

const Json* Json::get(std::string_view key) const {
    for (const auto& [k, v] : fields)
        if (k == key) return &v;
    return nullptr;
}

std::string_view Json::str(std::string_view key, std::string_view fallback) const {
    const Json* v = get(key);
    return v && v->type == Type::String ? std::string_view(v->s) : fallback;
}

std::optional<std::int64_t> Json::integer(std::string_view key) const {
    const Json* v = get(key);
    if (!v || v->type != Type::Int) return std::nullopt;
    return v->i;
}

namespace {

class Reader {
public:
    explicit Reader(std::string_view t) : t_(t) {}

    std::optional<Json> document() {
        auto v = value(0);
        skip();
        if (!v || pos_ != t_.size()) return std::nullopt;
        return v;
    }

private:
    void skip() {
        while (pos_ < t_.size() && (t_[pos_] == ' ' || t_[pos_] == '\n' || t_[pos_] == '\r' || t_[pos_] == '\t')) ++pos_;
    }
    bool eat(char c) {
        skip();
        if (pos_ < t_.size() && t_[pos_] == c) return ++pos_, true;
        return false;
    }
    bool word(std::string_view w) {
        if (t_.substr(pos_, w.size()) != w) return false;
        pos_ += w.size();
        return true;
    }

    std::optional<Json> value(int depth) {
        if (depth > 32) return std::nullopt;
        skip();
        if (pos_ >= t_.size()) return std::nullopt;
        Json v;
        const char c = t_[pos_];
        if (c == '{') {
            ++pos_;
            v.type = Json::Type::Object;
            if (eat('}')) return v;
            do {
                skip();
                auto k = string();
                if (!k || !eat(':')) return std::nullopt;
                auto item = value(depth + 1);
                if (!item) return std::nullopt;
                v.fields.emplace_back(std::move(*k), std::move(*item));
            } while (eat(','));
            if (!eat('}')) return std::nullopt;
        } else if (c == '[') {
            ++pos_;
            v.type = Json::Type::Array;
            if (eat(']')) return v;
            do {
                auto item = value(depth + 1);
                if (!item) return std::nullopt;
                v.items.push_back(std::move(*item));
            } while (eat(','));
            if (!eat(']')) return std::nullopt;
        } else if (c == '"') {
            auto s = string();
            if (!s) return std::nullopt;
            v.type = Json::Type::String;
            v.s = std::move(*s);
        } else if (word("true") || word("false")) {
            v.type = Json::Type::Bool;
            v.b = t_[pos_ - 1] == 'e' && t_[pos_ - 2] == 'u';
        } else if (word("null")) {
            v.type = Json::Type::Null;
        } else if (c == '-' || (c >= '0' && c <= '9')) {
            const bool neg = c == '-';
            if (neg) ++pos_;
            std::int64_t n = 0;
            int digits = 0;
            while (pos_ < t_.size() && t_[pos_] >= '0' && t_[pos_] <= '9') {
                if (++digits > 18) return std::nullopt;
                n = n * 10 + (t_[pos_++] - '0');
            }
            if (digits == 0) return std::nullopt;
            if (pos_ < t_.size() && (t_[pos_] == '.' || t_[pos_] == 'e' || t_[pos_] == 'E')) return std::nullopt;
            v.type = Json::Type::Int;
            v.i = neg ? -n : n;
        } else {
            return std::nullopt;
        }
        return v;
    }

    std::optional<std::string> string() {
        if (pos_ >= t_.size() || t_[pos_] != '"') return std::nullopt;
        ++pos_;
        std::string out;
        while (pos_ < t_.size()) {
            const char c = t_[pos_++];
            if (c == '"') return out;
            if (static_cast<unsigned char>(c) < 0x20) return std::nullopt;
            if (c != '\\') {
                out += c;
                continue;
            }
            if (pos_ >= t_.size()) return std::nullopt;
            const char e = t_[pos_++];
            switch (e) {
                case '"': out += '"'; break;
                case '\\': out += '\\'; break;
                case '/': out += '/'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'n': out += '\n'; break;
                case 'r': out += '\r'; break;
                case 't': out += '\t'; break;
                case 'u': {
                    auto hex = [&]() -> int {
                        if (pos_ + 4 > t_.size()) return -1;
                        int v = 0;
                        for (int k = 0; k < 4; ++k) {
                            const char h = t_[pos_++];
                            v <<= 4;
                            if (h >= '0' && h <= '9') v |= h - '0';
                            else if (h >= 'a' && h <= 'f') v |= h - 'a' + 10;
                            else if (h >= 'A' && h <= 'F') v |= h - 'A' + 10;
                            else return -1;
                        }
                        return v;
                    };
                    int cp = hex();
                    if (cp < 0) return std::nullopt;
                    if (cp >= 0xD800 && cp <= 0xDBFF) {  // surrogate pair
                        if (!word("\\u")) return std::nullopt;
                        const int lo = hex();
                        if (lo < 0xDC00 || lo > 0xDFFF) return std::nullopt;
                        cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                        return std::nullopt;
                    }
                    append_utf8(out, static_cast<char32_t>(cp));
                    break;
                }
                default: return std::nullopt;
            }
        }
        return std::nullopt;
    }

    std::string_view t_;
    std::size_t pos_ = 0;
};

}  // namespace

std::optional<Json> parse_json(std::string_view text) { return Reader(text).document(); }

void json_string(std::string& out, std::string_view s) {
    static constexpr char kHex[] = "0123456789abcdef";
    out += '"';
    for (const char c : s) {
        const auto u = static_cast<unsigned char>(c);
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (u < 0x20) {
            out += "\\u00";
            out += kHex[u >> 4];
            out += kHex[u & 15];
        } else {
            out += c;
        }
    }
    out += '"';
}

void JsonWriter::comma() {
    if (after_key_) {
        after_key_ = false;
        return;
    }
    if (!first_.back()) out_ += ',';
    first_.back() = false;
}

JsonWriter& JsonWriter::begin_object() { comma(); out_ += '{'; first_.push_back(true); return *this; }
JsonWriter& JsonWriter::end_object() { out_ += '}'; first_.pop_back(); return *this; }
JsonWriter& JsonWriter::begin_array() { comma(); out_ += '['; first_.push_back(true); return *this; }
JsonWriter& JsonWriter::end_array() { out_ += ']'; first_.pop_back(); return *this; }
JsonWriter& JsonWriter::key(std::string_view k) {
    comma();
    json_string(out_, k);
    out_ += ':';
    after_key_ = true;
    return *this;
}
JsonWriter& JsonWriter::value(std::string_view v) { comma(); json_string(out_, v); return *this; }
JsonWriter& JsonWriter::value(std::int64_t v) { comma(); out_ += std::to_string(v); return *this; }
JsonWriter& JsonWriter::value(bool v) { comma(); out_ += v ? "true" : "false"; return *this; }
JsonWriter& JsonWriter::null() { comma(); out_ += "null"; return *this; }

}  // namespace hisaab
