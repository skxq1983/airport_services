@echo off
setlocal
"%~dp0runtime\node.exe" "%~dp0operations\site-input.cjs" %*
exit /b %errorlevel%
