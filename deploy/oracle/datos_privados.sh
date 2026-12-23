#!/usr/bin/env bash
# Saca del JSON público los números de cada negocio y los deja en <negocio>.private.json, solo en el servidor
# (Johan, 23 dic 2026: el repo es público). Hay que correrlo ANTES de que llegue a develop el cambio que deja esos
# campos vacíos en git; después ya no hace nada (idempotente).
#
#   bash ~/lion-stack/saas-bot/deploy/oracle/datos_privados.sh
#
# En fácil: copia los números de la dueña, de pedidos y de avisos a un archivo aparte que nunca va a GitHub, y deja
# ese archivo y el .env del bot con permiso 600 (solo los lee el usuario del servidor).
# Técnico: por cada árbol (Docker y PM2) toma las claves de la lista CLAVES de config/businesses/<negocio>.json y las
# mezcla en <negocio>.private.json sin pisar lo que ya tenga. auto_actualizar.sh no borra archivos que no vienen del
# repo, así que el .private.json sobrevive a las actualizaciones. Nunca imprime un número.
set -euo pipefail
ARBOLES=("$HOME/lion-stack/saas-bot" "$HOME/saas-bot")
# Negocio -> claves con números reales que salen del JSON público (las mismas que quedaron vacías en git).
CLAVES='{"heladeria": ["business_admin_jids", "orders_admin_jids", "safety_net_admin_jids"],
         "mascotas": ["business_admin_jids", "system_admin_jids"],
         "pilates_clientas": ["business_admin_jids"]}'

# Los bots de Docker (Bri, escuchas) leen estos archivos desde su contenedor: con 600 solo si corren como root o como
# el dueño de la carpeta; si no, 644 para no dejarlos sin los números de la dueña.
C=$(sudo docker ps --format '{{.Names}}' | grep -m1 bri-bot || true)
U=$( [ -n "$C" ] && sudo docker exec "$C" id -u 2>/dev/null || echo "?")
DUENO=$(stat -c %u "$HOME/lion-stack/saas-bot")
if [ "$U" = "0" ] || [ "$U" = "$DUENO" ]; then PERM_DOCKER=600; else PERM_DOCKER=644; fi
echo "== el contenedor de Bri corre como uid $U: permisos de sus archivos privados $PERM_DOCKER"

for arbol in "${ARBOLES[@]}"; do
  dir="$arbol/bot-wasap/config/businesses"
  [ -d "$dir" ] || { echo "== $arbol: no existe, sigo"; continue; }
  echo "== $arbol"
  CLAVES="$CLAVES" DIR="$dir" python3 - <<'PY'
import json, os
claves = json.loads(os.environ['CLAVES']); d = os.environ['DIR']
for negocio, lista in claves.items():
    pub = os.path.join(d, negocio + '.json'); priv = os.path.join(d, negocio + '.private.json')
    if not os.path.exists(pub):
        continue
    datos = json.load(open(pub, encoding='utf-8'))
    actual = json.load(open(priv, encoding='utf-8')) if os.path.exists(priv) else {}
    nuevas = {k: datos[k] for k in lista if datos.get(k) and k not in actual}
    if nuevas:
        actual.update(nuevas)
        with open(priv, 'w', encoding='utf-8') as f:
            json.dump(actual, f, ensure_ascii=False, indent=2); f.write('\n')
    resumen = ', '.join(f"{k}={len(v) if isinstance(v, list) else 1}" for k, v in actual.items()) or 'vacío'
    print(f"   {negocio}.private.json: {resumen}" + (" (recién copiado)" if nuevas else ""))
PY
  perm=600; [ "$arbol" = "$HOME/lion-stack/saas-bot" ] && perm=$PERM_DOCKER
  chmod "$perm" "$dir"/*.private.json 2>/dev/null || true
  if [ -f "$arbol/bot-wasap/.env" ]; then chmod "$perm" "$arbol/bot-wasap/.env"; echo "   bot-wasap/.env -> $perm"; fi
done

# La llave de Google de Bri la lee su contenedor: 600 solo si el contenedor corre como root o como el dueño del archivo.
LLAVE="$HOME/lion-stack/saas-bot/lion_calendario.json"
if [ -f "$LLAVE" ]; then
  if [ "$PERM_DOCKER" = "600" ] && [ "$(stat -c %u "$LLAVE")" = "$DUENO" ]; then
    chmod 600 "$LLAVE"; echo "== lion_calendario.json -> 600"
  else
    echo "== lion_calendario.json sin cambiar (el contenedor no podría leerlo con 600)"
  fi
fi
echo LISTO_DATOS_PRIVADOS
