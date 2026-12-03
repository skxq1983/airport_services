@echo off
setlocal
call "%~dp0deployment-defaults.cmd"
"%~dp0runtime\node.exe" "%~dp0app\admin.cjs" %*
exit /b %errorlevel%
