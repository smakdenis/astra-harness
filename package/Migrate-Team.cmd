@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Migrate-Team.ps1" -FilesOnly %*
set "setupExitCode=%errorlevel%"
echo.
pause
exit /b %setupExitCode%
