@echo off
cd /d "%~dp0"
if exist "%~dp0node_modules\electron\dist\ChronoLens.exe" (
  start "" "%~dp0node_modules\electron\dist\ChronoLens.exe" "%~dp0"
) else (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0"
)
