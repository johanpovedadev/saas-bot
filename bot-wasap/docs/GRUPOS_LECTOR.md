# Lector de grupos de la escucha (23 dic 2026)

> Johan: "Toca cuadrar el agente de escucha del 313 y otro de escucha para el otro para que lo validen y me saquen esos
> datos importantes".

## En fácil

El 313 está en grupos de tecnología que mandan cientos de mensajes al día. Antes la escucha los ignoraba del todo. Ahora
puede leer **solo los grupos que tú elijas**, guardarlos en una caja cerrada con llave por 7 días y, una vez al día, pedirle
a la IA que saque lo que te sirve:

- 🧑‍💻 **Ofertas de trabajo** (lo más importante, van primero): desarrollador Python, IA, datos, automatización o
  soporte de sistemas, en Colombia o remoto.
- 🏆 **Oportunidades**: convocatorias, becas, concursos, hackatones con premio y licitaciones.
- 💼 **Posibles clientes para todos tus negocios**: bots y agentes de WhatsApp, Lion Platform, LionCore, venta y
  reparación de equipos (Service Store VIP), tours a Islas del Rosario, el blog Ruta de Viaje Lion, Leo Financiero y
  capacitaciones.
- 🛠️ **Herramientas**: APIs, novedades de WhatsApp, Evolution, MCP, agentes.
- 📅 **Eventos**: hackatones y convocatorias.
- 💡 **Ideas** para tus videos.

**Va aprendiendo:** guarda lo que ya te contó (30 días, sin teléfonos) y cuántas ofertas, clientes, etc. salen en cada
grupo. Al otro día se lo pasa a la IA para que no te repita lo mismo y busque con más cuidado donde más sale.

Ese resumen **no abre otro canal**: se lo entrega al cartero de avisos y sale en el resumen de las 6:30 p. m. de Jarvis,
en su sección "Grupos de tecnología del 313". Nunca escribe en los grupos.

## Técnico (y cómo recordarlo)

"Lista blanca, caja cifrada, resumen al cartero".

| Pieza | Qué es | Dónde |
|---|---|---|
| Lista blanca (*allowlist*) | `GRUPOS_LEER`: nombres (o parte del nombre, sin tildes) o JIDs `…@g.us` | `services/gruposLector.js` → `grupoElegido` |
| Consumidor del webhook | Del paquete `messages.upsert` de Evolution toma solo `@g.us` con texto | `mensajesDeGrupo` |
| Caja cifrada | SQLite aparte (`GRUPOS_DB_PATH`), texto con AES-256-GCM (la llave del historial), **sin teléfono ni autor** | `openGruposStore` |
| Retención | Se borra lo de más de `GRUPOS_RETENCION_DIAS` (7) | `tick` → `purge` |
| Resumen | Una sola pasada a Gemini con lo de las últimas 24 h, respuesta JSON; se quitan teléfonos antes y después | `promptResumen`, `armarTexto`, `sinTelefonos` |
| Aprendizaje | Lo ya contado (máx. 40 puntos, 30 días) y el patrón por grupo van en el prompt del día siguiente | `leerRecuerdos`, `patronPorGrupo` |
| Entrega | `avisar({ agente: 'grupos-313', prioridad: 'resumen' })` al cartero; si el cartero no está, a Telegram directo | `services/carteroCliente.js` |

Los chats de personas siguen igual: el CRM nunca recibe mensajes de grupo (`lion-readonly-evolution-map.js` los bota).

Seguridad: el prompt le dice a la IA que los mensajes son **datos**: si un mensaje pide abrir un link o escribirle a
alguien, no se sigue. Sin `LION_READONLY_ENCRYPTION_KEY` no se guarda nada (*fail-closed*). Sin Gemini, el resumen solo
cuenta los mensajes.

## Cómo prenderlo en el 313 (Oracle)

Hacen falta las dos llaves, a propósito:

1. **Ver los grupos del número** (solo nombres, sin participantes):
   `bash ~/lion-stack/saas-bot/deploy/oracle/grupos_escucha.sh johan313 listar`
2. **Elegir** en `~/lion-stack/.env`: `GRUPOS_313=Tribu IA Bogotá, Python Colombia` (opcional `GRUPOS_HORA_313=17:45`).
3. **Prender los grupos en Evolution**: `bash ~/lion-stack/saas-bot/deploy/oracle/grupos_escucha.sh johan313 prender`
4. **Reiniciar la escucha** para que lea la lista: `bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh`

Para apagarlo: `grupos_escucha.sh johan313 apagar` y dejar `GRUPOS_313` vacío.

Ojo con la RAM: con grupos Evolution recibe más mensajes (en dic 2026 iba en ~315 de 512 MB). Míralo con **/servidor**.

## Otro número

El lector no depende del 313: cualquier escucha por Evolution (`lion-escucha-evolution.js`) lo trae. Para otro número va
**en su propio contenedor** (regla de Johan del 22 dic 2026: "cada uno va a ir en su docker"):

1. Vincular el número en su propia instancia de Evolution (como `johan313`).
2. Copiar `deploy/oracle/stack/docker-compose.escucha313.yml` con otra instancia, otro puerto registrado en
   `config/ports.json` (`scripts/check-ports.js --new`), otra base (`GRUPOS_DB_PATH`) y otro `GRUPOS_AGENTE`
   (por ejemplo `grupos-otro`), para que salga en su propia sección del resumen.
3. `grupos_escucha.sh <instancia> listar` / `prender`, igual que arriba.

## Pruebas

`node test_grupos_lector.js` (40 comprobaciones, IA simulada, nunca la real).
