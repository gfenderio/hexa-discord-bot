@echo off
title Moody Dota
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Membangun UI Moody Dota...
  call npm run build
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
