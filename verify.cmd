@echo off
setlocal
pushd "%~dp0app"
"..\runtime\node.exe" --test
if errorlevel 1 goto failed
"..\runtime\node.exe" simulate.cjs
if errorlevel 1 goto failed
"..\runtime\node.exe" "..\operations\acceptance.cjs"
if errorlevel 1 goto failed
popd
exit /b 0
:failed
popd
exit /b 1
