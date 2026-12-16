cmake_minimum_required(VERSION 3.20)
project(hisaab_core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

option(HISAAB_SANITIZE "Build with AddressSanitizer + UndefinedBehaviorSanitizer (Linux/macOS)" OFF)

add_library(hisaab_core STATIC
  src/money.cpp src/date.cpp src/text.cpp src/fuzzy.cpp src/lexicon.cpp
  src/json.cpp src/parser.cpp src/ledger.cpp src/ask.cpp)
target_include_directories(hisaab_core PUBLIC include)
set_target_properties(hisaab_core PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_compile_options(hisaab_core PRIVATE -Wall -Wextra -Wpedantic -Wshadow)

if(HISAAB_SANITIZE)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer)
  add_link_options(-fsanitize=address,undefined)
  add_compile_definitions(HISAAB_SANITIZED=1)  # tests skip their speed limits: the time would measure the sanitizers
  target_compile_options(hisaab_core PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
endif()

if(EMSCRIPTEN)
  # The phone: one ES module (hisaab.mjs) + hisaab.wasm, no file system, no exceptions.
  add_executable(hisaab_wasm src/capi.cpp)
  target_link_libraries(hisaab_wasm PRIVATE hisaab_core)
  set_target_properties(hisaab_wasm PROPERTIES OUTPUT_NAME hisaab SUFFIX ".mjs")
  target_link_options(hisaab_wasm PRIVATE
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node
    "-sEXPORTED_FUNCTIONS=_hx_parse,_hx_ask,_hx_postings,_hx_format,_hx_version"
    "-sEXPORTED_RUNTIME_METHODS=cwrap"
    -sALLOW_MEMORY_GROWTH=1 -sFILESYSTEM=0 -sINITIAL_MEMORY=4MB -sSTACK_SIZE=256KB)
else()
  # The server: a shared library loaded with ctypes. Runtime libraries are linked in so it loads anywhere.
  add_library(hisaab SHARED src/capi.cpp)
  target_link_libraries(hisaab PRIVATE hisaab_core)
  target_compile_definitions(hisaab PRIVATE HISAAB_BUILD_SHARED)
  if(MINGW)
    target_link_options(hisaab PRIVATE -static -static-libgcc -static-libstdc++)
    set_target_properties(hisaab PROPERTIES PREFIX "")
  endif()

  add_executable(hisaab-parse tools/parse.cpp)
  target_link_libraries(hisaab-parse PRIVATE hisaab_core)

  add_executable(hisaab_tests
    tests/main.cpp tests/test_money_date.cpp tests/test_text.cpp tests/test_amounts.cpp
    tests/test_parser.cpp tests/test_ledger.cpp tests/test_fuzz.cpp tests/test_ask.cpp src/capi.cpp)
  target_link_libraries(hisaab_tests PRIVATE hisaab_core)
  target_compile_definitions(hisaab_tests PRIVATE HISAAB_SHARED_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../shared")
  target_include_directories(hisaab_tests PRIVATE tests)
  if(MINGW)
    target_link_options(hisaab_tests PRIVATE -static)
    target_link_options(hisaab-parse PRIVATE -static)
  endif()

  enable_testing()
  add_test(NAME core COMMAND hisaab_tests)
endif()
