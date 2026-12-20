# Escucha y estados por Evolution API (dic 2026)

## En fácil

El **escucha** es el programa que lee los chats de un WhatsApp (sin contestar nunca) para llenar el CRM de Lion
Platform. Antes usaba Chrome + whatsapp-web.js en el PC de Johan y se caía o no vinculaba.

Ahora puede usar **Evolution API**, que ya corre en Oracle (contenedor `lion-evolution`, puerto 8090, solo para el
mismo servidor). Evolution mantiene vinculado el WhatsApp. Cada mensaje que entra o sale, Evolution le "toca la puerta"
al escucha (webhook) y el escucha lo anota. Lion Platform le pregunta al escucha igual que siempre: no nota el cambio.

El mismo proceso puede subir **estados** (3 al día, a horas al azar) del mismo WhatsApp.

```
Celular (313) ──vinculado──> Evolution (instancia johan313) ──aviso──> lion-escucha-evolution.js (puerto 8099)
                                    ^                                          │
                                    └──── estado (lista de invitados) ─────────┤
                                                                               └──> Lion Platform (/status, /leads, /messages)
```

## Términos (para recordarlos)

| Término | Qué es | Truco |
|---|---|---|
| Instancia | Un WhatsApp vinculado dentro de Evolution (`bri302`, `johan313`) | "Una línea telefónica dentro de la central" |
| Webhook | Evolution llama al escucha cuando pasa algo | "Te toco la puerta, no tienes que asomarte" |
| `statusJidList` | Lista de invitados del estado | "La lista la escribe el bot, no Evolution" |
| `@lid` | Número oculto que usa WhatsApp; el real viene en `remoteJidAlt` | "lid = lado oculto; el número de verdad viene en el alt" |

## Archivos

| Archivo | Qué hace |
|---|---|
| `lion-escucha-evolution.js` | El proceso: recibe el webhook, anota historial cifrado + leads, control-plane, estados opcionales |
| `lion-readonly-evolution-map.js` | Traduce el paquete de Evolution (texto, fotos, `@lid`, leído) |
| `lion-readonly-server.js` | Control-plane compartido por los dos motores (`/send` siempre 403) |
| `services/evolutionClient.js` | Cliente HTTP de Evolution: conexión, contactos, `sendStatus` con lista propia |
| `services/whatsappStatusPoster.js` | Planificador de estados; `evolutionStatusSender()` lo conecta a Evolution |
| `test_escucha_evolution.js` | 24 pruebas sin WhatsApp ni Evolution reales |

## Por qué la lista de invitados la arma el bot

Prueba real del 5 dic 2026 (302 de Bri):

1. `allContacts: true` → respuesta vacía, el estado solo lo veía el 302.
2. Lista con 1 número (el 313) → el 313 sí lo vio.
3. Lista armada por el bot: 1.440 personas (de 2.739 contactos: 12 grupos y 1.287 `@lid` fuera) → publicado en 96 s.

WhatsApp solo muestra el estado a quien **también** tiene guardado el número; eso no se puede forzar.

## Variables (solo en el servidor, nunca en el repo)

```
LION_READONLY_STATUS_PORT=8099
LION_READONLY_STATUS_TOKEN=...        # Lion Platform lo usa para preguntar
LION_READONLY_WEBHOOK_TOKEN=...       # va en la URL del webhook: /evolution/<clave>
LION_READONLY_ENCRYPTION_KEY=...      # historial cifrado (si se pierde, lo guardado no se lee)
LION_READONLY_BOT_NAME=Service Store VIP (solo lectura)
EVOLUTION_URL=http://127.0.0.1:8090
EVOLUTION_APIKEY=...
EVOLUTION_INSTANCE=johan313
STATUS_ENABLED=0                      # 1 = 3 estados al día (06:00-06:30, 12:00-13:00, 18:00-18:30)
STATUS_KEY=service_store_vip          # fotos en data/estados/service_store_vip/pendientes
```

## Webhook de la instancia en Evolution

```
POST /webhook/set/johan313
{ "webhook": { "enabled": true, "url": "http://127.0.0.1:8099/evolution/<LION_READONLY_WEBHOOK_TOKEN>",
  "byEvents": false, "base64": false, "events": ["MESSAGES_UPSERT", "MESSAGES_UPDATE"] } }
```

La instancia se crea con `readMessages:false` (no marca como leído), `alwaysOnline:false` (el celular sigue recibiendo
notificaciones) y `groupsIgnore:true`.

## Pendientes conocidos

- Los 1.287 contactos `@lid` no reciben estados todavía (falta probar si Evolution acepta `@lid` en la lista).
- Evolution usó ~315 MB de 512 MB publicando a 1.440 contactos: vigilar con dos instancias.

## Agente de prospectos (apagado por defecto)

Desde el 20 dic 2026 la escucha del 313 puede llevar dentro el agente de prospectos (`services/agenteProspectos.js`):
con `PROSPECTOS_AGENTE=1` contesta solo conversaciones nuevas de gente que viene por el agente de WhatsApp. Apagado,
la escucha sigue siendo de solo lectura. Ver `docs/AGENTE_PROSPECTOS.md`.
