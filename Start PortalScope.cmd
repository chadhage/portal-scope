@echo off
setlocal DisableDelayedExpansion
title PortalScope - Power Pages Column Inspector

pushd "%~dp0"
if errorlevel 1 goto :folder_error
if not exist "tools\setup.mjs" (
    echo Extract the entire ZIP to a local folder, then open this launcher inside that folder.
    goto :failed
)

where.exe /q node.exe
if errorlevel 1 if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
where.exe /q node.exe
if errorlevel 1 (
    echo Node.js was not found. Install Node.js 24 LTS from https://nodejs.org/en/download
    echo or use your organization's approved software portal, then open this launcher again.
    goto :failed
)
where.exe /q npm.cmd
if errorlevel 1 (
    echo npm was not found. Repair or reinstall Node.js with npm enabled, then reopen this launcher.
    goto :failed
)

node.exe tools\setup.mjs
if errorlevel 1 goto :failed

echo.
echo Starting or reopening PortalScope. Leave the server window open while you use the cockpit.
node.exe cli.ts serve --port 0 --open
if errorlevel 1 goto :failed

popd
exit /b 0

:failed
echo.
echo PortalScope could not start. Review the message above.
pause
popd
exit /b 1

:folder_error
echo Extract the entire ZIP to a local folder before opening this launcher.
pause
exit /b 1
