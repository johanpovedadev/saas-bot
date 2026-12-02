#!/usr/bin/env bash
# Prende el AGENTE de Bri Pilates en Oracle y lo conecta a Lion Platform (1 dic 2026).
#   bash ~/lion-stack/saas-bot/deploy/oracle/bri_bot.sh 573028465015     (número de pruebas; luego el de Bri)
# Idempotente. Cambiar de número: correrlo con el número nuevo (borra la sesión vieja de WhatsApp y pide código nuevo).
# Nunca imprime tokens ni claves.
set -euo pipefail
STACK="$HOME/lion-stack"
ENV="$STACK/.env"
PORT=8098
SESSION_DIR="$STACK/saas-bot/bot-wasap/auth/pilates_clientas"
CODE_FILE="$STACK/saas-bot/bot-wasap/assets/pilates_clientas/pairing_code.txt"
cd "$STACK"

echo "== 1. Número que va a usar el agente"
NUM="$(echo "${1:-}" | tr -cd '0-9')"
[ ${#NUM} -eq 10 ] && NUM="57$NUM"
OLD="$(grep -h '^BRI_BOT_WHATSAPP=' "$ENV" 2>/dev/null | tail -1 | cut -d= -f2 | tr -cd '0-9' || true)"
[ -z "$NUM" ] && NUM="$OLD"
[ ${#NUM} -ge 12 ] || { echo "Falta el número (ej. 573028465015)"; exit 64; }
echo "   número: ***${NUM: -4}"

echo "== 2. Variables (se crean solo la primera vez, no se muestran)"
touch "$ENV"
grep -q '^BRI_BOT_TOKEN=' "$ENV" || echo "BRI_BOT_TOKEN=$(openssl rand -hex 24)" >> "$ENV"
if grep -q '^BRI_BOT_WHATSAPP=' "$ENV"; then sed -i "s/^BRI_BOT_WHATSAPP=.*/BRI_BOT_WHATSAPP=$NUM/" "$ENV"; else echo "BRI_BOT_WHATSAPP=$NUM" >> "$ENV"; fi
TOKEN="$(grep -h '^BRI_BOT_TOKEN=' "$ENV" | tail -1 | cut -d= -f2-)"

echo "== 3. Puerto $PORT libre (regla del ecosistema)"
RUNNING="$(sudo docker ps --format '{{.Names}}' | grep -c bri-bot || true)"
if [ "$RUNNING" = "0" ] && sudo ss -ltnp | grep -q ":$PORT "; then
  echo "PUERTO $PORT OCUPADO por otro programa:"; sudo ss -ltnp | grep ":$PORT "; exit 78
fi

echo "== 4. Contenedor (proyecto aparte: no toca la heladería, la escucha ni Lion Platform)"
cp -f "$STACK/saas-bot/deploy/oracle/stack/docker-compose.bri.yml" "$STACK/docker-compose.bri.yml"
if [ -n "$OLD" ] && [ "$OLD" != "$NUM" ]; then
  echo "   cambio de número: se cierra la sesión de WhatsApp anterior"
  sudo docker compose -p lion-bri --env-file "$ENV" -f "$STACK/docker-compose.bri.yml" down || true
  sudo rm -rf "$SESSION_DIR"
fi
rm -f "$CODE_FILE"
sudo docker compose -p lion-bri --env-file "$ENV" -f "$STACK/docker-compose.bri.yml" up -d --force-recreate
sudo docker ps --format '{{.Names}} {{.Status}}' | grep bri-bot || true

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
  SELECT t.id, 'Bri Pilates (agente)', 'WHATSAPP', 'DISCONNECTED', 'EXTERNAL_SCRIPT', 'http://localhost:8098', :'token'
  FROM tenants t WHERE (t.slug = 'bri-pilates' OR t.name ILIKE '%pilates%')
    AND NOT EXISTS (SELECT 1 FROM bots b WHERE b.control_plane_url = 'http://localhost:8098')
  ORDER BY t.id LIMIT 1;
UPDATE bots SET control_plane_token = :'token' WHERE control_plane_url = 'http://localhost:8098';
SELECT b.id AS bot, b.name, t.name AS negocio FROM bots b JOIN tenants t ON t.id = b.tenant_id WHERE b.control_plane_url = 'http://localhost:8098';
SQL
else
  echo "   (no encontré Postgres; el bot se puede conectar a Lion Platform después)"
fi

echo "== 6. Código de vinculación (espera hasta 3 min)"
for i in $(seq 1 36); do
  LOGS="$(sudo docker logs --tail 80 "$(sudo docker ps --format '{{.Names}}' | grep bri-bot | head -1)" 2>&1 || true)"
  if echo "$LOGS" | grep -q "Estado:      OPERATIVO"; then echo "   ✅ YA ESTÁ CONECTADO: el agente de Bri está atendiendo"; exit 0; fi
  if [ -f "$CODE_FILE" ]; then
    echo "   🔑 CÓDIGO: $(head -1 "$CODE_FILE")"
    echo "   En el celular de ese número: WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono → escribir el código."
    echo "   El código cambia cada ~3 minutos: si vence, vuelve a correr este script."
    exit 0
  fi
  sleep 5
done
echo "   ⚠️ El agente no dio código todavía. Últimas líneas:"
sudo docker logs --tail 30 "$(sudo docker ps --format '{{.Names}}' | grep bri-bot | head -1)" 2>&1 | grep -v -i token || true
