@echo off
setlocal
call "%~dp0deployment-defaults.cmd"
"%~dp0runtime\node.exe" "%~dp0operations\watch.cjs"
exit /b %errorlevel%
