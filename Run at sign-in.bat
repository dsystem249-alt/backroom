@echo off
title Backroom at sign-in
cd /d "%~dp0"
set "LINK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Backroom.lnk"
if exist "%LINK%" goto off
where node >nul 2>nul
if errorlevel 1 (echo Install Node.js first by running Start Backroom. & pause & exit /b 1)
set "BR_DIR=%CD%"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK); $s.TargetPath=\"$env:WINDIR\System32\wscript.exe\"; $s.Arguments='\"'+$env:BR_DIR+'\server\hidden.vbs\"'; $s.WorkingDirectory=$env:BR_DIR; $s.Save()"
if not exist "%LINK%" (echo Windows did not allow the shortcut to be created. & pause & exit /b 1)
echo Backroom will now start quietly each time you sign in to Windows.
echo Run this file again to turn that off.
pause
exit /b
:off
del "%LINK%"
echo Backroom will no longer start when you sign in.
pause
