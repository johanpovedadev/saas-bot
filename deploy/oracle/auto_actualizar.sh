#!/usr/bin/env bash
# =====================================================================================================================
# Actualización automática del servidor de Oracle (Johan, 27 nov 2026: "lo máximo que se pueda pasar a la nube").
#
# EN FÁCIL: cada 10 minutos el servidor mira en GitHub si hay un cambio nuevo aprobado (en develop). Si lo hay, se lo
# baja, revisa que no tenga errores de escritura, cambia los archivos, reinicia el bot y mira que haya quedado vivo.
# Si algo sale mal, vuelve solo a la versión de antes. En los dos casos le avisa a Johan por Telegram (Jarvis).
# Así ya no hace falta el PC ni el doble clic al .bat para subir un arreglo.
#
# TÉRMINOS:
#  - temporizador de systemd (systemd timer): el "despertador" de Linux que corre este script cada 10 minutos
#    (lo instala instalar_auto_actualizar.sh; es como cron, pero viene siempre instalado).
#  - SHA: la "huella" de cada versión en GitHub. Si la huella de develop cambió, hay algo nuevo.
#  - tarball: el código de esa versión empacado en un solo archivo .tar.gz (los repos son públicos: no hay claves).
#  - rollback: volver a la versión anterior si la nueva no arranca.
#
# Qué actualiza:
#  1. saas-bot (bot-wasap): el bot de la heladería (Docker, ~/lion-stack/saas-bot) y Leo (PM2, ~/saas-bot).
#     Solo reemplaza archivos que están en GitHub: nunca toca .env, sesiones de WhatsApp, bases de datos ni node_modules.
#     Si cambiaron las DEPENDENCIAS (las de package.json), NO se aplica solo: avisa para instalarlo a mano. Un
#     package-lock.json distinto con las mismas dependencias sí se aplica (29 nov 2026: el lock del servidor venía del
#     PC y era distinto al de GitHub, y por eso ninguna actualización se aplicaba desde el 27 nov, sin que nadie se
#     enterara porque el aviso por Telegram también fallaba).
#  2. AGentVents (~/agentvents): con su propio instalador, conservando el .env y la carpeta data/.
#  3. El receptor de avisos de AGentVents: lo que diga su interruptor (deploy/oracle/receptor.conf de AGentVents).
# =====================================================================================================================
set -uo pipefail
export PATH="$PATH:/usr/local/bin:/usr/bin:/bin:$HOME/.npm-global/bin:$HOME/.local/bin"  # cron arranca con un PATH mínimo

OWNER=johanpovedadev
BRANCH=${AUTO_BRANCH:-develop}
STATE=${AUTO_STATE:-$HOME/lion-stack/auto/estado}
WORK=${AUTO_WORK:-$HOME/lion-stack/auto/trabajo}
STACK=${AUTO_STACK:-$HOME/lion-stack}
HELADERIA_TREE=${AUTO_HELADERIA_TREE:-$STACK/saas-bot}
LEO_TREE=${AUTO_LEO_TREE:-$HOME/saas-bot}
AGENTVENTS=${AUTO_AGENTVENTS:-$HOME/agentvents}
GITHUB_API=${AUTO_GITHUB_API:-https://api.github.com}
CODELOAD=${AUTO_CODELOAD:-https://codeload.github.com}
WAIT_HEALTH=${AUTO_WAIT_HEALTH:-40}
SUDO=${AUTO_SUDO-sudo}  # vacío en las pruebas (sin sudo)

mkdir -p "$STATE" "$WORK"
log() { echo "[$(date '+%F %T')] $*"; }

# --- Aviso a Johan: por el cartero si está prendido, si no directo a Telegram (Jarvis) ---------------------------
# Cartero de avisos (21 dic 2026, bot-wasap/cartero.js): si ~/agentvents/.env tiene CARTERO_URL, el aviso se le entrega
# al cartero (los ✅ van al resumen de la tarde o la mañana; los ⚠️ y ❌ salen ya). Si el cartero no lo recibe, sale
# directo como antes. Uso: avisar "texto" [urgente|resumen|critico] (por defecto urgente).
TELEGRAM_API=${AUTO_TELEGRAM_API:-https://api.telegram.org}
leer_env() { grep -E "^$1=" "$2" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '\r"'"'"' '; }
avisar() {
  local texto=$1 prioridad=${2:-urgente} env="$AGENTVENTS/.env" token chat cartero llave cuerpo resp
  # El último aviso queda también en un archivo: si Telegram falla, el diagnóstico igual lo muestra.
  echo "[$(date '+%F %T')] $texto" > "$STATE/ultimo_aviso.txt"
  [ -f "$env" ] || { log "sin $env: no aviso por Telegram"; return 0; }
  cartero=$(leer_env CARTERO_URL "$env")
  if [ -n "$cartero" ]; then
    llave=$(leer_env CARTERO_TOKEN "$env")
    cuerpo=$(node -e 'process.stdout.write(JSON.stringify({agente:"auto-actualizar",prioridad:process.argv[1],texto:process.argv[2]}))' "$prioridad" "$texto" 2>/dev/null)
    if [ -n "$cuerpo" ]; then
      resp=$(curl -sS -m 10 -H 'Content-Type: application/json' ${llave:+-H "X-Cartero: $llave"} --data-binary "$cuerpo" "${cartero%/}/aviso" 2>&1)
      case "$resp" in *'"ok":true'*) return 0;; esac
    fi
    log "el cartero no recibió el aviso: lo mando directo"
  fi
  token=$(leer_env HERMES_BOT_TOKEN "$env")
  chat=$(leer_env HERMES_CHAT_ID "$env")
  [ -n "$token" ] && [ -n "$chat" ] || { log "sin HERMES_BOT_TOKEN/HERMES_CHAT_ID en $env: no aviso por Telegram"; return 0; }
  resp=$(curl -sS -m 15 -w ' HTTP:%{http_code}' "${TELEGRAM_API}/bot${token}/sendMessage" \
    --data-urlencode "chat_id=${chat}" --data-urlencode "text=$texto" 2>&1)
  case "$resp" in *'"ok":true'*) ;; *) log "no se pudo avisar por Telegram: $(echo "$resp" | tail -c 200)";; esac
}

# Huella (SHA) de la última versión de la rama en GitHub.
huella() { curl -fsS -m 20 -H 'Accept: application/vnd.github.sha' "$GITHUB_API/repos/$OWNER/$1/commits/$BRANCH"; }

# Baja el código de esa huella y lo deja en $WORK/<repo>.
bajar() {
  local repo=$1 sha=$2 dir="$WORK/$1"
  rm -rf "$dir" && mkdir -p "$dir"
  curl -fsSL -m 120 "$CODELOAD/$OWNER/$repo/tar.gz/$sha" | tar -xz -C "$dir" --strip-components=1
}

# Revisa que todos los .js de una carpeta se puedan leer (errores de escritura = no se sube nada).
revisar_js() {
  local bad=0 f
  while IFS= read -r -d '' f; do
    node --check "$f" 2>/dev/null || { log "ERROR de sintaxis en ${f#"$1"/}"; bad=1; }
  done < <(find "$1" -name '*.js' -not -path '*/node_modules/*' -print0)
  return $bad
}

# Copia los archivos del código nuevo sobre una carpeta, guardando antes los que va a reemplazar (para volver atrás).
aplicar() {
  local src=$1 dest=$2 backup=$3 list
  list=$(mktemp)
  (cd "$src" && find . -type f -not -path './.git/*' -not -name '.env*' -not -path './bot-wasap/data/*') > "$list"
  rm -f "$backup"
  (cd "$dest" && tar -czf "$backup" --ignore-failed-read -T "$list" 2>/dev/null) || true
  tar -C "$src" -cf - -T "$list" | tar -C "$dest" -xf -
  rm -f "$list"
}

# Las dependencias de un package.json (dependencies + optionalDependencies), ordenadas: si son iguales, el código nuevo
# corre con los node_modules que ya hay, aunque el package-lock.json sea distinto.
dependencias() { node -e 'try{const p=require(process.argv[1]);const d={...(p.dependencies||{}),...(p.optionalDependencies||{})};process.stdout.write(JSON.stringify(Object.keys(d).sort().map(k=>k+"@"+d[k])))}catch(e){process.stdout.write("ERROR")}' "$1"; }

volver_atras() { local dest=$1 backup=$2; [ -s "$backup" ] && tar -C "$dest" -xzf "$backup"; }

# Los demás bots que usan el MISMO código (~/lion-stack/saas-bot montado en Docker): Bri y los escuchas. Antes no se
# reiniciaban y seguían con la versión vieja en memoria hasta un reinicio a mano (6 dic 2026).
otros_bots() { $SUDO docker ps --format '{{.Names}}' 2>/dev/null | grep -E 'bri-bot|escucha-313|escucha-bri' || true; }
# Bri (8 dic 2026): "docker restart" no aplica variables nuevas de su docker-compose.bri.yml. Si ese archivo cambió, se
# copia y se RECREA el contenedor (misma sesión de WhatsApp: está en una carpeta montada). Antes de recrearlo se le pasan
# las llaves de Telegram de Jarvis (de AGentVents) para que los avisos de "atiende a este cliente" lleguen a Johan.
llaves_telegram_bri() {
  local env="$STACK/.env" av="$AGENTVENTS/.env" k v
  [ -f "$av" ] || return 0
  for k in HERMES_BOT_TOKEN:BRI_TELEGRAM_TOKEN HERMES_CHAT_ID:BRI_TELEGRAM_CHAT; do
    grep -q "^${k#*:}=" "$env" 2>/dev/null && continue
    v=$(grep -E "^${k%%:*}=" "$av" | tail -1 | cut -d= -f2- | tr -d '\r"'"'"' ')
    [ -n "$v" ] && echo "${k#*:}=$v" >> "$env"
  done
  return 0
}
reiniciar_otro() {
  local c=$1 nuevo="$HELADERIA_TREE/deploy/oracle/stack/docker-compose.bri.yml" actual="$STACK/docker-compose.bri.yml"
  if [[ "$c" == *bri-bot* ]] && [ -f "$nuevo" ] && ! cmp -s "$nuevo" "$actual"; then
    llaves_telegram_bri
    cp -f "$nuevo" "$actual"
    $SUDO docker compose -p lion-bri --env-file "$STACK/.env" -f "$actual" up -d --force-recreate >/dev/null 2>&1 && return 0
  fi
  # La escucha del 313 también se recrea si cambió su compose (p. ej. avisos a Telegram), con las llaves de Telegram.
  local n313="$HELADERIA_TREE/deploy/oracle/stack/docker-compose.escucha313.yml" a313="$STACK/docker-compose.escucha313.yml"
  if [[ "$c" == *escucha-313* ]] && [ -f "$n313" ] && ! cmp -s "$n313" "$a313"; then
    llaves_telegram_bri
    cp -f "$n313" "$a313"
    $SUDO docker compose -p lion-escucha313 --env-file "$STACK/.env" -f "$a313" up -d --force-recreate >/dev/null 2>&1 && return 0
  fi
  $SUDO docker restart "$c" >/dev/null 2>&1
}
contenedor_vivo() { [ "$($SUDO docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]; }
heladeria_viva() { [ -n "$($SUDO docker compose -f "$STACK/docker-compose.yml" ps --status running -q heladeria-bot 2>/dev/null)" ]; }
# Estado de una app de PM2: online, stopped, errored… (vacío si no existe).
pm2_estado() { pm2 jlist 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const a=JSON.parse(d).find(x=>x.name===process.argv[1]);process.stdout.write(a?a.pm2_env.status:"")}catch(_){}})' "$1"; }
leo_vivo() { [ "$(pm2_estado bot-finance-telegram)" = online ]; }

# ---------------------------------------------------------------------------------------------------------------------
# 1. saas-bot: heladería (Docker) y Leo (PM2)
# ---------------------------------------------------------------------------------------------------------------------
ESPERA_MIN=${AUTO_ESPERA_MIN:-10}
ESPERA_MAX_MIN=${AUTO_ESPERA_MAX_MIN:-120}

# ¿Hay un pedido abierto con actividad en los últimos ESPERA_MIN minutos? (foto de services/sessionSnapshot.js)
pedido_en_curso() {
  [ -f "$1" ] || return 1
  python3 - "$1" "$ESPERA_MIN" <<'PY' 2>/dev/null
import json, sys, time
try:
    d = json.load(open(sys.argv[1]))
    limite = time.time() * 1000 - int(sys.argv[2]) * 60000
    sys.exit(0 if any((v or {}).get('at', 0) >= limite for v in (d.get('sessions') or {}).values()) else 1)
except Exception:
    sys.exit(1)
PY
}

actualizar_saas_bot() {
  local sha last src msg
  sha=$(huella saas-bot) || { log "saas-bot: no pude consultar GitHub"; return 0; }
  last=$(cat "$STATE/saas-bot" 2>/dev/null || true)
  [ "$sha" = "$last" ] && return 0
  log "saas-bot: versión nueva ${sha:0:7} (antes ${last:0:7})"
  bajar saas-bot "$sha" || { log "saas-bot: no pude bajar el código"; return 0; }
  src="$WORK/saas-bot"

  if ! revisar_js "$src/bot-wasap"; then
    avisar "⚠️ Actualización ${sha:0:7} de los bots NO se subió: tiene errores de escritura. El bot sigue con la versión anterior."
    echo "$sha" > "$STATE/saas-bot"; return 0
  fi
  # El actualizador se actualiza ANTES de cualquier otra revisión: así un arreglo del propio actualizador siempre llega
  # (antes solo se copiaba al final, y si la actualización se saltaba, el arreglo tampoco llegaba nunca).
  if bash -n "$src/deploy/oracle/auto_actualizar.sh" 2>/dev/null; then cp "$src/deploy/oracle/auto_actualizar.sh" "$(dirname "$STATE")/auto_actualizar.sh" 2>/dev/null || true; fi
  if [ -f "$HELADERIA_TREE/bot-wasap/package.json" ] && [ "$(dependencias "$src/bot-wasap/package.json")" != "$(dependencias "$HELADERIA_TREE/bot-wasap/package.json")" ]; then
    avisar "⚠️ La actualización ${sha:0:7} de los bots cambia dependencias (package.json): no se sube sola. Toca instalarla a mano."
    echo "$sha" > "$STATE/saas-bot"; return 0
  fi

  # Nunca reiniciar con un cliente a mitad de pedido (prueba real 30 nov 2026: el reinicio de una actualización le borró
  # el pedido a Johan justo antes de "Confirmado"). Si alguien escribió hace menos de AUTO_ESPERA_MIN minutos con un
  # pedido abierto, se espera a la siguiente vuelta (cada 10 min); después de AUTO_ESPERA_MAX_MIN se actualiza igual
  # (el pedido ya queda guardado y se recupera solo: services/sessionSnapshot.js).
  if [ -d "$HELADERIA_TREE" ] && pedido_en_curso "$HELADERIA_TREE/bot-wasap/data/heladeria-sessions.json"; then
    local desde
    [ -f "$STATE/saas-bot.esperando" ] || date +%s > "$STATE/saas-bot.esperando"
    desde=$(cat "$STATE/saas-bot.esperando")
    if [ $(( $(date +%s) - desde )) -lt $(( ESPERA_MAX_MIN * 60 )) ]; then
      log "saas-bot: ${sha:0:7} espera: hay un cliente armando su pedido"
      return 0
    fi
    log "saas-bot: ${sha:0:7} se aplica tras esperar ${ESPERA_MAX_MIN} min (el pedido abierto queda guardado)"
  fi
  rm -f "$STATE/saas-bot.esperando"

  local cambio_py=0
  if [ -d "$HELADERIA_TREE" ]; then
    (cd "$src" && find . -name '*.py' -not -path './bot-wasap/*' -print0 | xargs -0 -r -I{} cmp -s {} "$HELADERIA_TREE/{}") || cambio_py=1
  fi

  local ok=1 fallas="" otros="" c
  if [ -d "$HELADERIA_TREE" ]; then
    aplicar "$src" "$HELADERIA_TREE" "$STATE/respaldo_heladeria.tgz"
    $SUDO docker compose -f "$STACK/docker-compose.yml" restart heladeria-bot >/dev/null 2>&1
    [ "$cambio_py" = 1 ] && $SUDO docker compose -f "$STACK/docker-compose.yml" restart heladeria-django >/dev/null 2>&1
    otros=$(otros_bots)
    for c in $otros; do reiniciar_otro "$c"; done
  fi
  if [ -d "$LEO_TREE" ]; then
    aplicar "$src" "$LEO_TREE" "$STATE/respaldo_leo.tgz"
    pm2 restart bot-finance-telegram >/dev/null 2>&1 || true
    # El cartero de avisos (21 dic 2026) vive en el mismo árbol: si está prendido, toma el código nuevo.
    [ -n "$(pm2_estado cartero)" ] && { pm2 restart cartero >/dev/null 2>&1 || true; }
  fi
  sleep "$WAIT_HEALTH"

  if [ -d "$HELADERIA_TREE" ] && ! heladeria_viva; then
    ok=0; fallas="heladería"
    volver_atras "$HELADERIA_TREE" "$STATE/respaldo_heladeria.tgz"
    $SUDO docker compose -f "$STACK/docker-compose.yml" restart heladeria-bot >/dev/null 2>&1
  fi
  local caidos=""
  for c in $otros; do contenedor_vivo "$c" || caidos="${caidos:+$caidos, }$c"; done
  if [ -n "$caidos" ]; then
    ok=0; fallas="${fallas:+$fallas y }$caidos"
    # El código es compartido: se vuelve atrás para todos (repetirlo si la heladería ya volvió no hace daño).
    volver_atras "$HELADERIA_TREE" "$STATE/respaldo_heladeria.tgz"
    $SUDO docker compose -f "$STACK/docker-compose.yml" restart heladeria-bot >/dev/null 2>&1
    for c in $otros; do $SUDO docker restart "$c" >/dev/null 2>&1; done
  fi
  if [ -d "$LEO_TREE" ] && [ -n "$(pm2_estado bot-finance-telegram)" ] && ! leo_vivo; then
    ok=0; fallas="${fallas:+$fallas y }Leo"
    volver_atras "$LEO_TREE" "$STATE/respaldo_leo.tgz"
    pm2 restart bot-finance-telegram >/dev/null 2>&1 || true
  fi

  echo "$sha" > "$STATE/saas-bot"
  msg=$(curl -fsS -m 20 "$GITHUB_API/repos/$OWNER/saas-bot/commits/$sha" 2>/dev/null | grep -m1 '"message"' | sed -E 's/.*"message": "([^"\\]*).*/\1/' | cut -c1-140)
  if [ "$ok" = 1 ]; then
    avisar "✅ Bots actualizados solos (${sha:0:7}): ${msg:-sin descripción}. Heladería, Leo${otros:+ y $(echo $otros | wc -w) bots más (Bri/escuchas)} quedaron funcionando." resumen
  else
    avisar "❌ La actualización ${sha:0:7} no arrancó bien en ${fallas}: volví solo a la versión anterior. ${msg:-}"
  fi
  log "saas-bot: listo (ok=$ok)"
}

# ---------------------------------------------------------------------------------------------------------------------
# 2. AGentVents: informes y plan de ventas
# ---------------------------------------------------------------------------------------------------------------------
actualizar_agentvents() {
  local sha last src
  [ -d "$AGENTVENTS" ] || return 0
  sha=$(huella AGentVents) || { log "AGentVents: no pude consultar GitHub"; return 0; }
  last=$(cat "$STATE/agentvents" 2>/dev/null || true)
  [ "$sha" = "$last" ] && return 0
  log "AGentVents: versión nueva ${sha:0:7}"
  bajar AGentVents "$sha" || { log "AGentVents: no pude bajar el código"; return 0; }
  src="$WORK/AGentVents"
  if ! revisar_js "$src"; then
    avisar "⚠️ Actualización ${sha:0:7} de AGentVents NO se subió: tiene errores de escritura."
    echo "$sha" > "$STATE/agentvents"; return 0
  fi
  cp "$AGENTVENTS/.env" "$src/.env"
  [ -d "$AGENTVENTS/data" ] && cp -r "$AGENTVENTS/data" "$src/data"
  tar -czf "$HOME/agentvents_oracle.tgz" -C "$src" .
  if bash "$src/deploy/oracle/instalar_agentvents.sh" > "$STATE/agentvents_ultima.log" 2>&1; then
    avisar "✅ AGentVents actualizado solo (${sha:0:7}). Informes y plan de ventas al día." resumen
  else
    # El instalador deja la versión anterior en ~/agentvents.anterior; si falló antes del cambio, no se tocó nada.
    avisar "❌ AGentVents ${sha:0:7} no se pudo instalar. Revisar ~/lion-stack/auto/estado/agentvents_ultima.log"
  fi
  echo "$sha" > "$STATE/agentvents"
}

# ---------------------------------------------------------------------------------------------------------------------
# 3. Receptor de avisos de AGentVents (ADR-069 de AGentVents): el interruptor está en su repo (deploy/oracle/receptor.conf)
# y su vigilante lo cumple en cada vuelta: instala, pasa o quita el WhatsApp del 313, y si el receptor no contesta,
# devuelve el WhatsApp a la ruta directa. Sus líneas "AVISO:" salen ya y las "RESUMEN:" van al resumen del día.
# ---------------------------------------------------------------------------------------------------------------------
vigilar_receptor() {
  local vigilante="$AGENTVENTS/deploy/oracle/vigilar_receptor.sh" salida linea
  [ -f "$vigilante" ] || return 0
  salida=$(timeout 900 bash "$vigilante" 2>&1) || log "receptor: el vigilante terminó con error"
  printf '%s\n' "$salida" > "$STATE/receptor_ultima.log"
  while IFS= read -r linea; do
    case "$linea" in
      AVISO:*) avisar "⚠️ Receptor:${linea#AVISO:}" ;;
      RESUMEN:*) avisar "✅ Receptor:${linea#RESUMEN:}" resumen ;;
    esac
  done <<< "$salida"
}

actualizar_saas_bot
actualizar_agentvents
vigilar_receptor
rm -rf "$WORK"
