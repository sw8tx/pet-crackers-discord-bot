@echo off
setlocal
set "PSModulePath="
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install.ps1" -NewToken
if errorlevel 1 (pause & exit /b 1)
timeout /t 5 >nul
