@echo off
setlocal
set "PSModulePath="
set "PET_CRACKERS_TOOL_DIR=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& { . (Join-Path $env:PET_CRACKERS_TOOL_DIR 'Stop.ps1') -FunctionsOnly; Show-BotStatus }"
pause
