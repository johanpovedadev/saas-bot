#!/usr/bin/env bash
# Prende UN bot que contesta por Evolution API, sin Chrome, en SU PROPIO contenedor (Johan, 22 dic 2026: "cada uno va a
# ir en su docker"). Sirve para cualquier negocio; cada bot queda como proyecto de Docker aparte: lion-evo-<clave>.
#
#   bash ~/lion-stack/saas-bot/deploy/oracle/bot_evolution.sh <clave> <instancia> <puerto> [número]
#     clave      BUSINESS_KEY del negocio (su flujo: bot-wasap/handlers/flows/<clave>.flow.js)
#     instancia  nombre de la instancia en Evolution (se crea si no existe)
#     puerto     LION_STATUS_PORT del bot, registrado ANTES en config/ports.json (bot de prueba: 8104)
#     número     opcional: número a vincular (573…); si no está vinculado, muestra el código para el celular
#   ... estados=1 / estados=0 al final prende o apaga los estados de ese número
#
# Idempotente. Nunca imprime tokens ni claves. No toca Mundo Helados, Bri, la escucha ni otras instancias.
# Pasos y explicación: bot-wasap/docs/BOT_EN_EVOLUTION.md.
set -euo pipefail
CLAVE="${1:-}"; INST="${2:-}"; PORT="${3:-}"; NUM="${4:-}"
[ -n "$CLAVE" ] && [ -n "$INST" ] && [ -n "$PORT" ] || { sed -n '2,13p' "$0"; exit 64; }
case "$NUM" in estados=*) EST="$NUM"; NUM="" ;; *) EST="${5:-}" ;; esac
[[ "$CLAVE" =~ ^[a-z0-9_-]+$ ]] || { echo "Clave inválida: $CLAVE"; exit 64; }
[[ "$INST" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "Instancia inválida: $INST"; exit 64; }
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] || { echo "Puerto inválido: $PORT"; exit 64; }
[ -z "$NUM" ] || [[ "$NUM" =~ ^[0-9]{11,15}$ ]] || { echo "Número inválido (solo dígitos con 57): $NUM"; exit 64; }

# Un mismo negocio (o número) en dos motores = dos bots contestando. Bri y Mundo Helados se pasan solo cuando Johan diga.
case "$CLAVE" in heladeria|pilates_clientas|finance) echo "   $CLAVE ya corre en su contenedor de siempre: no lo duplico."; exit 78 ;; esac

STACK="$HOME/lion-stack"
REPO="$STACK/saas-bot"
ENVF="$STACK/.env.evo.$CLAVE"
PROJ="lion-evo-$CLAVE"
EVO=http://127.0.0.1:8090
cd "$STACK"

echo "== 0. Que no sea un bot que ya corre en otro contenedor"
if sudo docker ps --format '{{.Names}}' | grep -v "^$PROJ-" | while read -r c; do sudo docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$c" 2>/dev/null | grep -qx "BUSINESS_KEY=$CLAVE" && echo "$c"; done | grep -q .; then
  echo "   Ya hay otro contenedor con BUSINESS_KEY=$CLAVE: no lo duplico."; exit 78
fi
[ -f "$REPO/bot-wasap/handlers/flows/$CLAVE.flow.js" ] || echo "   (aviso: no hay handlers/flows/$CLAVE.flow.js; se usará bot.flowModule de su config si lo tiene)"

echo "== 1. Puerto $PORT registrado y libre (regla del ecosistema)"
node "$REPO/scripts/check-ports.js" --new "$PORT" >/dev/null 2>&1 && { echo "   $PORT no está en config/ports.json: regístralo primero"; exit 78; }
if ! sudo docker ps --format '{{.Names}}' | grep -q "^$PROJ-" && sudo ss -ltnp | grep -q ":$PORT "; then
  echo "   PUERTO $PORT OCUPADO por otro programa:"; sudo ss -ltnp | grep ":$PORT "; exit 78
fi

echo "== 2. Variables del bot (se crean solo la primera vez, no se muestran): $ENVF"
umask 077; touch "$ENVF"
setv() { if grep -q "^$1=" "$ENVF"; then sed -i "s|^$1=.*|$1=$2|" "$ENVF"; else echo "$1=$2" >> "$ENVF"; fi; }
setv EVO_BOT_KEY "$CLAVE"
setv EVO_BOT_INSTANCE "$INST"
setv EVO_BOT_PORT "$PORT"
grep -q '^EVO_BOT_TOKEN=' "$ENVF" || echo "EVO_BOT_TOKEN=$(openssl rand -hex 24)" >> "$ENVF"
grep -q '^EVO_BOT_WEBHOOK=' "$ENVF" || echo "EVO_BOT_WEBHOOK=$(openssl rand -hex 24)" >> "$ENVF"
K="$(sudo grep -h '^AUTHENTICATION_API_KEY=' "$STACK/.env.evolution" | cut -d= -f2-)"
[ -n "$K" ] || { echo "No encontré la clave de Evolution (~/lion-stack/.env.evolution)"; exit 78; }
setv EVOLUTION_APIKEY "$K"
case "$EST" in estados=1) setv EVO_BOT_ESTADOS 1 ;; estados=0) setv EVO_BOT_ESTADOS 0 ;; esac
HOOK="$(grep -h '^EVO_BOT_WEBHOOK=' "$ENVF" | tail -1 | cut -d= -f2-)"
mkdir -p "$REPO/bot-wasap/data/estados/$CLAVE/pendientes"

echo "== 3. Evolution responde"
curl -s -m 10 -o /dev/null -w '   HTTP %{http_code}\n' "$EVO/" || { echo "Evolution no responde en $EVO"; exit 69; }

echo "== 4. Instancia $INST (solo si no existe): no marca leído, no queda 'en línea', ignora grupos"
if ! curl -s -m 10 -H "apikey: $K" "$EVO/instance/connectionState/$INST" | grep -q '"state"'; then
  curl -s -m 30 -X POST -H "apikey: $K" -H 'Content-Type: application/json' "$EVO/instance/create" \
    -d "{\"instanceName\":\"$INST\",\"integration\":\"WHATSAPP-BAILEYS\",\"qrcode\":false,\"groupsIgnore\":true,\"readMessages\":false,\"readStatus\":false,\"syncFullHistory\":false,\"alwaysOnline\":false,\"rejectCall\":false}" \
    | grep -o '"instanceName":"[^"]*"' || true
fi

echo "== 5. Aviso (webhook) de Evolution hacia ESTE bot (puerto $PORT)"
curl -s -m 15 -X POST -H "apikey: $K" -H 'Content-Type: application/json' "$EVO/webhook/set/$INST" \
  -d "{\"webhook\":{\"enabled\":true,\"url\":\"http://127.0.0.1:$PORT/evolution/$HOOK\",\"byEvents\":false,\"base64\":false,\"events\":[\"MESSAGES_UPSERT\",\"MESSAGES_UPDATE\",\"CONNECTION_UPDATE\"]}}" \
  | grep -o '"enabled":[a-z]*' | head -1 || true

echo "== 6. Contenedor propio: $PROJ"
cp -f "$REPO/deploy/oracle/stack/docker-compose.bot-evolution.yml" "$STACK/docker-compose.bot-evolution.yml"
sudo docker compose -p "$PROJ" --env-file "$ENVF" -f "$STACK/docker-compose.bot-evolution.yml" up -d --force-recreate
sleep 5
sudo docker ps --format '{{.Names}} {{.Status}}' | grep "^$PROJ-" || true
curl -s -m 5 "http://127.0.0.1:$PORT/health" | sed 's/^/   salud: /'; echo

echo "== 7. Conexión de la instancia $INST"
S="$(curl -s -m 10 -H "apikey: $K" "$EVO/instance/connectionState/$INST")"
if echo "$S" | grep -q '"open"'; then echo "   ✅ Vinculado: el bot ya contesta por Evolution"; exit 0; fi
if [ -n "$NUM" ]; then
  CODE="$(curl -s -m 30 -H "apikey: $K" "$EVO/instance/connect/$INST?number=$NUM" | grep -o '"pairingCode":"[A-Z0-9-]*"' | cut -d'"' -f4 || true)"
  if [ -n "$CODE" ]; then echo "   🔑 CÓDIGO PARA VINCULAR $NUM: $CODE  (WhatsApp > Dispositivos vinculados > Vincular con número)"; exit 0; fi
fi
echo "   Aún sin vincular. Vuelve a correr con el número al final para ver el código."
