@echo off
chcp 65001 >nul
title Pinggy - туннель блога
rem Держит туннель Pinggy открытым: при обрыве или через 60 минут (лимит бесплатного тарифа) переподключается сам.
rem Блог должен быть запущен отдельно (npm start) на порту 3000.
set PORT=3000

:loop
echo.
echo [%date% %time%] Подключаюсь к Pinggy...
ssh -p 443 -R0:localhost:%PORT% -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ServerAliveCountMax=3 a.pinggy.io
echo [%date% %time%] Туннель закрыт. Переподключение через 5 секунд (Ctrl+C - остановить)...
timeout /t 5 /nobreak >nul
goto loop
