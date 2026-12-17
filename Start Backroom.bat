@echo off
title Backroom
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node server\index.js %*
if errorlevel 1 pause
exit /b
:nonode
echo.
echo   Backroom needs Node.js, a free program that runs it.
echo   Your browser will open the download page. Install the LTS version,
echo   then double-click Start Backroom again.
echo.
start "" https://nodejs.org/en/download
pause
