# Agente de prospectos del 313 (20 dic 2026)

**Estado: APAGADO.** Se prende y apaga desde **Lion Platform**, en la tarjeta del bot de la escucha del 313 (ver "Cómo se prende").

## En fácil

Es un vendedor de turno en el WhatsApp del 313. Cuando alguien que vio un video de Lion escribe ("vi el video",
"AGENTE", "me interesa el bot de citas"), el agente:

1. Espera entre 25 y 70 segundos, como una persona que agarra el celular (y así junta varios mensajes seguidos).
2. Le contesta corto y le pregunta **qué negocio tiene**.
3. Le hace **una pregunta a la vez** sobre su situación: quién contesta hoy el WhatsApp, si se le quedan mensajes.
4. Le ofrece una **demo de 15 minutos con Johan**, con dos opciones de día y hora.
5. Cuando elige, le confirma que Johan le escribe, y a Johan le llega un **aviso por Telegram** con el negocio y el día.
   Johan confirma la hora y hace la demo. Mientras Johan escribe en ese chat antes de la demo, el agente no se mete.
6. **Después de la demo** (2 horas después de la hora acordada, en horario de oficina), le pregunta qué le pareció y le
   manda **la oferta del piloto** tal como Johan la escribió.
7. Si dice que sí, le manda **los datos de pago** tal como Johan los escribió y le pide el comprobante. A Johan le llega
   el aviso "le mandé los datos de pago".
8. Cuando llega el **comprobante**, le dice "Johan lo revisa y te confirma" y le avisa a Johan para que **él valide** el
   pago. El agente nunca confirma un pago. Desde ahí el chat es de Johan.
9. Si la persona deja de contestar, **a las 48 horas le escribe UNA vez** con algo de valor (lunes a sábado, de 9 a. m.
   a 6:30 p. m.). Si tampoco contesta, avisa a Johan ("no contestó ni el seguimiento") y no vuelve a escribir.

Lo que **no** hace:

- No le habla a quien ya tenía chat con el 313 (amigos, clientes de la tienda, prospectos de la prospección).
- No le habla a quien la IA no ve como prospecto del agente (un Mac, una reparación, un saludo suelto). Si no sabe,
  no contesta y le avisa a Johan.
- No da precios ni manda enlaces. No dice que es una persona: si le preguntan si es un bot, dice que sí (que es el
  agente de Johan, justo lo que él vende).
- Si Johan escribe en un chat, ese chat es de Johan: el agente no vuelve a escribir ahí. (La excepción es confirmar la
  hora de la demo: si Johan escribe después de la hora de la demo, el chat ya es suyo y el agente no ofrece el piloto.)
- No inventa precios ni cuentas: la oferta y los datos de pago salen de `PROSPECTOS_PILOTO_313` y `PROSPECTOS_PAGO_313`.
  Si están vacíos, cuando la persona quiere arrancar le pasa el chat a Johan.
- Nunca dice que un pago está confirmado: eso lo valida Johan.
- De noche no contesta: lo hace a las 7 a. m.

## Técnico

- Código: `services/agenteProspectos.js`. Vive dentro de la escucha del 313 (`lion-escucha-evolution.js`, contenedor
  `escucha-313` en Oracle), que ya recibe cada mensaje por el aviso (webhook) de Evolution. No abre puertos nuevos.
- **Máquina de estados** por chat: `nuevo → conversando → demo → post_demo → pago → pago_por_validar`, con salidas a
  `pasado` (a Johan) y `frío`, más `viejo`, `no_es` y `johan`. Los finales (el agente ya no escribe) son `viejo`,
  `no_es`, `johan`, `pasado` y `pago_por_validar`. Un chat frío que vuelve sigue en la etapa donde iba. Se guarda en `data/prospectos_agente_313.json`, así sobrevive reinicios.
- **La IA piensa, el código pone la cerca.** La IA (Gemini Flash-Lite) lee la conversación y devuelve un JSON: si es
  prospecto, qué responder, qué negocio tiene y si ya hay demo acordada. El código pone los límites: horario, pausas,
  freno bot contra bot (`botLoopGuard`), revisión del texto (sin precios, enlaces, teléfonos ni "asistente virtual"),
  tope de 20 respuestas por chat y avisos a Johan. Truco para recordarlo: *el perro guardián no habla, pero cierra la
  puerta*.
- Si la IA falla o devuelve algo raro, **no sale nada** y Johan recibe el aviso con el último mensaje. Nunca se pierde
  un chat.
- Pruebas: `test_agente_prospectos.js` (105 casos, IA simulada, sin red).

## Probarlo sin WhatsApp

```
node scripts/probar_agente_prospectos.js
```

Muestra una conversación de ejemplo con IA simulada (gratis). Para chatear tú con la IA de verdad (gasta tokens; nada
sale por WhatsApp ni Telegram):

```
ALLOW_REAL_AI=1 node scripts/probar_agente_prospectos.js --ia-real
```

## Cómo se prende (solo con el sí de Johan)

Antes:

1. **Apagar la IA de Meta del 313** (WhatsApp Business → Herramientas → la IA / mensajes automáticos). Si las dos
   quedan prendidas, el prospecto recibe dos respuestas.
2. **Confirmar los horarios de la demo.** Por defecto: lunes a viernes de 7:00 a 8:30 p. m. o sábado de 9 a 12. Se
   cambian con `PROSPECTOS_HORARIOS_DEMO_313` en `~/lion-stack/.env`.
3. **(Opcional) Escribir la oferta del piloto y los datos de pago** en `~/lion-stack/.env` (usa `\n` para un salto de línea):
   `PROSPECTOS_PILOTO_313="…"` y `PROSPECTOS_PAGO_313="…"`. Sin ellos funciona igual hasta la demo, y lo demás te lo
   pasa a ti. Por ahora (21 dic 2026) Johan decidió no mostrar precio, así que quedan vacíos.

Y luego, en **Lion Platform** → Bots → el bot de la escucha del 313 → interruptor **Agente de prospectos**. El
interruptor se guarda en el servidor (`data/prospectos_agente_313.json`): si lo apagas allá, un reinicio no lo prende.
Si Lion Platform dice "no disponible", muestra qué falta (la llave de IA, el Telegram para avisarte o Evolution).

Por dentro, Lion Platform llama a la escucha con el mismo token de `/status`:
`GET /agente-prospectos` → `{ok, disponible, prendido, motivo, chats}` y `POST /agente-prospectos {"prendido": true|false}`.
Es la misma forma que `/grupos` del lector de grupos, así los dos interruptores quedan juntos.

También se puede desde el servidor (solo cuenta la primera vez, mientras no se haya tocado el interruptor):

```
bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh prospectos=1
```

Para apagarlo, el mismo interruptor de Lion Platform. Variables (todas opcionales): `PROSPECTOS_SEGUIMIENTO_HORAS` (48),
`PROSPECTOS_MAX_SEGUIMIENTOS` (1), `PROSPECTOS_MAX_RESPUESTAS` (20), `PROSPECTOS_POST_DEMO_HORAS` (2), `PROSPECTOS_PALABRAS`
(agente, lion, video, citas, bot, fundador), `PROSPECTOS_IGNORAR` (números que nunca contesta).

## Flujo GUÍA (20 dic 2026)

Los pasos que dictó Johan para quien comenta **GUÍA** en Instagram, TikTok o YouTube:

1. Se le responde el comentario en público: "te envié la guía por privado" (agente de comentarios de AGentVents).
2. Le llega un privado con el enlace al WhatsApp 313, avisándole que allá le llega la guía (Instagram y Facebook;
   en YouTube y TikTok no hay privado, así que el 313 va en la respuesta pública).
3. Escribe "GUÍA" al 313 y **este agente** le manda la guía tal cual (`config/guia_agente_citas.txt`), sin IA.
   Desde el 26 dic 2026 la guía son **los 3 mensajes para que no te dejen plantado** (los mismos del carrusel
   `agente-redes/carruseles/1-tres-mensajes`), que es lo que prometen los reels. La guía no habla del agente.
4. Enseguida le pregunta: "Cuando estás atendiendo a alguien y entra un mensaje, ¿quién lo contesta?" (mejora que
   aprobó Johan el 26 dic: el dueño cuenta su problema antes de oír del agente). Su número ya queda en el 313 y en el
   CRM para el seguimiento.
5. Desde su respuesta sigue la IA como siempre: una pregunta a la vez hasta acordar la demo, con un seguimiento a las 48 h.

En fácil: la guía es un "folleto" que el agente entrega sin pensar (no gasta IA), y la pregunta abre la conversación.
Técnico: un turno determinístico antes del primer turno de la IA (`turnoGuia`). Para recordarlo: "primero el folleto,
después la charla".

Variables: `PROSPECTOS_GUIA_PATH` (otro archivo de guía; si no existe, no improvisa una y sigue el flujo normal),
`PROSPECTOS_PREGUNTA_GUIA` (cambiar la pregunta) y `PROSPECTOS_SOLO_NUMEROS` (modo de prueba: solo contesta a esos
números; en Oracle es `PROSPECTOS_SOLO_NUMEROS_313` en `~/lion-stack/.env`).

### Probarlo sin molestar a nadie

Con el agente prendido y `PROSPECTOS_SOLO_NUMEROS_313=57XXXXXXXXXX` (un número tuyo que nunca le haya escrito al 313),
solo ese número recibe respuestas; los demás chats nuevos ni se tocan. Escribe "GUÍA" desde ese número.

## Para los videos

Ayuda que el video diga una palabra para escribir, por ejemplo **"escríbeme AGENTE al WhatsApp"**: así el agente
reconoce enseguida a quien viene del video, en vez de quedarse con un "hola" que no sabe de dónde salió.
