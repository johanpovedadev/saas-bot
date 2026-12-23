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
| `deploy/oracle/bot_evolution.sh` | Prende un bot de Evolution en su propio contenedor (ver abajo) |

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

## Cada bot en su propio contenedor (Johan, 22 dic 2026)

"Cada uno va a ir en su docker": cada bot de Evolution corre en **su propio contenedor**, como proyecto de Docker
aparte (`lion-evo-<clave>`). Así un bot que se cae o se reinicia no toca a los demás, ni a Mundo Helados, ni a Bri.
Todos usan la misma imagen y el mismo código (`lion-stack-heladeria-bot`, `./saas-bot`), cada uno con su clave,
su instancia de Evolution, su puerto y sus variables (`~/lion-stack/.env.evo.<clave>`).

| Archivo | Qué hace |
|---|---|
| `deploy/oracle/stack/docker-compose.bot-evolution.yml` | Plantilla del contenedor de UN bot (256 MB, sin Chrome) |
| `deploy/oracle/bot_evolution.sh` | Lo prende todo para un bot: revisa, crea claves, instancia, aviso y contenedor |

Para recordarlo: "un bot, una caja". En técnico: un contenedor = un proceso aislado con su propia memoria y reinicio.

## Pasos para levantar un bot de PRUEBA en Evolution

Esto lo hace Johan (vincular un número es suyo). Nada de esto toca a Bri ni a Mundo Helados.

1. **Elige el negocio de prueba.** Un `BUSINESS_KEY` con su flujo (`handlers/flows/<clave>.flow.js`) que **no** esté
   corriendo ya con Chrome. Nunca el de Bri ni `heladeria`: un mismo número en dos motores = dos bots contestando
   (el script se niega si ve otro contenedor con esa misma clave).
2. **Registra su puerto** en `config/ports.json` (el de prueba ya está: 8104, `bot-prueba-evolution`). Para el
   siguiente bot: `node scripts/check-ports.js --suggest 8105`.
3. **Corre el script** en Oracle, con el número que vas a vincular al final:
   ```
   bash ~/lion-stack/saas-bot/deploy/oracle/bot_evolution.sh <clave> <instancia> 8104 57XXXXXXXXXX
   ```
   El script, en orden: revisa que el negocio no esté ya corriendo, que el puerto esté registrado y libre, crea las
   claves del bot (no las muestra), crea la instancia en Evolution si no existe (sin marcar leído, sin quedar "en
   línea", ignorando grupos), conecta el aviso de Evolution a ESTE bot (`/evolution/<clave>` en su puerto), prende su
   contenedor `lion-evo-<clave>` y, si el número no está vinculado, muestra el código para el celular.
4. **Vincula** el número en el celular: WhatsApp > Dispositivos vinculados > Vincular con número de teléfono.
   En el log (`sudo docker logs -f lion-evo-<clave>-bot-1`) debe salir `🔌 ... motor Evolution (instancia ...), sin
   Chrome` y luego `✅ Conectado por Evolution`.
5. **Prueba** escribiéndole al número de prueba desde otro celular. Las respuestas con IA real las paga esa prueba:
   decide tú cuándo.
6. **Mide la memoria** con `sudo docker stats lion-evo-<clave>-bot-1`: el límite es 256 MB y sin Chrome debería sobrar.
   Aún no está medido.
7. **Estados** del mismo número, por el mismo contenedor: corre el script otra vez con `estados=1` al final.

Si faltan variables, el bot no arranca y dice cuáles faltan (salida 78: no se reintenta en bucle). Si el puerto está
ocupado, tampoco arranca (salida 78).

**Ojo con las actualizaciones:** `auto_actualizar.sh` hoy reinicia solo los contenedores que conoce (heladería, Bri,
escuchas). Un contenedor `lion-evo-*` toma el código nuevo cuando se reinicia; mientras sea de prueba, se reinicia a
mano (`sudo docker restart lion-evo-<clave>-bot-1`). Si el bot pasa a producción, hay que sumarlo al actualizador.

## Para después (cuando Johan diga)

- Pasar un bot que ya corre (por ejemplo Bri) a Evolution: apagar su contenedor de Chrome y prenderlo con
  `bot_evolution.sh` en su propio contenedor de Evolution, con su instancia. Como el mismo proceso sube los estados, la instancia aparte que hoy solo publica estados sobraría.
