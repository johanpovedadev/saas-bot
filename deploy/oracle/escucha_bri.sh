#!/usr/bin/env bash
# Prende la ESCUCHA del WhatsApp de Bri Pilates en Oracle y la conecta a Lion Platform (2 dic 2026).
#   bash ~/lion-stack/saas-bot/deploy/oracle/escucha_bri.sh 57XXXXXXXXXX
# Idempotente: si ya está prendida, solo muestra el estado y el código de vinculación pendiente.
# Nunca imprime tokens ni claves. La escucha NUNCA envía mensajes (ver bot-wasap/lion-readonly-bot.js).
set -euo pipefail
STACK="$HOME/lion-stack"
ENV="$STACK/.env"
PORT=8097
cd "$STACK"

echo "== 1. Número de Bri"
NUM="${1:-}"
NUM="$(echo "$NUM" | tr -cd '0-9')"
[ ${#NUM} -eq 10 ] && NUM="57$NUM"
if [ -z "$NUM" ]; then NUM="$(grep -h '^BRI_WHATSAPP=' "$ENV" 2>/dev/null | tail -1 | cut -d= -f2 | tr -cd '0-9')"; fi
[ ${#NUM} -ge 12 ] || { echo "Falta el número de WhatsApp de Bri (ej. 573001234567)"; exit 64; }
echo "   número: ***${NUM: -4}"

echo "== 2. Variables (se crean solo la primera vez, no se muestran)"
touch "$ENV"
grep -q '^ESCUCHA_BRI_TOKEN=' "$ENV" || echo "ESCUCHA_BRI_TOKEN=$(openssl rand -hex 24)" >> "$ENV"
grep -q '^ESCUCHA_BRI_KEY=' "$ENV" || echo "ESCUCHA_BRI_KEY=$(openssl rand -base64 32)" >> "$ENV"
if grep -q '^BRI_WHATSAPP=' "$ENV"; then sed -i "s/^BRI_WHATSAPP=.*/BRI_WHATSAPP=$NUM/" "$ENV"; else echo "BRI_WHATSAPP=$NUM" >> "$ENV"; fi
TOKEN="$(grep -h '^ESCUCHA_BRI_TOKEN=' "$ENV" | tail -1 | cut -d= -f2-)"

echo "== 3. Puerto $PORT libre (regla del ecosistema)"
RUNNING="$(sudo docker ps --format '{{.Names}}' | grep -c escucha-bri || true)"
if [ "$RUNNING" = "0" ] && sudo ss -ltnp | grep -q ":$PORT "; then
  echo "PUERTO $PORT OCUPADO por otro programa:"; sudo ss -ltnp | grep ":$PORT "; exit 78
fi

echo "== 4. Contenedor (proyecto aparte: no toca la heladería ni Lion Platform)"
cp -f "$STACK/saas-bot/deploy/oracle/stack/docker-compose.escucha.yml" "$STACK/docker-compose.escucha.yml"
sudo docker compose -p lion-escucha --env-file "$ENV" -f "$STACK/docker-compose.escucha.yml" up -d
sudo docker ps --format '{{.Names}} {{.Status}}' | grep escucha-bri || true

echo "== 5. Lion Platform: negocio y bot (solo si no existen)"
PG="$(sudo docker ps --format '{{.Names}}' | grep postgres | head -1)"
if [ -n "$PG" ]; then
  sudo docker exec -i "$PG" psql -U postgres -d lionplatform -v ON_ERROR_STOP=1 -q -v token="$TOKEN" <<'SQL'
INSERT INTO tenants (name, slug) SELECT 'Bri Pilates', 'bri-pilates'
  WHERE NOT EXISTS (SELECT 1 FROM tenants WHERE slug = 'bri-pilates' OR name ILIKE '%pilates%');
INSERT INTO tenant_products (tenant_id, product)
  SELECT t.id, p FROM tenants t, (VALUES ('CRM'), ('BOT')) v(p)
  WHERE (t.slug = 'bri-pilates' OR t.name ILIKE '%pilates%')
  ON CONFLICT DO NOTHING;
INSERT INTO bots (tenant_id, name, channel, status, source_system, control_plane_url, control_plane_token)
  SELECT t.id, 'Bri Pilates (escucha)', 'WHATSAPP', 'DISCONNECTED', 'EXTERNAL_SCRIPT', 'http://localhost:8097', :'token'
  FROM tenants t WHERE (t.slug = 'bri-pilates' OR t.name ILIKE '%pilates%')
    AND NOT EXISTS (SELECT 1 FROM bots b WHERE b.control_plane_url = 'http://localhost:8097')
  ORDER BY t.id LIMIT 1;
UPDATE bots SET control_plane_token = :'token' WHERE control_plane_url = 'http://localhost:8097';
SELECT b.id AS bot, b.name, t.name AS negocio FROM bots b JOIN tenants t ON t.id = b.tenant_id WHERE b.control_plane_url = 'http://localhost:8097';
SQL
else
  echo "   (no encontré Postgres; el bot se puede conectar a Lion Platform después)"
fi

echo "== 6. Estado y código de vinculación (espera hasta 3 min)"
for i in $(seq 1 36); do
  OUT="$(curl -s -m 5 -H "Authorization: Bearer $TOKEN" "http://localhost:$PORT/pairing" || true)"
  if echo "$OUT" | grep -q '"connected":true'; then echo "   ✅ YA ESTÁ CONECTADA: escuchando el WhatsApp de Bri (solo lectura)"; exit 0; fi
  CODE="$(echo "$OUT" | grep -o '"code":"[A-Z0-9-]*"' | cut -d'"' -f4 || true)"
  if [ -n "$CODE" ]; then
    echo "   🔑 CÓDIGO PARA BRI: $CODE"
    echo "   En el celular de Bri: WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono → escribir el código."
    echo "   El código cambia cada ~3 minutos: si vence, vuelve a correr este script."
    exit 0
  fi
  sleep 5
done
echo "   ⚠️ La escucha no dio código todavía. Últimas líneas:"
sudo docker logs --tail 30 "$(sudo docker ps --format '{{.Names}}' | grep escucha-bri | head -1)" 2>&1 | grep -v -i token || true
