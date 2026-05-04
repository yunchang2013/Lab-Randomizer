@echo off
title Lab Seating Randomizer
echo Installing / updating dependencies...
call npm install
echo.
echo ============================================================
echo  Lab Seating Randomizer
echo  Open: http://localhost:3000
echo  Default login:  admin / admin123
echo  Press Ctrl+C to stop
echo ============================================================
echo.
node server.js
pause
