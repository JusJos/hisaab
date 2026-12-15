#include <chrono>
#include <cstring>

#include "check.hpp"

int main(int argc, char** argv) {
    const char* only = argc > 1 ? argv[1] : nullptr;
    int ran = 0;
    for (const auto& t : check::tests()) {
        if (only && !std::strstr(t.name, only)) continue;
        const int before = check::failures();
        const auto start = std::chrono::steady_clock::now();
        t.fn();
        const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
        std::cout << (check::failures() == before ? "  ok   " : "  FAIL ") << t.name << "  (" << ms << " ms)\n";
        ++ran;
    }
    std::cout << "\n" << ran << " tests, " << check::checks() << " checks, " << check::failures() << " failed\n";
    return check::failures() == 0 ? 0 : 1;
}
