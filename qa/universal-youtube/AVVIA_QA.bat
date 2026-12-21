@echo off
cd /d "%~dp0"
if not exist qa-config.json (
  echo Copiare qa-config.example.json in qa-config.json e configurare il registro QA.
  pause
  exit /b 1
)
py -3 app.py
pause
