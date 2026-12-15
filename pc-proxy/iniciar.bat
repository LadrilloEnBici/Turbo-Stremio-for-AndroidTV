@echo off
title Stremio Turbo Proxy (AllDebrid Multi-Conexion)
cd /d "%~dp0"
echo Iniciando Stremio Turbo Proxy...
start "" http://localhost:7788
node server.js
pause
