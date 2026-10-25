@echo off
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\runtime-action.ps1" -Action ConfigureDeepSeek
set "PROJECT_EXIT=%ERRORLEVEL%"
if not "%PROJECT_EXIT%"=="0" echo Operation did not complete. Review the message above.
pause
exit /b %PROJECT_EXIT%
