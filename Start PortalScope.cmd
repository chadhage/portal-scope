@echo off
setlocal DisableDelayedExpansion
title PortalScope - Power Pages Column Inspector

if not "%~2"=="" goto :usage
if not "%~1"=="" if /i not "%~1"=="--check" goto :usage
pushd "%~dp0"
if errorlevel 1 goto :folder_error
if not exist "tools\setup.mjs" (
    echo Extract the entire ZIP to a local folder, then open this launcher inside that folder.
    goto :failed
)
if not exist "tools\bootstrap.ps1" (
    echo The bootstrap script is missing. Extract the entire ZIP before opening this launcher.
    goto :failed
)
if exist "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" set "PATH=%SystemRoot%\System32\WindowsPowerShell\v1.0;%PATH%"
where.exe /q powershell.exe
if errorlevel 1 (
    echo Windows PowerShell was not found. Make powershell.exe available on PATH and try again.
    goto :failed
)

set "PORTALSCOPE_PS_POLICY="
rem Load binary cmdlets without the conflicting legacy module formatting metadata.
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; Import-Module -Assembly ([Reflection.Assembly]::LoadWithPartialName('Microsoft.PowerShell.Security')); if (@(Get-ExecutionPolicy -List | Where-Object { $_.ExecutionPolicy -ne 'Undefined' }).Count -eq 0) { exit 0 } else { exit 2 }"
if errorlevel 3 goto :failed
if errorlevel 2 goto :bootstrap
if errorlevel 1 goto :failed
set "PORTALSCOPE_PS_POLICY=-ExecutionPolicy RemoteSigned"

:bootstrap
powershell.exe -NoProfile %PORTALSCOPE_PS_POLICY% -Command "$ErrorActionPreference='Stop'; Import-Module -Assembly ([Reflection.Assembly]::LoadWithPartialName('Microsoft.PowerShell.Security')); if ((Get-ExecutionPolicy) -eq 'RemoteSigned') { Unblock-File -LiteralPath 'tools\bootstrap.ps1' }"
if errorlevel 1 (
    echo Could not unblock the bootstrap script. Check file permissions and your organization's policies.
    goto :failed
)
if /i "%~1"=="--check" (
        powershell.exe -NoProfile %PORTALSCOPE_PS_POLICY% -File "tools\bootstrap.ps1" -CheckOnly
) else (
        powershell.exe -NoProfile %PORTALSCOPE_PS_POLICY% -File "tools\bootstrap.ps1"
)
if errorlevel 1 goto :failed

popd
exit /b 0

:failed
echo.
echo PortalScope could not complete the requested operation. Review the message above.
if /i not "%~1"=="--check" pause
popd
exit /b 1

:usage
echo Usage: "Start PortalScope.cmd" [--check]
exit /b 1

:folder_error
echo Extract the entire ZIP to a local folder before opening this launcher.
if /i not "%~1"=="--check" pause
exit /b 1
