@echo off
title Stremio P2P Unlocker (Sin Limite de Velocidad)
cd /d "%~dp0"
echo Abriendo puerto TCP 11470 en el Firewall (si corriste como Admin)...
netsh advfirewall firewall delete rule name="Stremio P2P Server (TCP 11470)" >nul 2>&1
netsh advfirewall firewall add rule name="Stremio P2P Server (TCP 11470)" dir=in action=allow protocol=TCP localport=11470 profile=private >nul 2>&1
node p2p-unlocker.js
pause
