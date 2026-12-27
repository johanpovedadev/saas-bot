#!/usr/bin/env bash
# Prende la ESCUCHA del 313 de Johan (Service Store VIP) por Evolution API en Oracle y la conecta a Lion Platform (dic 2026).
#   bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh            -> prende / muestra estado / código de vinculación
#   bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh estados=1  -> además prende los 3 estados diarios (0 = apaga)
#   bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh prospectos=1 -> prende el AGENTE DE PROSPECTOS (0 = apaga)
# Idempotente. Nunca imprime tokens ni claves. La escucha no contesta chats; la única excepción es el agente de
# prospectos, apagado salvo prospectos=1 (ver bot-wasap/services/agenteProspectos.js y docs/AGENTE_PROSPECTOS.md).
set -euo pipefail
STACK="$HOME/lion-stack"
ENV="$STACK/.env"
PORT=8099
INST=johan313
NUM=573138777115
EVO=http://127.0.0.1:8090
cd "$STACK"

echo "== 1. Variables (se crean solo la primera vez, no se muestran)"
touch "$ENV"
grep -q '^ESCUCHA_313_TOKEN=' "$ENV" || echo "ESCUCHA_313_TOKEN=$(openssl rand -hex 24)" >> "$ENV"
grep -q '^ESCUCHA_313_KEY=' "$ENV" || echo "ESCUCHA_313_KEY=$(openssl rand -base64 32)" >> "$ENV"
grep -q '^ESCUCHA_313_WEBHOOK=' "$ENV" || echo "ESCUCHA_313_WEBHOOK=$(openssl rand -hex 24)" >> "$ENV"
K="$(sudo grep -h '^AUTHENTICATION_API_KEY=' "$STACK/.env.evolution" | cut -d= -f2-)"
[ -n "$K" ] || { echo "No encontré la clave de Evolution (~/lion-stack/.env.evolution)"; exit 78; }
if grep -q '^EVOLUTION_APIKEY=' "$ENV"; then sed -i "s|^EVOLUTION_APIKEY=.*|EVOLUTION_APIKEY=$K|" "$ENV"; else echo "EVOLUTION_APIKEY=$K" >> "$ENV"; fi
case "${1:-}" in
  estados=1) V=1 ;; estados=0) V=0 ;; *) V="" ;;
esac
case "${1:-}" in
  prospectos=1) P=1 ;; prospectos=0) P=0 ;; *) P="" ;;
esac
if [ -n "$P" ]; then
  if grep -q '^PROSPECTOS_AGENTE_313=' "$ENV"; then sed -i "s/^PROSPECTOS_AGENTE_313=.*/PROSPECTOS_AGENTE_313=$P/" "$ENV"; else echo "PROSPECTOS_AGENTE_313=$P" >> "$ENV"; fi
fi
echo "   agente de prospectos: $(grep -h '^PROSPECTOS_AGENTE_313=' "$ENV" | cut -d= -f2 || echo 0) (1 = contesta a prospectos nuevos)"
if [ -n "$V" ]; then
  if grep -q '^ESTADOS_313=' "$ENV"; then sed -i "s/^ESTADOS_313=.*/ESTADOS_313=$V/" "$ENV"; else echo "ESTADOS_313=$V" >> "$ENV"; fi
fi
echo "   estados automáticos: $(grep -h '^ESTADOS_313=' "$ENV" | cut -d= -f2 || echo 0)"
TOKEN="$(grep -h '^ESCUCHA_313_TOKEN=' "$ENV" | tail -1 | cut -d= -f2-)"
HOOK="$(grep -h '^ESCUCHA_313_WEBHOOK=' "$ENV" | tail -1 | cut -d= -f2-)"
mkdir -p "$STACK/saas-bot/bot-wasap/data/estados/service_store_vip/pendientes"

echo "== 2. Evolution responde"
curl -s -m 10 -o /dev/null -w '   HTTP %{http_code}\n' "$EVO/" || { echo "Evolution no responde en $EVO"; exit 69; }

echo "== 3. Puerto $PORT libre (regla del ecosistema)"
RUNNING="$(sudo docker ps --format '{{.Names}}' | grep -c escucha-313 || true)"
if [ "$RUNNING" = "0" ] && sudo ss -ltnp | grep -q ":$PORT "; then
  echo "PUERTO $PORT OCUPADO por otro programa:"; sudo ss -ltnp | grep ":$PORT "; exit 78
fi

echo "== 4. Instancia $INST en Evolution (solo si no existe): no marca leído, no queda 'en línea', ignora grupos"
if ! curl -s -m 10 -H "apikey: $K" "$EVO/instance/connectionState/$INST" | grep -q '"state"'; then
  curl -s -m 30 -X POST -H "apikey: $K" -H 'Content-Type: application/json' "$EVO/instance/create" \
    -d "{\"instanceName\":\"$INST\",\"integration\":\"WHATSAPP-BAILEYS\",\"qrcode\":false,\"groupsIgnore\":true,\"readMessages\":false,\"readStatus\":false,\"syncFullHistory\":false,\"alwaysOnline\":false,\"rejectCall\":false}" \
    | grep -o '"instanceName":"[^"]*"' || true
fi

echo "== 5. Aviso (webhook) de Evolution hacia la escucha"
curl -s -m 15 -X POST -H "apikey: $K" -H 'Content-Type: application/json' "$EVO/webhook/set/$INST" \
  -d "{\"webhook\":{\"enabled\":true,\"url\":\"http://127.0.0.1:$PORT/evolution/$HOOK\",\"byEvents\":false,\"base64\":false,\"events\":[\"MESSAGES_UPSERT\",\"MESSAGES_UPDATE\"]}}" \
  | grep -o '"enabled":[a-z]*' | head -1 || true

echo "== 6. Contenedor (proyecto aparte)"
cp -f "$STACK/saas-bot/deploy/oracle/stack/docker-compose.escucha313.yml" "$STACK/docker-compose.escucha313.yml"
sudo docker compose -p lion-escucha313 --env-file "$ENV" -f "$STACK/docker-compose.escucha313.yml" up -d --force-recreate
sleep 5
sudo docker ps --format '{{.Names}} {{.Status}}' | grep escucha-313 || true
curl -s -m 5 "http://127.0.0.1:$PORT/health" | sed 's/^/   salud: /'; echo

echo "== 7. Lion Platform: el bot de solo lectura de Service Store VIP apunta aquí"
PG="$(sudo docker ps --format '{{.Names}}' | grep -E 'postgres|lion-platform-pg' | head -1)"
if [ -n "$PG" ]; then
  sudo docker exec -i "$PG" psql -U postgres -d lionplatform -v ON_ERROR_STOP=1 -q -v token="$TOKEN" <<'SQL'
UPDATE bots SET control_plane_url = 'http://localhost:8099', control_plane_token = :'token'
  WHERE name = 'Service Store VIP Bot (solo lectura)';
SELECT b.id AS bot, b.name, t.name AS negocio, b.control_plane_url FROM bots b JOIN tenants t ON t.id = b.tenant_id
  WHERE b.name = 'Service Store VIP Bot (solo lectura)';
SQL
else
  echo "   (no encontré Postgres de Lion Platform)"
fi

echo "== 8. Conexión del 313"
S="$(curl -s -m 10 -H "apikey: $K" "$EVO/instance/connectionState/$INST")"
if echo "$S" | grep -q '"open"'; then echo "   ✅ EL 313 YA ESTÁ VINCULADO: escuchando (solo lectura)"; exit 0; fi
CODE="$(curl -s -m 30 -H "apikey: $K" "$EVO/instance/connect/$INST?number=$NUM" | grep -o '"pairingCode":"[A-Z0-9-]*"' | cut -d'"' -f4 || true)"
if [ -n "$CODE" ]; then
  echo "   🔑 CÓDIGO PARA EL 313: $CODE"
  echo "   En el 313: WhatsApp → ⋮ → Dispositivos vinculados → Vincular un dispositivo → Vincular con número de teléfono → escribir el código."
  echo "   Vence en ~1 minuto: si vence, vuelve a correr este script."
else
  echo "   ⚠️ Evolution no dio código. Estado: $S"
fi
