@echo off
setlocal
call "%~dp0deployment-defaults.cmd"
"%~dp0runtime\node.exe" "%~dp0app\admin.cjs" init --user supervisor --demo
set "RESULT=%errorlevel%"
if not defined DISPATCH_UNATTENDED pause
exit /b %RESULT%
