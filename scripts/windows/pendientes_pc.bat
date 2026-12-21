@echo off
REM Un solo doble clic para todo lo que falta hacer desde este PC (Johan, 21 dic 2026: "Todas las que falta por
REM mi equipo agruparlas en un solo script por favor"). Abre pendientes_pc.ps1 (PowerShell), que va paso a paso,
REM dice en pantalla que hizo y si salio bien, y para si algo falla. Se puede volver a correr sin dano.
REM Ensayo sin tocar nada (no baja, no sube, no cambia archivos):  pendientes_pc.bat ensayo
setlocal
set MODO=
if /i "%~1"=="ensayo" set MODO=-Ensayo
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pendientes_pc.ps1" %MODO%
set CODIGO=%ERRORLEVEL%
echo.
pause
exit /b %CODIGO%
