#include "common.h"

#include <winspool.h>
#include <winsplp.h>
#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <memory>
#include <optional>
#include <vector>

namespace {
using OpenFn = HANDLE (WINAPI*)(LPWSTR, PPRINTPROCESSOROPENDATA);
using PrintFn = BOOL (WINAPI*)(HANDLE, LPWSTR);
using ControlFn = BOOL (WINAPI*)(HANDLE, DWORD);
using CloseFn = BOOL (WINAPI*)(HANDLE);
using EnumFn = BOOL (WINAPI*)(LPWSTR, LPWSTR, DWORD, LPBYTE, DWORD, LPDWORD, LPDWORD);
using CapsFn = DWORD (WINAPI*)(LPWSTR, DWORD, LPBYTE, DWORD, LPDWORD);

struct WinPrint {
    HMODULE module;
    OpenFn open;
    PrintFn print;
    ControlFn control;
    CloseFn close;
    EnumFn enumerate;
    CapsFn capabilities;
};

template<typename T> T lookup(HMODULE module, const char* name) {
    auto address = GetProcAddress(module, name);
    if (!address) pw::win_error(name);
    return reinterpret_cast<T>(address);
}

const WinPrint& winprint() {
    static const WinPrint api = [] {
        std::wstring path(32768, L'\0');
        UINT size = GetSystemDirectoryW(path.data(), static_cast<UINT>(path.size()));
        if (!size || size >= path.size()) pw::win_error("GetSystemDirectoryW");
        path.resize(size);
        path += L"\\spool\\prtprocs\\x64\\winprint.dll";
        HMODULE module = LoadLibraryExW(path.c_str(), nullptr,
                                       LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!module) pw::win_error("load winprint.dll");
        try {
            return WinPrint{module, lookup<OpenFn>(module, "OpenPrintProcessor"),
                lookup<PrintFn>(module, "PrintDocumentOnPrintProcessor"),
                lookup<ControlFn>(module, "ControlPrintProcessor"),
                lookup<CloseFn>(module, "ClosePrintProcessor"),
                lookup<EnumFn>(module, "EnumPrintProcessorDatatypesW"),
                lookup<CapsFn>(module, "GetPrintProcessorCapabilities")};
        } catch (...) {
            FreeLibrary(module);
            throw;
        }
    }();
    return api;
}

struct PrinterHandle {
    HANDLE value = nullptr;
    ~PrinterHandle() { if (value) ClosePrinter(value); }
};

std::string value(const wchar_t* text) {
    return text ? pw::utf8(text) : std::string{};
}

pw::json capture_job(const PRINTPROCESSOROPENDATA& data) {
    if (!data.pPrinterName) throw std::runtime_error("missing printer name");
    PrinterHandle printer;
    if (!OpenPrinterW(data.pPrinterName, &printer.value, nullptr)) pw::win_error("OpenPrinterW");
    DWORD needed = 0;
    GetJobW(printer.value, data.JobId, 2, nullptr, 0, &needed);
    if (!needed) pw::win_error("GetJobW size");
    std::vector<std::max_align_t> buffer((needed + sizeof(std::max_align_t) - 1) / sizeof(std::max_align_t));
    if (!GetJobW(printer.value, data.JobId, 2, reinterpret_cast<BYTE*>(buffer.data()), needed, &needed))
        pw::win_error("GetJobW");
    const auto& job = *reinterpret_cast<const JOB_INFO_2W*>(buffer.data());
    if (!job.pDevMode) throw std::runtime_error("job has no DEVMODE");
    const auto& mode = *job.pDevMode;
    auto printer_name = value(job.pPrinterName);
    auto username = value(job.pUserName);
    if (printer_name.empty() || username.empty()) throw std::runtime_error("job missing printer or user");
    FILETIME valid_time{};
    if (!SystemTimeToFileTime(&job.Submitted, &valid_time))
        throw std::runtime_error("invalid job submission time");
    char timestamp[32]{};
    std::snprintf(timestamp, sizeof(timestamp), "%04u-%02u-%02uT%02u:%02u:%02u+00:00",
                  job.Submitted.wYear, job.Submitted.wMonth, job.Submitted.wDay,
                  job.Submitted.wHour, job.Submitted.wMinute, job.Submitted.wSecond);
    return {
        {"source", "windows"}, {"printer", printer_name}, {"username", username},
        {"document_name", value(job.pDocument)}, {"pages", job.TotalPages},
        {"copies", (mode.dmFields & DM_COPIES) ? std::max<int>(1, mode.dmCopies) : 1},
        {"color", (mode.dmFields & DM_COLOR) && mode.dmColor == DMCOLOR_COLOR},
        {"duplex", (mode.dmFields & DM_DUPLEX) && mode.dmDuplex != DMDUP_SIMPLEX},
        {"submitted_at", timestamp}
    };
}

struct Processor {
    HANDLE inner;
    std::optional<pw::json> job;
};

struct Handle {
    HANDLE value;
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
};

void verify_server(HANDLE pipe) {
    ULONG pid = 0;
    if (!GetNamedPipeServerProcessId(pipe, &pid)) pw::win_error("GetNamedPipeServerProcessId");
    Handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
    if (!process.value) pw::win_error("OpenProcess for agent");
    HANDLE token_value = nullptr;
    if (!OpenProcessToken(process.value, TOKEN_QUERY, &token_value)) pw::win_error("OpenProcessToken");
    Handle token{token_value};
    DWORD needed = 0;
    GetTokenInformation(token.value, TokenUser, nullptr, 0, &needed);
    if (!needed) pw::win_error("GetTokenInformation size");
    std::vector<std::max_align_t> buffer((needed + sizeof(std::max_align_t) - 1) / sizeof(std::max_align_t));
    if (!GetTokenInformation(token.value, TokenUser, buffer.data(), needed, &needed))
        pw::win_error("GetTokenInformation");
    BYTE system_sid[SECURITY_MAX_SID_SIZE]{};
    DWORD sid_size = sizeof(system_sid);
    if (!CreateWellKnownSid(WinLocalSystemSid, nullptr, system_sid, &sid_size))
        pw::win_error("CreateWellKnownSid");
    if (!EqualSid(reinterpret_cast<TOKEN_USER*>(buffer.data())->User.Sid, system_sid))
        throw std::runtime_error("agent pipe server is not LocalSystem");
}

DWORD transfer(HANDLE pipe, bool write, void* data, DWORD size,
               std::chrono::steady_clock::time_point deadline) {
    Handle event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
    if (!event.value) pw::win_error("create pipe event");
    OVERLAPPED operation{};
    operation.hEvent = event.value;
    DWORD transferred = 0;
    BOOL ok = write ? WriteFile(pipe, data, size, &transferred, &operation)
                    : ReadFile(pipe, data, size, &transferred, &operation);
    if (!ok) {
        DWORD error = GetLastError();
        if (error != ERROR_IO_PENDING) pw::win_error("pipe transfer", error);
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
            deadline - std::chrono::steady_clock::now()).count();
        DWORD wait = WaitForSingleObject(event.value, remaining > 0 ? static_cast<DWORD>(remaining) : 0);
        if (wait != WAIT_OBJECT_0) {
            CancelIoEx(pipe, &operation);
            GetOverlappedResult(pipe, &operation, &transferred, TRUE);
            throw std::runtime_error("agent pipe timeout");
        }
        if (!GetOverlappedResult(pipe, &operation, &transferred, FALSE)) pw::win_error("pipe result");
    }
    return transferred;
}

std::string authorize(const pw::json& job) {
    constexpr wchar_t pipe_name[] = L"\\\\.\\pipe\\PrintWatchAgent";
    if (!WaitNamedPipeW(pipe_name, 3000)) pw::win_error("wait for agent");
    Handle pipe{CreateFileW(pipe_name, GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                            OPEN_EXISTING, FILE_FLAG_OVERLAPPED, nullptr)};
    if (pipe.value == INVALID_HANDLE_VALUE) pw::win_error("connect agent");
    // The spooler impersonates the submitting user while invoking the print
    // processor, so CreateFileW and verify_server run under the user's token.
    // RevertToSelf restores the thread to the spooler's own SYSTEM token so
    // verify_server can OpenProcess the agent (which runs as LocalSystem).
    if (!RevertToSelf()) pw::win_error("RevertToSelf");
    verify_server(pipe.value);
    std::string request = pw::json{{"type", "authorize"}, {"job", job}}.dump() + "\n";
    auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    if (transfer(pipe.value, true, request.data(), static_cast<DWORD>(request.size()), deadline) != request.size())
        throw std::runtime_error("incomplete agent request");
    std::string response;
    while (response.size() < 16384) {
        char ch = 0;
        if (transfer(pipe.value, false, &ch, 1, deadline) != 1)
            throw std::runtime_error("incomplete agent response");
        if (ch == '\n') break;
        response.push_back(ch);
    }
    auto result = pw::json::parse(response);
    if (!result.at("allowed").get<bool>()) {
        pw::report("processor", "job denied: " + result.at("reason").get<std::string>());
        return {};
    }
    auto id = result.at("id").get<std::string>();
    if (id.size() != 36 || id.find_first_not_of("0123456789abcdefABCDEF-") != std::string::npos ||
        id[8] != '-' || id[13] != '-' || id[18] != '-' || id[23] != '-' ||
        std::count(id.begin(), id.end(), '-') != 4)
        throw std::runtime_error("invalid agent job ID");
    return id;
}

void complete(const std::string& id, bool success) {
    auto directory = pw::data_dir() / L"completed";
    pw::fs::create_directories(directory);
    pw::write_atomic(directory / (pw::wide(id) + L".json"),
                     pw::json{{"id", id}, {"success", success}}.dump());
}

void failure(const std::exception& e) noexcept {
    pw::report("processor", e.what());
    SetLastError(ERROR_INTERNAL_ERROR);
}
}

extern "C" HANDLE WINAPI PW_OpenPrintProcessor(LPWSTR name, PPRINTPROCESSOROPENDATA data) {
    try {
        if (!data) { SetLastError(ERROR_INVALID_PARAMETER); return nullptr; }
        const auto& api = winprint();
        auto processor = std::make_unique<Processor>();
        processor->inner = api.open(name, data);
        if (!processor->inner) return nullptr;
        try { processor->job = capture_job(*data); }
        catch (const std::exception& e) { pw::report("processor", e.what()); }
        catch (...) { OutputDebugStringA("[printwatch-processor] unexpected metadata failure"); }
        return processor.release();
    } catch (const std::exception& e) { failure(e); return nullptr; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected open failure"); SetLastError(ERROR_INTERNAL_ERROR); return nullptr; }
}

extern "C" BOOL WINAPI PW_PrintDocumentOnPrintProcessor(HANDLE handle, LPWSTR name) {
    try {
        if (!handle) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
        auto& processor = *static_cast<Processor*>(handle);
        if (!processor.job) {
            pw::report("processor", "job denied: metadata unavailable");
            SetLastError(ERROR_ACCESS_DENIED);
            return FALSE;
        }
        std::string id;
        try { id = authorize(*processor.job); }
        catch (const std::exception& e) {
            pw::report("processor", std::string("job denied: agent unavailable: ") + e.what());
            SetLastError(ERROR_ACCESS_DENIED);
            return FALSE;
        }
        if (id.empty()) { SetLastError(ERROR_ACCESS_DENIED); return FALSE; }
        BOOL result = winprint().print(processor.inner, name);
        DWORD error = GetLastError();
        try { complete(id, result != FALSE); }
        catch (const std::exception& e) { pw::report("processor", std::string("completion recording failed: ") + e.what()); }
        catch (...) { OutputDebugStringA("[printwatch-processor] unexpected completion failure"); }
        SetLastError(error);
        return result;
    } catch (const std::exception& e) { failure(e); return FALSE; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected print failure"); SetLastError(ERROR_INTERNAL_ERROR); return FALSE; }
}

extern "C" BOOL WINAPI PW_ControlPrintProcessor(HANDLE handle, DWORD command) {
    try {
        if (!handle) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
        return winprint().control(static_cast<Processor*>(handle)->inner, command);
    } catch (const std::exception& e) { failure(e); return FALSE; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected control failure"); SetLastError(ERROR_INTERNAL_ERROR); return FALSE; }
}

extern "C" BOOL WINAPI PW_ClosePrintProcessor(HANDLE handle) {
    try {
        if (!handle) { SetLastError(ERROR_INVALID_PARAMETER); return FALSE; }
        std::unique_ptr<Processor> processor(static_cast<Processor*>(handle));
        return winprint().close(processor->inner);
    } catch (const std::exception& e) { failure(e); return FALSE; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected close failure"); SetLastError(ERROR_INTERNAL_ERROR); return FALSE; }
}

extern "C" BOOL WINAPI PW_EnumPrintProcessorDatatypesW(LPWSTR name, LPWSTR processor, DWORD level,
                                                       LPBYTE data, DWORD size, LPDWORD needed,
                                                       LPDWORD returned) {
    try { return winprint().enumerate(name, processor, level, data, size, needed, returned); }
    catch (const std::exception& e) { failure(e); return FALSE; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected enumeration failure"); SetLastError(ERROR_INTERNAL_ERROR); return FALSE; }
}

extern "C" DWORD WINAPI PW_GetPrintProcessorCapabilities(LPWSTR name, DWORD attributes, LPBYTE data,
                                                          DWORD size, LPDWORD needed) {
    try { return winprint().capabilities(name, attributes, data, size, needed); }
    catch (const std::exception& e) { failure(e); return ERROR_INTERNAL_ERROR; }
    catch (...) { OutputDebugStringA("[printwatch-processor] unexpected capabilities failure"); return ERROR_INTERNAL_ERROR; }
}
