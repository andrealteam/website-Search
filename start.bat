@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 20.12 or newer is required: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\mongodb (call npm install || (pause & exit /b 1))
node server.js --open
pause
