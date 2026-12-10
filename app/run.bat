@echo off
setlocal
pushd "%~dp0.."
if errorlevel 1 goto failed
if exist ".updates\active.json" (
    popd
    call "%~dp0..\scripts\maintenance.bat" launch
    exit /b
)
for %%F in (requirements-desktop.txt requirements.txt app\desktop.py app\server.py app\workflow.py app\print_forms.py app\browser_print.py app\public\workflow.js app\forms\journal-headers.json app\forms\inspection-card.xlsx app\forms\nonconformity-act.xlsx app\public\index.html app\public\app.js app\public\reports.js app\public\style.css) do (
    if not exist "%%F" (
        echo Missing: "%CD%\%%F"
        echo Download the full repository ZIP, extract all files, and run app\run.bat from the extracted folder.
        pause
        popd
        exit /b 1
    )
)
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
if not exist ".venv\ok-desktop-ready" goto install
".venv\Scripts\python.exe" -c "import pypdfium2, reportlab" >nul 2>&1
if not errorlevel 1 goto launch
:install
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r "%CD%\requirements-desktop.txt"
if errorlevel 1 goto failed
type nul > ".venv\ok-desktop-ready"
:launch
start "" ".venv\Scripts\pythonw.exe" "%CD%\app\desktop.py" %*
popd
exit /b 0

:failed
echo Could not prepare the desktop journal. Check the Python installation and the output above.
pause
exit /b 1
