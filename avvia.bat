@echo off
rem Sector Monitor in locale (Windows): doppio clic su questo file.
rem Aggiorna i dati se manca l'ultima seduta e apre l'app nel browser. Chiudi questa finestra per fermarla.
rem Opzioni (da un prompt): avvia.bat --aggiorna | --no-dati | --rapido | --solo-dati | --porta 8080
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js non trovato. Installa la versione LTS da https://nodejs.org e riprova.
  pause
  exit /b 1
)
node scripts\local.js %*
if errorlevel 1 pause
