#pragma once

#include <windows.h>
#include <filesystem>
#include <string>
#include <string_view>
#include <nlohmann/json.hpp>

namespace pw {
using json = nlohmann::json;
namespace fs = std::filesystem;

std::string utf8(std::wstring_view value);
std::wstring wide(std::string_view value);
fs::path data_dir();
std::string read_file(const fs::path& path);
void write_atomic(const fs::path& path, std::string_view data);
void append_file(const fs::path& path, std::string_view data);
void report(const char* component, const std::string& message) noexcept;
[[noreturn]] void win_error(const char* operation, DWORD error = GetLastError());
}
