/* 展示端启动器：GasTwinConsole.exe
 * 职责：定位同目录 Engine\GasTwinConsole.exe 并启动；注入 PORTABLE_EXECUTABLE_DIR 让运行时找到同目录 Content\ 资源包。
 * 编译（在 tools/launcher 下）：
 *   zig rc -c 65001 -fo launcher.res launcher.rc
 *   zig cc -target x86_64-windows-gnu -O2 -Wl,--subsystem,windows -o GasTwinConsole.exe launcher.c launcher.res
 *   rm launcher.res
 * 图标/版本资源见 launcher.rc，FileVersion/ProductVersion 须与 package.json version 对齐。
 */
#include <windows.h>
#include <wchar.h>
#include <stdio.h>

static const wchar_t* skip_first_arg(const wchar_t* cmd) {
  const wchar_t* p = cmd;
  if (!p) return L"";
  if (*p == L'"') {
    p++;
    while (*p && *p != L'"') p++;
    if (*p == L'"') p++;
  } else {
    while (*p && *p != L' ' && *p != L'\t') p++;
  }
  while (*p == L' ' || *p == L'\t') p++;
  return p;
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
  (void)hInst; (void)hPrev; (void)lpCmdLine; (void)nCmdShow;

  wchar_t base[MAX_PATH];
  DWORD n = GetModuleFileNameW(NULL, base, MAX_PATH);
  if (n == 0 || n >= MAX_PATH) return 1;
  wchar_t* slash = wcsrchr(base, L'\\');
  if (!slash) return 1;
  *slash = 0;

  wchar_t exe[MAX_PATH];
  _snwprintf(exe, MAX_PATH, L"%ls\\Engine\\GasTwinConsole.exe", base);
  exe[MAX_PATH - 1] = 0;
  if (GetFileAttributesW(exe) == INVALID_FILE_ATTRIBUTES) {
    MessageBoxW(NULL, L"程序文件不完整，请重新拷贝整个文件夹。", L"川渝输气管网数字孪生监控台", MB_OK | MB_ICONERROR);
    return 1;
  }

  /* 让运行时把 exe 所在目录当作数据根：<exe>\Content\*.pkg */
  SetEnvironmentVariableW(L"PORTABLE_EXECUTABLE_DIR", base);
  /* 防止宿主环境（IDE / 终端）带入 ELECTRON_RUN_AS_NODE 让运行时退化成 Node 进程 */
  SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE", NULL);

  const wchar_t* args = skip_first_arg(GetCommandLineW());
  wchar_t cmd[8192];
  if (args && *args) {
    _snwprintf(cmd, 8192, L"\"%ls\" %ls", exe, args);
  } else {
    _snwprintf(cmd, 8192, L"\"%ls\"", exe);
  }
  cmd[8191] = 0;

  wchar_t workdir[MAX_PATH];
  _snwprintf(workdir, MAX_PATH, L"%ls\\Engine", base);
  workdir[MAX_PATH - 1] = 0;

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  ZeroMemory(&si, sizeof(si));
  si.cb = sizeof(si);
  ZeroMemory(&pi, sizeof(pi));

  if (!CreateProcessW(exe, cmd, NULL, NULL, TRUE, 0, NULL, workdir, &si, &pi)) {
    MessageBoxW(NULL, L"启动失败，请检查程序文件是否完整。", L"川渝输气管网数字孪生监控台", MB_OK | MB_ICONERROR);
    return 1;
  }
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return 0;
}
