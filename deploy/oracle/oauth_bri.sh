#!/usr/bin/env bash
# 16 dic 2026: deja listo el permiso de Google de Bri (el bot crea los Meet de sus clases).
#   1) Caddy: ruta /oauth/bri/* -> bot de Bri (127.0.0.1:8098). Con respaldo y vuelta atrás si Caddy no responde.
#   2) .env.pilates_clientas: GOOGLE_OAUTH_REDIRECT_URI=https://<host>/oauth/bri/callback
#   3) Si ya está el cliente OAuth (~/lion-stack/saas-bot/google_oauth_client.json): reinicia el bot y genera el
#      enlace para que Bri autorice. Idempotente. No imprime secretos.
set -uo pipefail
STACK="$HOME/lion-stack"
cd "$STACK"
HOST="$(grep -h '^PUBLIC_HOST=' .env | cut -d= -f2-)"
QR_TOKEN="$(grep -h '^QR_TOKEN=' .env | cut -d= -f2-)"
MEDIA_TOKEN="$(grep -h '^MEDIA_TOKEN=' .env | cut -d= -f2-)"
[ -n "$HOST" ] || { echo "Falta PUBLIC_HOST en ~/lion-stack/.env"; exit 78; }
REDIRECT="https://$HOST/oauth/bri/callback"
echo "== dirección de regreso para Google: $REDIRECT"

if ! grep -q '/oauth/bri/' Caddyfile; then
  echo "== Caddy: agrego la ruta /oauth/bri/*"
  cp -f saas-bot/deploy/oracle/stack/Caddyfile.plantilla Caddyfile.plantilla
  cp -f Caddyfile Caddyfile.antes-oauth
  sed -e "s/{{HOST}}/$HOST/" -e "s/{{QR_TOKEN}}/$QR_TOKEN/" -e "s/{{MEDIA_TOKEN}}/$MEDIA_TOKEN/" Caddyfile.plantilla > Caddyfile
  grep -q '/oauth/bri/' Caddyfile || { echo "La plantilla aún no trae la ruta (falta actualizar el código)"; cp -f Caddyfile.antes-oauth Caddyfile; exit 1; }
  sudo docker compose up -d --no-deps --force-recreate caddy >/dev/null 2>&1
  sleep 5
  if ! curl -fsS -m 15 -o /dev/null "https://$HOST/"; then
    echo "Caddy no responde: vuelvo atrás"; cp -f Caddyfile.antes-oauth Caddyfile
    sudo docker compose up -d --no-deps --force-recreate caddy >/dev/null 2>&1; exit 1
  fi
else
  echo "== Caddy ya tenía la ruta"
fi

F="$STACK/saas-bot/.env.pilates_clientas"
if grep -q '^GOOGLE_OAUTH_REDIRECT_URI=' "$F"; then sed -i "s|^GOOGLE_OAUTH_REDIRECT_URI=.*|GOOGLE_OAUTH_REDIRECT_URI=$REDIRECT|" "$F"; else echo "GOOGLE_OAUTH_REDIRECT_URI=$REDIRECT" >> "$F"; fi
echo "== .env de Bri: GOOGLE_OAUTH_REDIRECT_URI listo"

CODE=$(curl -s -m 15 -o /dev/null -w '%{http_code}' "https://$HOST/oauth/bri/callback?state=x")
echo "== prueba de la ruta pública: HTTP $CODE (400 = llega al bot y rechaza el state falso: correcto)"

if [ -f "$STACK/saas-bot/google_oauth_client.json" ]; then
  chmod 600 "$STACK/saas-bot/google_oauth_client.json"
  N=$(sudo docker ps --format '{{.Names}}' | grep -E 'bri-bot' | head -1)
  sudo docker restart "$N" >/dev/null && sleep 20
  sudo docker exec -w /app/bot-wasap -e BUSINESS_KEY=pilates_clientas "$N" node scripts/conectar_google.js 2>/dev/null | grep -E '^(ENLACE|YA_CONECTADO|FALTA)'
else
  echo "== Falta el cliente OAuth (google_oauth_client.json): súbelo y vuelve a correr esto"
fi
