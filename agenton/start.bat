@echo off
cd /d "%~dp0"
title AgentON
where node >nul 2>nul
if errorlevel 1 goto install
node -e "process.exit(+process.versions.node.split(String.fromCharCode(46))[0] >= 22 ? 0 : 1)"
if errorlevel 1 goto install
chcp 65001 >nul
node agenton.mjs
pause
exit /b

:install
echo.
echo  Node.js 22 or newer is required. Installing Node.js LTS...
winget install -e --id OpenJS.NodeJS.LTS
echo.
echo  When the installation is finished, close this window and run start.bat again.
echo  If it failed, install it from https://nodejs.org
pause
