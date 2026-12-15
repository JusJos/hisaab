#pragma once
// A tiny test harness: TEST(name) { CHECK(...); CHECK_EQ(a, b); }. Every failing check is printed with its
// line; the run fails if any check failed.
#include <functional>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace check {

struct Test {
    const char* name;
    std::function<void()> fn;
};
inline std::vector<Test>& tests() {
    static std::vector<Test> t;
    return t;
}
inline int& failures() {
    static int f = 0;
    return f;
}
inline int& checks() {
    static int c = 0;
    return c;
}
struct Register {
    Register(const char* name, std::function<void()> fn) { tests().push_back({name, std::move(fn)}); }
};

template <typename T>
std::string show(const T& v) {
    std::ostringstream o;
    if constexpr (requires { o << v; }) o << v;
    else o << "?";
    return o.str();
}

inline void fail(const char* file, int line, const std::string& what) {
    ++failures();
    std::cout << "    FAIL " << file << ":" << line << "  " << what << "\n";
}

}  // namespace check

#define CHECK_CONCAT2(a, b) a##b
#define CHECK_CONCAT(a, b) CHECK_CONCAT2(a, b)
#define TEST(name)                                                                        \
    static void name();                                                                   \
    static check::Register CHECK_CONCAT(reg_, name)(#name, name);                          \
    static void name()

#define CHECK(cond)                                                                       \
    do {                                                                                  \
        ++check::checks();                                                                \
        if (!(cond)) check::fail(__FILE__, __LINE__, #cond);                              \
    } while (0)

#define CHECK_EQ(a, b)                                                                    \
    do {                                                                                  \
        ++check::checks();                                                                \
        const auto& va_ = (a);                                                            \
        const auto& vb_ = (b);                                                            \
        if (!(va_ == vb_))                                                                \
            check::fail(__FILE__, __LINE__,                                               \
                        std::string(#a " == " #b "   (") + check::show(va_) + " vs " + check::show(vb_) + ")"); \
    } while (0)
