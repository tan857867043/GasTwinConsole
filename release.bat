@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem build + package + assemble the release (see tools\build_release.mjs for options)
rem clear env vars that may be injected by host/debugger
set "ELECTRON_RUN_AS_NODE="
set "NODE_OPTIONS="

where node >nul 2>nul
if errorlevel 1 (
    echo [release] Node.js not found in PATH. Please install Node.js first.
    if /i not "%RELEASE_NOPAUSE%"=="1" pause
    exit /b 1
)

node "tools\build_release.mjs" %*
set "RC=%ERRORLEVEL%"

echo.
if "%RC%"=="0" (
    echo [release] Done. Delivery folder and version summary are shown above.
    echo [release] Build log: artifacts\release\
) else (
    echo [release] FAILED with exit code %RC%. See output above and artifacts\release\ logs.
)
if /i not "%RELEASE_NOPAUSE%"=="1" pause
exit /b %RC%
