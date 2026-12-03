cmake_minimum_required(VERSION 3.24)
project(PrintWatchWindows LANGUAGES C CXX)

if(NOT WIN32 OR NOT MSVC OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "PrintWatch requires 64-bit Windows and MSVC")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
set(CMAKE_POLICY_VERSION_MINIMUM 3.5)

include(FetchContent)
FetchContent_Declare(nlohmann_json
  URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
  URL_HASH SHA256=d6c65aca6b1ed68e7a182f4757257b107ae403032760ed6ef121c9d55e81757d
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
FetchContent_MakeAvailable(nlohmann_json)

add_library(printwatch_common STATIC common\\common.cpp)
target_include_directories(printwatch_common PUBLIC common)
target_link_libraries(printwatch_common PUBLIC nlohmann_json::nlohmann_json)
target_compile_definitions(printwatch_common PUBLIC UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN)

add_library(printwatch_print_processor SHARED print_processor\\PrintProcessor.cpp print_processor\\PrintProcessor.def)
target_link_libraries(printwatch_print_processor PRIVATE printwatch_common winspool advapi32)
set_target_properties(printwatch_print_processor PROPERTIES PREFIX "")

enable_testing()
add_executable(printwatch-tests tests\\processor_tests.cpp)
add_test(NAME printwatch-tests COMMAND printwatch-tests $<TARGET_FILE:printwatch_print_processor>)

cmake_path(APPEND nlohmann_json_SOURCE_DIR LICENSE.MIT OUTPUT_VARIABLE json_license)
install(TARGETS printwatch_print_processor RUNTIME DESTINATION . COMPONENT PrintWatch)
install(FILES "${json_license}" DESTINATION licenses RENAME nlohmann-json-MIT.txt COMPONENT PrintWatch)
