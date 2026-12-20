# Bot que contesta sobre Evolution API, sin Chrome (20 dic 2026)

## En fácil

Hoy cada bot abre su propio Chrome con WhatsApp Web. Eso pesa: el de Bri Pilates usa unos 743 MB y el de Mundo
Helados unos 600 MB, casi todo por el Chrome.

Evolution API ya corre en Oracle y puede tener varios WhatsApp vinculados a la vez (uno por "instancia"). Con este
cambio, un bot puede contestar **por Evolution**: el flujo del negocio es el mismo, solo cambia por dónde salen y
entran los mensajes. Y el mismo proceso también puede subir los **estados**, así no hacen falta dos procesos ni dos
instancias para el mismo número.

```
Cliente escribe ──> Evolution (instancia del negocio) ──aviso (webhook)──> bot: puerto LION_STATUS_PORT /evolution/<clave>
                                ^                                              │
                                └──────── respuesta / estado (HTTP) ───────────┘
```

**Nada cambia para los bots que ya corren.** Un negocio solo pasa a Evolution si su `.env.<negocio>` dice
`WA_TRANSPORT=evolution`. Sin esa línea, sigue con whatsapp-web.js y Chrome como siempre (Bri y Mundo Helados).

## Términos (para recordarlos)

| Término | Qué es | Truco |
|---|---|---|
| Transporte | La capa que lleva y trae los mensajes (Chrome o Evolution) | "El motor cambia, el conductor (el flujo) es el mismo" |
| Adaptador | El archivo que se hace pasar por whatsapp-web.js para que el flujo no note el cambio | "Un enchufe de viaje: el aparato es el mismo, cambia la pared" |
| Webhook | Evolution le avisa al bot cuando llega un mensaje | "Te toco la puerta, no tienes que asomarte" |
| Instancia | Un WhatsApp vinculado dentro de Evolution | "Una línea telefónica dentro de la central" |
| `@lid` | Número oculto de WhatsApp; el real viene en `remoteJidAlt` | "lid = lado oculto; el real viene en el alt" |

## Archivos

| Archivo | Qué hace |
|---|---|
| `utils/waTransport.js` | Lee `WA_TRANSPORT` y decide el motor. Por defecto: whatsapp-web.js |
| `index.js` | Al arrancar, si el motor es Evolution pasa a `index-evolution.js` **antes** de cargar Chrome |
| `index-evolution.js` | El bot sobre Evolution: flujo, avisos, informe, estados, servidor de estado |
| `services/evolutionAdapter.js` | El adaptador: traduce avisos de Evolution a mensajes y `sendMessage` a llamadas HTTP |
| `services/evolutionWebhook.js` | La puerta del webhook (`/evolution/<clave>`), en el mismo puerto del bot |
| `services/evolutionClient.js` | Cliente HTTP de Evolution (ahora también texto, fotos, audio, "escribiendo", descargas) |
| `test_evolution_transport.js` | 46 pruebas sin WhatsApp, sin Evolution real y sin IA |
| `test_evolution_say.js` | `say()` de siempre sobre Evolution (texto, "escribiendo…", botones numerados) |

## Qué funciona igual y qué no

- **Igual:** mensajes de texto, fotos y notas de voz (con su descarga), "escribiendo…", número real detrás de `@lid`,
  CRM de Lion Platform (`/status`, `/leads`, `/messages`, apagar el bot), informe diario, avisos a la dueña, memoria
  de tono (lo que la dueña escribe a mano desde el celular), estados (`STATUS_ENABLED=1`).
- **Botones:** salen como opciones numeradas, igual que hoy en WhatsApp Web.
- **No aplica:** QR y código de vinculación del bot. El número se vincula **en Evolution**, no en el bot.
- **No se activan en Evolution** (usan Chrome): el buzón de lectura de historial de chats (`chatHistoryExport`) y
  `knownContact`.
- **Aún no probado con un número real:** todo lo anterior está probado con Evolution simulado; la prueba real es el
  paso 7 de abajo.

## Pasos para levantar un bot de PRUEBA en Evolution

Esto lo hace Johan (vincular un número es suyo). Nada de esto toca a Bri ni a Mundo Helados.

1. **Elige el negocio de prueba.** Un `BUSINESS_KEY` con su flujo (`handlers/flows/<clave>.flow.js`) que **no** esté
   corriendo ya con Chrome. Nunca el de Bri ni `heladeria`: un mismo número en dos motores = dos bots contestando.
2. **Crea la instancia en Evolution** (desde el panel de Evolution o con su API), con `groupsIgnore: true`,
   `readMessages: false` y `alwaysOnline: false`, y vincula el número de prueba con el código que da Evolution.
3. **Variables** en `.env.<clave>` (nunca en el repo):
   ```
   WA_TRANSPORT=evolution
   EVOLUTION_URL=http://127.0.0.1:8090
   EVOLUTION_APIKEY=...                 # la misma de lion-evolution
   EVOLUTION_INSTANCE=<instancia>
   EVOLUTION_WEBHOOK_TOKEN=...          # clave larga al azar: openssl rand -hex 24
   LION_STATUS_PORT=8104                # registrado en config/ports.json como bot-prueba-evolution
   LION_STATUS_TOKEN=...
   STATUS_ENABLED=0                     # 1 si quieres que este mismo proceso suba estados
   ```
4. **Revisa el puerto:** `npm run ports` (el 8104 tiene que estar libre).
5. **Conecta el aviso de Evolution al bot** (una vez por instancia):
   ```
   POST http://127.0.0.1:8090/webhook/set/<instancia>     (header apikey)
   { "webhook": { "enabled": true,
       "url": "http://127.0.0.1:8104/evolution/<EVOLUTION_WEBHOOK_TOKEN>",
       "byEvents": false, "base64": false,
       "events": ["MESSAGES_UPSERT", "MESSAGES_UPDATE", "CONNECTION_UPDATE"] } }
   ```
   `base64: false` = el aviso llega liviano y el bot pide la foto o el audio solo cuando la necesita.
6. **Arranca el bot** igual que siempre, con su clave: `BUSINESS_KEY=<clave> node index.js`. En Oracle, como la
   escucha del 313: imagen `lion-stack-heladeria-bot`, `network_mode: host` (para llegar a `127.0.0.1:8090`).
   En el log debe salir `🔌 ... motor Evolution (instancia ...), sin Chrome` y luego `✅ Conectado por Evolution`.
7. **Prueba** escribiéndole al número de prueba desde otro celular. Las respuestas con IA real las paga esa prueba:
   decide tú cuándo.
8. **Mide la memoria** (`docker stats` o `pm2 monit`): sin Chrome el bot debería pesar mucho menos. Aún no está medido.

Si faltan variables, el bot no arranca y dice cuáles faltan (salida 78: PM2 no lo reintenta en bucle). Si el puerto
está ocupado, tampoco arranca (salida 78).

## Para después (cuando Johan diga)

- Pasar un bot que ya corre (por ejemplo Bri) a Evolution: es cambiar su `.env`, conectar el webhook de su instancia
  y apagar su Chrome. Como el mismo proceso sube los estados, la instancia aparte que hoy solo publica estados sobraría.
