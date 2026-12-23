#!/usr/bin/env bash
# LECTOR DE GRUPOS de una escucha por Evolution (23 dic 2026, bot-wasap/services/gruposLector.js).
#   bash ~/lion-stack/saas-bot/deploy/oracle/grupos_escucha.sh johan313 listar    -> nombres de los grupos del número
#   bash ~/lion-stack/saas-bot/deploy/oracle/grupos_escucha.sh johan313 prender   -> Evolution deja de ignorar grupos
#   bash ~/lion-stack/saas-bot/deploy/oracle/grupos_escucha.sh johan313 apagar    -> vuelve a ignorarlos (como antes)
#
# En fácil: la escucha solo GUARDA los grupos que estén en GRUPOS_313 (en ~/lion-stack/.env), y Evolution solo le avisa
# de grupos si se prende aquí. Los dos pasos hacen falta; cualquiera de los dos apagado = no se guarda nada de grupos.
# Nunca escribe en los grupos. "listar" muestra solo nombre e identificador: ni participantes ni teléfonos.
# Ojo: con grupos prendidos Evolution usa algo más de RAM (dic 2026 iba en ~315 de 512 MB). Míralo con /servidor.
set -euo pipefail
INST="${1:-}"
ACCION="${2:-listar}"
EVO=http://127.0.0.1:8090
STACK="$HOME/lion-stack"
[ -n "$INST" ] || { echo "Uso: grupos_escucha.sh <instancia> listar|prender|apagar"; exit 64; }
K="$(sudo grep -h '^AUTHENTICATION_API_KEY=' "$STACK/.env.evolution" | cut -d= -f2-)"
[ -n "$K" ] || { echo "No encontré la clave de Evolution (~/lion-stack/.env.evolution)"; exit 78; }

case "$ACCION" in
  listar)
    curl -s -m 60 -H "apikey: $K" "$EVO/group/fetchAllGroups/$INST?getParticipants=false" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("Evolution no devolvió la lista de grupos"); sys.exit(69)
gs = d if isinstance(d, list) else d.get("groups", [])
for g in sorted(gs, key=lambda g: str(g.get("subject", "")).lower()):
    nombre = g.get("subject") or "(sin nombre)"
    print(nombre + "  ->  " + str(g.get("id")))
print("\n" + str(len(gs)) + " grupos. Copia los nombres que quieras en GRUPOS_313 (separados por coma) en ~/lion-stack/.env")
'
    ;;
  prender|apagar)
    [ "$ACCION" = prender ] && IGN=false || IGN=true
    ACTUAL="$(curl -s -m 15 -H "apikey: $K" "$EVO/settings/find/$INST")"
    BODY="$(printf '%s' "$ACTUAL" | IGN="$IGN" python3 -c '
import json, os, sys
d = json.load(sys.stdin) or {}
keys = ["rejectCall", "msgCall", "groupsIgnore", "alwaysOnline", "readMessages", "readStatus", "syncFullHistory"]
s = {k: d.get(k) for k in keys if d.get(k) is not None}
s.setdefault("rejectCall", False); s.setdefault("alwaysOnline", False); s.setdefault("readMessages", False)
s.setdefault("readStatus", False); s.setdefault("syncFullHistory", False)
s["groupsIgnore"] = os.environ["IGN"] == "true"
print(json.dumps(s))
')"
    curl -s -m 15 -X POST -H "apikey: $K" -H 'Content-Type: application/json' "$EVO/settings/set/$INST" -d "$BODY" \
      | grep -o '"groupsIgnore":[a-z]*' || echo "Evolution no confirmó el cambio"
    echo "Listo: $INST $( [ "$IGN" = false ] && echo 'ya avisa de grupos' || echo 'vuelve a ignorar grupos')."
    ;;
  *) echo "Acción desconocida: $ACCION (usa listar, prender o apagar)"; exit 64 ;;
esac
