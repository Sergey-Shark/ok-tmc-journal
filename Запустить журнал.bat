@echo off
if exist "%~dp0.updates\active.json" (
    call "%~dp0scripts\maintenance.bat" launch
) else (
    call "%~dp0app\run.bat" %*
)
