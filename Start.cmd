@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
node receiver/server.js %*
if errorlevel 1 pause
