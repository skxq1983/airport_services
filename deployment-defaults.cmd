@echo off
rem Shared by release 1.1 launchers. Explicit session settings take precedence.
if not defined DISPATCH_DATA_DIR set "DISPATCH_DATA_DIR=%~dp0..\airport-pilot-data-v11"
if not defined DISPATCH_PORT set "DISPATCH_PORT=8766"
exit /b 0
