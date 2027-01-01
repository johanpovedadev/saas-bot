#!/usr/bin/env bash
# lion-ctl: las "manos" de Jarvis en el servidor de Oracle (dic 2026).
#
# En fácil: Jarvis (Hermes, el bot de Telegram de Johan) entra por SSH y SOLO puede pedir lo que está en esta lista.
# Nada de comandos libres: si la orden no está aquí, se rechaza. Nunca imprime tokens ni claves.
#
#   lion-ctl.sh estado                          -> JSON: contenedores, Leo (PM2), WhatsApp de Evolution, RAM y disco
#   lion-ctl.sh reiniciar <servicio>            -> reinicia UN servicio de la lista
#   lion-ctl.sh logs <servicio> [lineas<=80]    -> últimas líneas del registro, sin secretos
#   lion-ctl.sh vincular <instancia> qr         -> JSON con el QR (png en base64) de un WhatsApp de Evolution
#   lion-ctl.sh vincular <instancia> codigo <n> -> JSON con el código de 8 letras para el número n
#   lion-ctl.sh actualizar                      -> corre YA el actualizador (solo baja lo que pasó las pruebas de GitHub)
#   lion-ctl.sh resumen                         -> JSON del día (parte diario): chats por bot, si su WhatsApp está
#                                                  conectado, frenos, estados y costo de IA
#   lion-ctl.sh publicaciones [lista|publicar <archivo> [redes]|descartar <archivo>] -> bandeja de AgentVents
#   lion-ctl.sh competencia                     -> prueba de competencia en YouTube (a pedido, no programada)
#   lion-ctl.sh reels                           -> JSON de los reels de prueba de hoy según la agenda de AgentVents:
#                                                  qué tocaba, qué salió (id de Instagram), qué espera y por qué se
#                                                  escogió (1 ene 2027). Solo lectura.
#   lion-ctl.sh turno-parte                     -> JSON {"turno":true} SOLO la primera vez del día: si hay dos Jarvis
#                                                  prendidos (PC y Oracle), solo uno manda el parte automático
#
# Servicios: heladeria, django, bri, escucha-bri, escucha-313, evolution, lion-api, caddy, postgres, leo.
# Técnico: "lista blanca" (allowlist). Para recordarlo: como el portero de una fiesta, solo entra quien está en la lista.
set -uo pipefail
STACK="$HOME/lion-stack"
EVO=http://127.0.0.1:8090

contenedor() {  # nombre corto -> patrón del contenedor
  case "$1" in
    heladeria) echo 'heladeria-bot' ;;
    django) echo 'heladeria-django' ;;
    bri) echo 'bri-bot' ;;
    escucha-bri) echo 'escucha-bri' ;;
    escucha-313) echo 'escucha-313' ;;
    evolution) echo '^lion-evolution$' ;;
    lion-api) echo 'lion-api' ;;
    caddy) echo 'caddy' ;;
    postgres) echo 'postgres' ;;
    *) return 1 ;;
  esac
}

nombre_real() { sudo docker ps -a --format '{{.Names}}' | grep -E "$(contenedor "$1")" | head -1; }
evo_key() { sudo grep -h '^AUTHENTICATION_API_KEY=' "$STACK/.env.evolution" 2>/dev/null | cut -d= -f2-; }
sin_secretos() { grep -viE 'token|apikey|api_key|password|secret|clave|authorization|bearer'; }
falla() { echo "{\"ok\":false,\"error\":\"$1\"}"; exit 1; }

cmd_estado() {
  local K; K="$(evo_key)"
  local CONT EVOJ PM2J
  CONT="$(sudo docker ps -a --format '{{json .}}' 2>/dev/null)"
  CONT_INFO="$(sudo docker inspect --format '{{.Name}}|{{.RestartCount}}|{{.State.Status}}|{{.State.StartedAt}}' $(sudo docker ps -aq) 2>/dev/null)"
  EVOJ="$( [ -n "$K" ] && curl -s -m 10 -H "apikey: $K" "$EVO/instance/fetchInstances" || echo '[]')"
  PM2J="$(pm2 jlist 2>/dev/null || echo '[]')"
  STATS="$(sudo docker stats --no-stream --format '{{.Name}}|{{.MemUsage}}|{{.MemPerc}}|{{.CPUPerc}}' 2>/dev/null)"
  V_SAAS="$(cut -c1-7 "$STACK/auto/estado/saas-bot" 2>/dev/null)"; V_AV="$(cut -c1-7 "$STACK/auto/estado/agentvents" 2>/dev/null)"
  AVISO="$( { sin_secretos < "$STACK/auto/estado/ultimo_aviso.txt"; } 2>/dev/null | head -c 300)"
  ESPERA="$( [ -f "$STACK/auto/estado/saas-bot.esperando" ] && echo 1 || echo 0)"
  V_SAAS="$V_SAAS" V_AV="$V_AV" AVISO="$AVISO" ESPERA="$ESPERA" \
  CONT_INFO="$CONT_INFO" EVOJ="$EVOJ" PM2J="$PM2J" STATS="$STATS" python3 - <<'PY'
import json, os, shutil
def j(s, d):
    try: return json.loads(s)
    except Exception: return d
cont = []
info = {}
for line in os.environ.get("CONT_INFO", "").splitlines():
    p = line.split("|")
    if len(p) == 4: info[p[0].lstrip("/")] = {"reinicios": int(p[1] or 0), "estado": p[2], "desde": p[3][:19]}
stats = {}
for line in os.environ.get("STATS", "").splitlines():
    p = line.split("|")
    if len(p) == 4: stats[p[0]] = {"ram": p[1], "ram_pct": p[2], "cpu": p[3]}
for n, i in sorted(info.items()):
    cont.append({"nombre": n, **i, **stats.get(n, {})})
evo = []
evoj = j(os.environ.get("EVOJ", "[]"), [])
for x in evoj if isinstance(evoj, list) else []:
    evo.append({"instancia": x.get("name") or x.get("instanceName"), "estado": x.get("connectionStatus"),
                "numero": str(x.get("ownerJid") or "").split("@")[0][-4:]})
# Las tareas con horario (cron, como AgentVents) quedan "stopped" entre corridas: eso es normal.
pm2 = [{"nombre": a.get("name"), "estado": (a.get("pm2_env") or {}).get("status"),
        "reinicios": (a.get("pm2_env") or {}).get("restart_time", 0),
        "horario": (a.get("pm2_env") or {}).get("cron_restart") or None,
        "salida": (a.get("pm2_env") or {}).get("exit_code")} for a in j(os.environ.get("PM2J", "[]"), [])]
mem = {}
with open("/proc/meminfo") as f:
    for l in f:
        k, v = l.split(":"); mem[k] = int(v.split()[0])
total, disp = mem.get("MemTotal", 1), mem.get("MemAvailable", 0)
du = shutil.disk_usage("/")
print(json.dumps({"ok": True, "contenedores": cont, "pm2": pm2, "whatsapp": evo,
                  "ram_pct": round(100 * (total - disp) / total), "disco_pct": round(100 * du.used / du.total),
                  "version": {"saas_bot": os.environ.get("V_SAAS") or None, "agentvents": os.environ.get("V_AV") or None,
                              "esperando_pedido": os.environ.get("ESPERA") == "1"},
                  "ultimo_aviso": os.environ.get("AVISO") or None}, ensure_ascii=False))
PY
}

cmd_reiniciar() {
  local s="${1:-}"
  if [ "$s" = leo ]; then pm2 restart bot-finance-telegram >/dev/null 2>&1 && echo '{"ok":true,"servicio":"leo"}' || falla "no se pudo reiniciar leo"; return; fi
  contenedor "$s" >/dev/null || falla "servicio no permitido"
  local n; n="$(nombre_real "$s")"; [ -n "$n" ] || falla "no encontré el contenedor de $s"
  sudo docker restart "$n" >/dev/null 2>&1 || falla "docker no pudo reiniciar $s"
  echo "{\"ok\":true,\"servicio\":\"$s\",\"contenedor\":\"$n\"}"
}

cmd_logs() {
  local s="${1:-}" lines="${2:-30}"
  [[ "$lines" =~ ^[0-9]+$ ]] || lines=30; [ "$lines" -gt 80 ] && lines=80
  if [ "$s" = leo ]; then pm2 logs bot-finance-telegram --lines "$lines" --nostream 2>&1 | sin_secretos | tail -n "$lines"; return; fi
  contenedor "$s" >/dev/null || falla "servicio no permitido"
  local n; n="$(nombre_real "$s")"; [ -n "$n" ] || falla "no encontré el contenedor de $s"
  sudo docker logs --tail "$lines" "$n" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | sin_secretos | cut -c1-300
}

cmd_vincular() {
  local inst="${1:-}" modo="${2:-qr}" num="${3:-}" K; K="$(evo_key)"
  [[ "$inst" =~ ^[a-z0-9_-]{2,30}$ ]] || falla "instancia inválida"
  [ -n "$K" ] || falla "Evolution sin clave"
  local st; st="$(curl -s -m 10 -H "apikey: $K" "$EVO/instance/connectionState/$inst")"
  echo "$st" | grep -q '"state"' || falla "esa instancia no existe en Evolution"
  if echo "$st" | grep -q '"open"'; then echo "{\"ok\":true,\"instancia\":\"$inst\",\"estado\":\"open\"}"; return; fi
  local url="$EVO/instance/connect/$inst"
  if [ "$modo" = codigo ]; then
    num="$(echo "$num" | tr -cd '0-9')"; [ ${#num} -eq 10 ] && num="57$num"
    [ ${#num} -ge 11 ] || falla "número inválido"
    url="$url?number=$num"
  fi
  curl -s -m 30 -H "apikey: $K" "$url" | INST="$inst" python3 -c '
import json, os, sys
try: d = json.load(sys.stdin)
except Exception: d = {}
b64 = str(d.get("base64") or "")
if b64.startswith("data:"): b64 = b64.split(",", 1)[1]
print(json.dumps({"ok": bool(b64 or d.get("pairingCode")), "instancia": os.environ["INST"], "estado": "esperando",
                  "qr_png_base64": b64 or None, "codigo": d.get("pairingCode")}))'
}

cmd_actualizar() {
  local A="$STACK/auto/auto_actualizar.sh"
  [ -f "$A" ] || A="$STACK/saas-bot/deploy/oracle/auto_actualizar.sh"
  bash "$A" 2>&1 | sin_secretos | tail -n 12
  echo "--- último aviso: $( { sin_secretos < "$STACK/auto/estado/ultimo_aviso.txt"; } 2>/dev/null | head -c 300)"
}

# Parte diario: actividad de las últimas 24 h. Los tokens de cada bot se leen de Lion Platform y nunca se imprimen.
cmd_resumen() {
  local PG BOTS="" LEADS="" STATUS="" LOGS="" name url token body c
  PG="$(sudo docker ps --format '{{.Names}}' | grep -E 'postgres' | head -1)"
  [ -n "$PG" ] && BOTS="$(sudo docker exec -i "$PG" psql -U postgres -d lionplatform -tA -F '|' -c \
    "select b.name, b.control_plane_url, coalesce(b.control_plane_token,'') from bots b where coalesce(b.control_plane_url,'') <> ''" 2>/dev/null)"
  while IFS='|' read -r name url token; do
    [ -n "$url" ] || continue
    body="$(curl -s -m 10 -H "Authorization: Bearer $token" "$url/leads" 2>/dev/null | tr -d '\n')"
    LEADS+="$name"$'\t'"$body"$'\n'
    # Si el WhatsApp PROPIO del bot está conectado (1 ene 2027). Cada bot tiene su sesión: el agente de Bri no usa
    # la instancia bri302 de Evolution, así que su conexión se pregunta aquí y no en Evolution.
    body="$(curl -s -m 10 -H "Authorization: Bearer $token" "$url/status" 2>/dev/null | tr -d '\n')"
    STATUS+="$name"$'\t'"$body"$'\n'
  done <<< "$BOTS"
  for c in $(sudo docker ps --format '{{.Names}}' | grep -E 'bot|escucha'); do
    LOGS+="$c"$'\t'"$(sudo docker logs --since 24h "$c" 2>&1 | grep -cE '\[freno-bots\].*silenciado|PAUSA GENERAL')"$'\t'"$(sudo docker logs --since 24h "$c" 2>&1 | grep -c '\[estados\] publicado')"$'\n'
  done
  LEADS="$LEADS" STATUS="$STATUS" LOGS="$LOGS" IA_DIRS="$STACK/saas-bot/bot-wasap/logs:$HOME/saas-bot/bot-wasap/logs" \
    python3 "$(dirname "$0")/lion-ctl-resumen.py"
}

# Bandeja de publicaciones y prueba de competencia de AgentVents (dic 2026). Solo nombres de archivo simples.
AV="$HOME/agentvents"
archivo_ok() { [[ "$1" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]{0,120}$ ]] && [[ "$1" != *..* ]]; }
cmd_publicaciones() {
  local orden="${1:-lista}" archivo="${2:-}" redes="${3:-}"
  case "$orden" in
    lista) (cd "$AV" && node scripts/publicar.js lista) ;;
    publicar|descartar)
      archivo_ok "$archivo" || falla "nombre de archivo inválido"
      if [ -n "$redes" ]; then [[ "$redes" =~ ^(instagram|facebook|linkedin)(,(instagram|facebook|linkedin))*$ ]] || falla "redes inválidas"; fi
      (cd "$AV" && node scripts/publicar.js "$orden" "$archivo" ${redes:+"$redes"}) ;;
    *) falla "orden no permitida" ;;
  esac
}
cmd_competencia() { (cd "$AV" && timeout 300 node scripts/competencia.js); }
# Reels de prueba de hoy (1 ene 2027): lee la libreta de la agenda de AgentVents; no escribe ni publica nada.
cmd_reels() { python3 "$(dirname "$0")/lion-ctl-reels.py" "$AV"; }

# Parte del día una sola vez (20 dic 2026: llegó dos veces). En fácil: el primer Jarvis que llega toma la ficha del día;
# el segundo ve que ya no hay ficha y no lo manda. Técnico: "mkdir" es atómico (exclusión mutua entre procesos).
cmd_turno_parte() {
  local dir="$STACK/auto/estado" dia
  dia="$(TZ=America/Bogota date +%F)"
  mkdir -p "$dir"
  find "$dir" -maxdepth 1 -name 'parte-enviado-*' -mtime +7 -exec rm -rf {} + 2>/dev/null
  if mkdir "$dir/parte-enviado-$dia" 2>/dev/null; then
    echo "{\"ok\":true,\"turno\":true,\"dia\":\"$dia\"}"
  else
    echo "{\"ok\":true,\"turno\":false,\"dia\":\"$dia\"}"
  fi
}

case "${1:-}" in
  estado) cmd_estado ;;
  publicaciones) cmd_publicaciones "${2:-lista}" "${3:-}" "${4:-}" ;;
  competencia) cmd_competencia ;;
  reels) cmd_reels ;;
  actualizar) cmd_actualizar ;;
  resumen) cmd_resumen ;;
  turno-parte) cmd_turno_parte ;;
  reiniciar) cmd_reiniciar "${2:-}" ;;
  logs) cmd_logs "${2:-}" "${3:-30}" ;;
  vincular) cmd_vincular "${2:-}" "${3:-qr}" "${4:-}" ;;
  *) falla "orden no permitida" ;;
esac
