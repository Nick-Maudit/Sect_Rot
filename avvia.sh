#!/usr/bin/env sh
# Sector Monitor in locale (macOS / Linux): ./avvia.sh
# Aggiorna i dati se manca l'ultima seduta e apre l'app nel browser. Ctrl+C per fermarla.
# Opzioni: --aggiorna | --no-dati | --rapido | --solo-dati | --porta 8080
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js non trovato. Installa la versione LTS da https://nodejs.org e riprova."
  exit 1
fi
exec node scripts/local.js "$@"
