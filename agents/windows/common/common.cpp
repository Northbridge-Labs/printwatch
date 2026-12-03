#include "common.h"

#include <fstream>
#include <iostream>
#include <stdexcept>
#include <system_error>

namespace pw {
[[noreturn]] void win_error(const char* operation, DWORD error) {
    throw std::system_error(static_cast<int>(error), std::system_category(), operation);
}

std::string utf8(std::wstring_view value) {
    if (value.empty()) return {};
    int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(),
                                   static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr);
    if (!size) win_error("WideCharToMultiByte");
    std::string result(size, '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(),
                             static_cast<int>(value.size()), result.data(), size, nullptr, nullptr))
        win_error("WideCharToMultiByte");
    return result;
}

std::wstring wide(std::string_view value) {
    if (value.empty()) return {};
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(),
                                   static_cast<int>(value.size()), nullptr, 0);
    if (!size) win_error("MultiByteToWideChar");
    std::wstring result(size, L'\0');
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, value.data(),
                             static_cast<int>(value.size()), result.data(), size))
        win_error("MultiByteToWideChar");
    return result;
}

fs::path data_dir() {
    DWORD size = GetEnvironmentVariableW(L"PROGRAMDATA", nullptr, 0);
    if (!size) return fs::path(L"C:\\ProgramData") / L"PrintWatch";
    std::wstring value(size, L'\0');
    DWORD length = GetEnvironmentVariableW(L"PROGRAMDATA", value.data(), size);
    if (!length || length >= size) win_error("GetEnvironmentVariableW");
    value.resize(length);
    return fs::path(value) / L"PrintWatch";
}

std::string read_file(const fs::path& path) {
    std::ifstream file(path, std::ios::binary);
    if (!file) throw std::runtime_error("cannot open file: " + utf8(path.wstring()));
    std::string result((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    if (file.bad()) throw std::runtime_error("cannot read file: " + utf8(path.wstring()));
    return result;
}

void write_atomic(const fs::path& path, std::string_view data) {
    fs::path temp = path;
    temp += L".tmp";
    HANDLE file = CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
                              FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) win_error("create temporary file");
    DWORD written = 0;
    bool ok = data.size() <= MAXDWORD &&
              WriteFile(file, data.data(), static_cast<DWORD>(data.size()), &written, nullptr) &&
              written == data.size() && FlushFileBuffers(file);
    DWORD error = ok ? ERROR_SUCCESS : GetLastError();
    CloseHandle(file);
    if (!ok) win_error("write temporary file", error ? error : ERROR_WRITE_FAULT);
    if (!MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH))
        win_error("replace file");
}

void append_file(const fs::path& path, std::string_view data) {
    HANDLE file = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE |
                              FILE_SHARE_DELETE, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) win_error("open append file");
    DWORD written = 0;
    bool ok = data.size() <= MAXDWORD &&
              WriteFile(file, data.data(), static_cast<DWORD>(data.size()), &written, nullptr) &&
              written == data.size();
    DWORD error = ok ? ERROR_SUCCESS : GetLastError();
    CloseHandle(file);
    if (!ok) win_error("append file", error ? error : ERROR_WRITE_FAULT);
}

void report(const char* component, const std::string& message) noexcept {
    try {
        std::string line = std::string("[printwatch-") + component + "] " + message + "\n";
        OutputDebugStringA(line.c_str());
        std::cerr << line;
        fs::create_directories(data_dir());
        append_file(data_dir() / (std::string(component) + ".log"), line);
    } catch (const std::exception& error) {
        OutputDebugStringA(error.what());
    }
}
}
