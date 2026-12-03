#include <windows.h>
#include <winsplp.h>
#include <cstddef>
#include <iostream>
#include <stdexcept>
#include <vector>

namespace {
void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}
}

int wmain(int argc, wchar_t** argv) {
    try {
        require(argc == 2, "missing processor DLL path");
        HMODULE module = LoadLibraryW(argv[1]);
        require(module != nullptr, "load print processor");
        using Enum = BOOL (WINAPI*)(LPWSTR, LPWSTR, DWORD, LPBYTE, DWORD, LPDWORD, LPDWORD);
        using Close = BOOL (WINAPI*)(HANDLE);
        using Control = BOOL (WINAPI*)(HANDLE, DWORD);
        const char* exports[] = {"OpenPrintProcessor", "PrintDocumentOnPrintProcessor", "ClosePrintProcessor",
                                 "ControlPrintProcessor", "EnumPrintProcessorDatatypesW",
                                 "GetPrintProcessorCapabilities"};
        for (auto name : exports) require(GetProcAddress(module, name) != nullptr, name);
        auto close = reinterpret_cast<Close>(GetProcAddress(module, "ClosePrintProcessor"));
        auto control = reinterpret_cast<Control>(GetProcAddress(module, "ControlPrintProcessor"));
        require(!close(nullptr) && GetLastError() == ERROR_INVALID_PARAMETER, "invalid close handle");
        require(!control(nullptr, 0) && GetLastError() == ERROR_INVALID_PARAMETER, "invalid control handle");
        auto enumerate = reinterpret_cast<Enum>(GetProcAddress(module, "EnumPrintProcessorDatatypesW"));
        DWORD needed = 0, returned = 0;
        require(!enumerate(nullptr, nullptr, 1, nullptr, 0, &needed, &returned) && needed,
                "winprint enum size");
        std::vector<std::max_align_t> buffer((needed + sizeof(std::max_align_t) - 1) / sizeof(std::max_align_t));
        require(enumerate(nullptr, nullptr, 1, reinterpret_cast<BYTE*>(buffer.data()), needed, &needed, &returned),
                "winprint enum");
        require(returned > 0, "winprint datatypes");
        FreeLibrary(module);
        std::cout << "Print processor export tests passed\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "Test failed: " << e.what() << '\n';
        return 1;
    }
}
