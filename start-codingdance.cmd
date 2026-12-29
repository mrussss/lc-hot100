@echo off
setlocal
cd /d "%~dp0site"

where node >nul 2>nul
if errorlevel 1 (
  echo [CodingDance] Node.js was not found. Install Node.js 20 or newer first.
  pause
  exit /b 1
)

curl.exe -s -f -o NUL --max-time 2 http://127.0.0.1:8788/ >nul 2>nul
if not errorlevel 1 (
  echo [CodingDance] The local site is already running.
  start "" "http://127.0.0.1:8788/"
  exit /b 0
)

if not exist "node_modules" (
  echo [CodingDance] Installing dependencies. This is only needed once...
  call npm.cmd install --no-fund --no-audit
  if errorlevel 1 (
    echo [CodingDance] Dependency installation failed.
    pause
    exit /b 1
  )
)

if not exist "out\index.html" (
  echo [CodingDance] Building the local site...
  call npm.cmd run build
  if errorlevel 1 (
    echo [CodingDance] Build failed.
    pause
    exit /b 1
  )
)

echo [CodingDance] Starting at http://127.0.0.1:8788/
echo Keep this window open. Press Ctrl+C to stop the local server.
start "" powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0wait-and-open.ps1"
call npm.cmd run preview:local

if errorlevel 1 (
  echo [CodingDance] The local server stopped with an error.
  pause
)
