@echo off
title CoreMX online service
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed on this PC.
  echo Install the LTS version from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
echo Keep this window open while people use the service. Close it to stop.
echo.
rem --publicurl: the address people reach this service on (Steam sign-in sends them back there).
node mxbm-server.js --port 60000 --publicurl https://coremx.app
if errorlevel 1 (
  echo.
  echo The server did not start. The message above says why. If port 60000 is already in use, the service is probably already running in another window.
  echo Close the other CoreMX server window and run this file again.
)
pause
