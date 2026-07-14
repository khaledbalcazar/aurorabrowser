@echo off
cd /d "%~dp0"

if not exist node_modules (
    echo Instalando dependencias...
    call npm install
    if errorlevel 1 (
        echo Error al instalar dependencias.
        pause
        exit /b 1
    )
)

echo Iniciando Aurora...
call npm start
pause
