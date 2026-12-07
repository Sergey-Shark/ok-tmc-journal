@echo off
setlocal
if not "%~1"=="launch" echo Starting journal maintenance: %~1
chcp 65001 >nul
pushd "%~dp0.."
if errorlevel 1 (
    echo Cannot open the journal folder. Extract the full ZIP before starting maintenance.
    pause
    exit /b 1
)
set "PYTHONUTF8=1"
where py >nul 2>nul
if errorlevel 1 (
    python scripts\manage.py %1
) else (
    py -3 scripts\manage.py %1
)
set "RESULT=%ERRORLEVEL%"
popd
if not "%~1"=="launch" pause
if "%~1"=="launch" if not "%RESULT%"=="0" pause
exit /b %RESULT%
