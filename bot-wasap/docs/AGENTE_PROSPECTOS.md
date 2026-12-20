# Agente de prospectos del 313 (20 dic 2026)

**Estado: APAGADO.** Se prende solo cuando Johan diga que sí (ver "Cómo se prende").

## En fácil

Es un vendedor de turno en el WhatsApp del 313. Cuando alguien que vio un video de Lion escribe ("vi el video",
"AGENTE", "me interesa el bot de citas"), el agente:

1. Espera entre 25 y 70 segundos, como una persona que agarra el celular (y así junta varios mensajes seguidos).
2. Le contesta corto y le pregunta **qué negocio tiene**.
3. Le hace **una pregunta a la vez** sobre su situación: quién contesta hoy el WhatsApp, si se le quedan mensajes.
4. Le ofrece una **demo de 15 minutos con Johan**, con dos opciones de día y hora.
5. Cuando elige, le confirma que Johan le escribe, y a Johan le llega un **aviso por Telegram** con el negocio y el día.
   Desde ahí el chat es de Johan.
6. Si la persona deja de contestar, **a las 48 horas le escribe UNA vez** con algo de valor (lunes a sábado, de 9 a. m.
   a 6:30 p. m.). Si tampoco contesta, avisa a Johan ("no contestó ni el seguimiento") y no vuelve a escribir.

Lo que **no** hace:

- No le habla a quien ya tenía chat con el 313 (amigos, clientes de la tienda, prospectos de la prospección).
- No le habla a quien la IA no ve como prospecto del agente (un Mac, una reparación, un saludo suelto). Si no sabe,
  no contesta y le avisa a Johan.
- No da precios ni manda enlaces. No dice que es una persona: si le preguntan si es un bot, dice que sí (que es el
  agente de Johan, justo lo que él vende).
- Si Johan escribe en un chat, ese chat es de Johan: el agente no vuelve a escribir ahí.
- De noche no contesta: lo hace a las 7 a. m.

## Técnico

- Código: `services/agenteProspectos.js`. Vive dentro de la escucha del 313 (`lion-escucha-evolution.js`, contenedor
  `escucha-313` en Oracle), que ya recibe cada mensaje por el aviso (webhook) de Evolution. No abre puertos nuevos.
- **Máquina de estados** por chat: `nuevo → conversando → demo | pasado (a Johan) | frío`, más `viejo`, `no_es` y
  `johan`, que son finales. Se guarda en `data/prospectos_agente_313.json`, así sobrevive reinicios.
- **La IA piensa, el código pone la cerca.** La IA (Gemini Flash-Lite) lee la conversación y devuelve un JSON: si es
  prospecto, qué responder, qué negocio tiene y si ya hay demo acordada. El código pone los límites: horario, pausas,
  freno bot contra bot (`botLoopGuard`), revisión del texto (sin precios, enlaces, teléfonos ni "asistente virtual"),
  tope de 12 respuestas por chat y avisos a Johan. Truco para recordarlo: *el perro guardián no habla, pero cierra la
  puerta*.
- Si la IA falla o devuelve algo raro, **no sale nada** y Johan recibe el aviso con el último mensaje. Nunca se pierde
  un chat.
- Pruebas: `test_agente_prospectos.js` (63 casos, IA simulada, sin red).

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

Antes, dos cosas:

1. **Apagar la IA de Meta del 313** (WhatsApp Business → Herramientas → la IA / mensajes automáticos). Si las dos
   quedan prendidas, el prospecto recibe dos respuestas.
2. **Confirmar los horarios de la demo.** Por defecto: lunes a viernes de 7:00 a 8:30 p. m. o sábado de 9 a 12. Se
   cambian con `PROSPECTOS_HORARIOS_DEMO_313` en `~/lion-stack/.env`.

Y en el servidor:

```
bash ~/lion-stack/saas-bot/deploy/oracle/escucha_313.sh prospectos=1
```

Para apagarlo: `prospectos=0`. Variables (todas opcionales): `PROSPECTOS_SEGUIMIENTO_HORAS` (48),
`PROSPECTOS_MAX_SEGUIMIENTOS` (1), `PROSPECTOS_MAX_RESPUESTAS` (12), `PROSPECTOS_PALABRAS`
(agente, lion, video, citas, bot, fundador), `PROSPECTOS_IGNORAR` (números que nunca contesta).

## Para los videos

Ayuda que el video diga una palabra para escribir, por ejemplo **"escríbeme AGENTE al WhatsApp"**: así el agente
reconoce enseguida a quien viene del video, en vez de quedarse con un "hola" que no sabe de dónde salió.
