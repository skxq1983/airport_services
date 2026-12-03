@echo off
setlocal
"%~dp0runtime\node.exe" "%~dp0operations\check-files.cjs"
exit /b %errorlevel%
