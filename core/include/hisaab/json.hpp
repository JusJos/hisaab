#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace hisaab {

// Just enough JSON for the boundary with JavaScript and Python. Numbers are integers only: money crosses the
// boundary as paise, never as a float.
struct Json {
    enum class Type : std::uint8_t { Null, Bool, Int, String, Array, Object };
    Type type = Type::Null;
    bool b = false;
    std::int64_t i = 0;
    std::string s;
    std::vector<Json> items;
    std::vector<std::pair<std::string, Json>> fields;

    const Json* get(std::string_view key) const;
    std::string_view str(std::string_view key, std::string_view fallback = "") const;
    std::optional<std::int64_t> integer(std::string_view key) const;
};

// nullopt on malformed input, nesting deeper than 32, or a fractional/exponent number.
std::optional<Json> parse_json(std::string_view text);

// Appends text as a JSON string literal (quotes and escapes included).
void json_string(std::string& out, std::string_view text);

// A small builder that keeps commas right: w.begin_object(); w.key("a"); w.value(1); w.end_object();
class JsonWriter {
public:
    JsonWriter& begin_object();
    JsonWriter& end_object();
    JsonWriter& begin_array();
    JsonWriter& end_array();
    JsonWriter& key(std::string_view k);
    JsonWriter& value(std::string_view v);
    JsonWriter& value(const char* v) { return value(std::string_view(v)); }
    JsonWriter& value(std::int64_t v);
    JsonWriter& value(int v) { return value(static_cast<std::int64_t>(v)); }
    JsonWriter& value(bool v);
    JsonWriter& null();
    const std::string& str() const { return out_; }

private:
    void comma();
    std::string out_;
    std::vector<bool> first_{true};
    bool after_key_ = false;
};

}  // namespace hisaab
