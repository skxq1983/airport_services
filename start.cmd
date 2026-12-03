@echo off
setlocal
call "%~dp0deployment-defaults.cmd"
if defined DISPATCH_PUBLIC_ORIGIN (
  echo Public origin is set. See deployment configuration.
) else if defined DISPATCH_TLS_CERT (
  echo HTTPS is configured. See deployment configuration.
) else (
  echo Local service at http://127.0.0.1:%DISPATCH_PORT%
)
"%~dp0runtime\node.exe" "%~dp0app\server.cjs"
set "RESULT=%errorlevel%"
if not "%RESULT%"=="0" if not defined DISPATCH_UNATTENDED pause
exit /b %RESULT%

