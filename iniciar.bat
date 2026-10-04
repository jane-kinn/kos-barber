@echo off
echo =======================================
echo Iniciando Sistema de Barberia...
echo =======================================
echo Instalando dependencias de Node.js...
call npm install
echo.
echo Levantando servidor local...
node start.js
pause