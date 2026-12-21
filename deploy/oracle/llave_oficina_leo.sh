#!/usr/bin/env bash
# =====================================================================================================================
# Llave de la Oficina de agentes para Leo Financiero (Johan, 21 dic 2026: "Todas las que faltan por mi equipo
# agruparlas en un solo script"). Lo corre scripts/windows/pendientes_pc.ps1 desde el PC, después de subir Lion Platform.
#
# EN FÁCIL: Leo le avisa a Lion Platform cuándo trabaja, y para eso los dos necesitan la misma "llave de la oficina".
# Este script hace SOLO esa parte de instalar_stack.sh, sin la mudanza completa (mudar_heladeria_lion_oracle.bat apaga
# cosas en el PC, copia la base del PC y baja todo el stack: aquí no hace falta nada de eso):
#   1. Si ~/lion-stack/.env no tiene LION_OFFICE_TOKEN, crea una al azar (nunca se muestra).
#   2. Si la API de Lion Platform (contenedor lion-api) no la tiene, la vuelve a crear con la llave (sin recompilar).
#   3. Si Leo (~/saas-bot/bot-wasap/.env.finance) no la tiene o tiene otra, le pone la misma y reinicia Leo.
# Se puede correr las veces que sea: si todo ya está, no reinicia nada.
#
# TÉRMINOS: idempotente (correrlo dos veces da lo mismo que una), variable de entorno del contenedor (docker inspect
# muestra con qué variables arrancó), "recrear" un contenedor (docker compose up -d lo cambia por uno nuevo con la
# configuración nueva). Truco para recordarlo: "la misma llave en las dos puertas, y solo se cambia la chapa que no abre".
# Rutas cambiables para las pruebas: STACK, LEO_ENV y DOCKER (bot-wasap/test_llave_oficina_leo.js).
# =====================================================================================================================
set -euo pipefail
export PATH="$PATH:/usr/local/bin:/usr/bin:/bin:$HOME/.npm-global/bin:$HOME/.local/bin"  # ssh no carga el PATH de npm

STACK=${STACK:-$HOME/lion-stack}
LEO_ENV=${LEO_ENV:-$HOME/saas-bot/bot-wasap/.env.finance}
DOCKER=${DOCKER-sudo docker}
ESPERA=${ESPERA_SALUD:-40}

[ -f "$STACK/docker-compose.yml" ] && [ -f "$STACK/.env" ] || { echo "FALTA el stack en $STACK: no se toca nada"; exit 1; }

echo "== 1. Llave de la oficina en $STACK/.env"
# Leo pide una llave de 32 letras o más (services/financeOffice.js): una más corta o vacía se cambia.
if grep -qE '^LION_OFFICE_TOKEN=[^[:space:]]{32,}' "$STACK/.env"; then
  echo "Ya existe (no se muestra)"
else
  sed -i '/^LION_OFFICE_TOKEN=/d' "$STACK/.env"
  echo "LION_OFFICE_TOKEN=oficina-$(openssl rand -hex 24)" >> "$STACK/.env"
  echo "Llave nueva creada (no se muestra)"
fi
TOKEN="$(grep -h '^LION_OFFICE_TOKEN=' "$STACK/.env" | tail -1 | cut -d= -f2- | tr -d '\r')"

echo "== 2. La API de Lion Platform con la llave"
cd "$STACK"
CID="$($DOCKER compose ps -q lion-api 2>/dev/null || true)"
if [ -n "$CID" ] && $DOCKER inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$CID" 2>/dev/null | grep -qxF "LION_OFFICE_TOKEN=$TOKEN"; then
  echo "La API ya arrancó con la llave: no se reinicia"
else
  echo "Recreando lion-api con la llave (sin recompilar, menos de un minuto)..."
  $DOCKER compose up -d lion-api
  for _ in $(seq 1 "$ESPERA"); do curl -fsS 127.0.0.1:8081/api/v1/health >/dev/null 2>&1 && break; sleep 3; done
  curl -fsS 127.0.0.1:8081/api/v1/health >/dev/null 2>&1 && echo "La API responde" || { echo "FALLO: la API no respondió después de recrearla"; exit 1; }
fi

echo "== 3. Leo Financiero con la misma llave"
if [ ! -f "$LEO_ENV" ]; then
  echo "Leo no está en este servidor ($LEO_ENV): no se toca"
elif grep -qxF "LION_OFFICE_TOKEN=$TOKEN" <(tr -d '\r' < "$LEO_ENV"); then
  echo "Leo ya tiene la llave: no se reinicia"
else
  # Solo se toca la línea de la llave; las demás de .env.finance quedan igual.
  sed -i '/^LION_OFFICE_TOKEN=/d' "$LEO_ENV"
  printf '\n# Oficina de agentes de Lion Platform (la puso llave_oficina_leo.sh)\nLION_OFFICE_TOKEN=%s\n' "$TOKEN" >> "$LEO_ENV"
  if command -v pm2 >/dev/null && pm2 restart bot-finance-telegram >/dev/null 2>&1; then
    echo "Leo reiniciado con su llave"
  else
    echo "FALLO: no pude reiniciar Leo. En el servidor: pm2 restart bot-finance-telegram"; exit 1
  fi
fi
echo "LISTO_LLAVE_OFICINA"
