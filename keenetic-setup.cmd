@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0keenetic-setup.ps1"
set "result=%ERRORLEVEL%"
pause
exit /b %result%
