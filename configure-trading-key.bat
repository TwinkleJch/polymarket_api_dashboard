@echo off
setlocal

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0configure-trading-key.ps1"
if errorlevel 1 (
  echo.
  echo Configuration failed. No private key was printed or saved to the console.
  pause
  exit /b 1
)

echo.
echo Trading key configuration completed.
pause
endlocal
