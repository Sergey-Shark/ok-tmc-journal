@echo off
setlocal
cd /d "%~dp0.."
where py >nul 2>nul
if errorlevel 1 (
    set "PYTHON=python"
) else (
    set "PYTHON=py -3"
)
if not exist ".venv\Scripts\pythonw.exe" (
    %PYTHON% -m venv .venv
    if errorlevel 1 goto failed
)
if not exist ".venv\ok-desktop-ready" (
    ".venv\Scripts\python.exe" -m pip install -r requirements-desktop.txt
    if errorlevel 1 goto failed
    type nul > ".venv\ok-desktop-ready"
)
start "" ".venv\Scripts\pythonw.exe" "%CD%\app\desktop.py" %*
exit /b 0

:failed
echo Could not prepare the desktop journal. Check the Python installation and the output above.
pause
exit /b 1
