#!/usr/bin/env bash
# Prende la ruta secreta de Caddy para la bandeja de publicaciones de AgentVents (dic 2026) y le dice a AgentVents la URL.
#   bash ~/lion-stack/saas-bot/deploy/oracle/medios_publicos.sh
# Instagram y Facebook descargan la foto o el video desde https://<host>/<MEDIA_TOKEN>/<archivo>. Solo se ve lo que está en
# ~/agentvents/data/publicar/pendientes. Recrea solo Caddy (unos segundos sin HTTPS). Idempotente; no imprime el token.
set -euo pipefail
STACK="$HOME/lion-stack"
cd "$STACK"
grep -q '^MEDIA_TOKEN=' .env || echo "MEDIA_TOKEN=media-$(openssl rand -hex 12)" >> .env
QR_TOKEN="$(grep -h '^QR_TOKEN=' .env | cut -d= -f2-)"
MEDIA_TOKEN="$(grep -h '^MEDIA_TOKEN=' .env | cut -d= -f2-)"
HOST="$(grep -h '^PUBLIC_HOST=' .env | cut -d= -f2-)"
[ -n "$HOST" ] && [ -n "$QR_TOKEN" ] || { echo "Falta PUBLIC_HOST o QR_TOKEN en ~/lion-stack/.env"; exit 78; }
mkdir -p "$HOME/agentvents/data/publicar/pendientes"

echo "== Caddyfile y docker-compose con la ruta de medios"
cp -f saas-bot/deploy/oracle/stack/Caddyfile.plantilla Caddyfile.plantilla
cp -f docker-compose.yml "docker-compose.yml.antes-medios" 
grep -q '/srv/media' docker-compose.yml || sed -i 's|      - ./saas-bot/bot-wasap/assets/heladeria:/srv/qr:ro|&\n      - ../agentvents/data/publicar/pendientes:/srv/media:ro|' docker-compose.yml
grep -q '/srv/media' docker-compose.yml || { echo "No pude agregar el volumen a Caddy"; exit 1; }
cp -f Caddyfile Caddyfile.antes-medios
sed -e "s/{{HOST}}/$HOST/" -e "s/{{QR_TOKEN}}/$QR_TOKEN/" -e "s/{{MEDIA_TOKEN}}/$MEDIA_TOKEN/" Caddyfile.plantilla > Caddyfile

echo "== Recreo solo Caddy"
sudo docker compose up -d --no-deps --force-recreate caddy
sleep 5
if ! curl -fsS -m 15 -o /dev/null "https://$HOST/"; then
  echo "Caddy no responde: vuelvo atrás"
  cp -f Caddyfile.antes-medios Caddyfile; cp -f docker-compose.yml.antes-medios docker-compose.yml
  sudo docker compose up -d --no-deps --force-recreate caddy
  exit 1
fi
echo "prueba" > "$HOME/agentvents/data/publicar/pendientes/prueba_medios.txt"
CODE=$(curl -s -m 15 -o /dev/null -w '%{http_code}' "https://$HOST/$MEDIA_TOKEN/prueba_medios.txt")
rm -f "$HOME/agentvents/data/publicar/pendientes/prueba_medios.txt"
echo "   ruta de medios: HTTP $CODE (200 = funciona)"

echo "== AgentVents sabe la URL pública"
URL="https://$HOST/$MEDIA_TOKEN"
ENVF="$HOME/agentvents/.env"
if grep -q '^PUBLIC_MEDIA_BASE_URL=' "$ENVF"; then sed -i "s|^PUBLIC_MEDIA_BASE_URL=.*|PUBLIC_MEDIA_BASE_URL=$URL|" "$ENVF"; else echo "PUBLIC_MEDIA_BASE_URL=$URL" >> "$ENVF"; fi
echo "   listo (la URL no se imprime: tiene la ruta secreta)"
