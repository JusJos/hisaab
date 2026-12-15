// hisaab-parse "250 spent on rapido" ["2026-12-15"]  — prints what the core reads, for trying sentences out.
#include <iostream>
#include <string>

#include "hisaab/json.hpp"
#include "hisaab/parser.hpp"

int main(int argc, char** argv) {
    using namespace hisaab;
    if (argc < 2) {
        std::cerr << "usage: hisaab-parse \"text\" [YYYY-MM-DD]\n";
        return 2;
    }
    ParseContext ctx;
    ctx.today = *Date::from_ymd(2026, 12, 15);
    if (argc > 2)
        if (auto d = Date::parse_iso(argv[2])) ctx.today = *d;
    for (const ParseResult& r : Parser{}.parse(argv[1], ctx)) {
        JsonWriter w;
        r.write(w);
        std::cout << w.str() << "\n";
    }
}
