# PrintWatch Windows Print Processor

The C++ x64 DLL wraps the Windows `winprint` print processor. It requests a
decision from the local .NET agent before delegating the job, and records the
result for the agent to send to the API. It is intended only for queues already using
`winprint`; it does not preserve the behavior of another vendor's processor.

**Experimental:** the DLL exports and winprint delegation have been tested,
but installation and actual printing through the spooler have not yet been
validated. Do not deploy it to a production queue until those tests pass on
an isolated Windows print server and representative printers. Keep a rollback
plan; the DLL executes inside the system print spooler.

## Build

From `agents\windows`, using CMake, MSVC and the Windows SDK:

```powershell
cmake -S . -B build -A x64
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
```

> Run `cmake --build` from a shell that has the MSVC environment loaded, e.g.
> after calling
> `"D:\Microsoft Visual Studio\VC\Auxiliary\Build\vcvarsall.bat" x64`, so the
> compiler can resolve `windows.h` and the Windows SDK libraries.

The DLL is `build\Release\printwatch_print_processor.dll` when building with
the Visual Studio (multi-config) generator, or `build\printwatch_print_processor.dll`
when building with the Ninja (single-config) generator
(`-G Ninja` with `CMAKE_BUILD_TYPE=Release`). CMake downloads and verifies the
pinned dependency sources. The build uses static CRT linking for the x64 MSVC
target. It still uses Windows system DLLs and the system `winprint.dll`.

## Test installation

On a dedicated x64 test machine, confirm the queue uses `winprint`:

```powershell
Get-Printer -Name "Test printer" | Select-Object Name, PrintProcessor, Datatype
```

From `agents\windows`, an administrator with `SeLoadDriverPrivilege` can
copy and register the DLL with these commands:

```powershell
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PrintProcessorSetup {
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool GetPrintProcessorDirectoryW(
        string server, string environment, uint level, StringBuilder path,
        uint bytes, out uint needed);
    [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool AddPrintProcessorW(
        string server, string environment, string file, string name);
}
'@
$path = New-Object System.Text.StringBuilder 32768
[uint32]$needed = 0
if (-not [PrintProcessorSetup]::GetPrintProcessorDirectoryW(
    $null, "Windows x64", 1, $path, 65536, [ref]$needed)) {
    throw (New-Object System.ComponentModel.Win32Exception)
}
Copy-Item -Path ".\build\Release\printwatch_print_processor.dll" `
    -Destination $path.ToString() -ErrorAction Stop
if (-not [PrintProcessorSetup]::AddPrintProcessorW(
    $null, "Windows x64", "printwatch_print_processor.dll", "PrintWatch")) {
    throw (New-Object System.ComponentModel.Win32Exception)
}
```

See Microsoft's
[AddPrintProcessor documentation](https://learn.microsoft.com/en-us/windows/win32/printdocs/addprintprocessor).
After registration, assign the *test* queue:

```powershell
Set-Printer -Name "Test printer" -PrintProcessor "PrintWatch"
```

Test printing, cancellation, pause/resume, both RAW and EMF formats used by
the queue, metadata capture, the agent, and backend ingestion. Verify printed
output and log entries, not just successful API returns. Restore the original
processor with `Set-Printer -Name "Test printer" -PrintProcessor "winprint"`.

The processor denies jobs if the agent or policy decision is unavailable, or
if it cannot capture required metadata. It calls `winprint` only after
approval. Windows can report zero pages or omit DEVMODE flags; copies then
default to one and color/duplex to false. A completion write error is reported
in `%ProgramData%\PrintWatch\processor.log`, but cannot undo printing already
performed. See the agent README for policy, offline behavior, security, and
recovery requirements.
