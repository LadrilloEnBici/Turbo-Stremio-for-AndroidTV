@echo off
echo Abriendo puerto TCP 7788 en el Firewall de Windows (solo red Privada / LAN)...
netsh advfirewall firewall delete rule name="Stremio Turbo Proxy (TCP 7788)" >nul 2>&1
netsh advfirewall firewall add rule name="Stremio Turbo Proxy (TCP 7788)" dir=in action=allow protocol=TCP localport=7788 profile=private
if %errorlevel% neq 0 (
    echo.
    echo ERROR: Hace clic derecho en este archivo y elegi "Ejecutar como administrador".
    pause
    exit /b 1
)
echo.
echo Listo! El Android TV ya puede conectarse a tu PC en el puerto 7788.
pause
