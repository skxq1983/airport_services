@echo off
setlocal
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "%~dp0operations\package-release.ps1" %*
exit /b %errorlevel%
