# Agentes de citas: lecciones aprendidas

Johan, 22 dic 2026: "Toda esa información, como son para citas, debe quedar en el repositorio para todos los agentes
que vengan para citas". Este archivo es eso: lo que aprendimos con el bot de Bri Pilates (el primer agente de citas)
para que cualquier agente nuevo de citas (estudio, consultorio, peluquería…) nazca sin estos errores.

Cada lección dice qué pasó, la regla y dónde está hecha hoy (para copiarla o generalizarla).

En fácil: es la lista de "esto ya nos pasó, que no vuelva a pasar".

## 1. La dueña también agenda por fuera del bot

- **Qué pasó (Patricia, 22 dic):** ya tenía su clase de las 6 p. m., puesta a mano por Bri en su Google Calendar. La
  pidió otra vez y el bot le dijo "no tenemos disponibilidad", porque esa clase no estaba en la base del bot.
- **Reglas:**
  - Lo que la dueña agenda a mano en su calendario se copia a la base del bot y sigue el mismo camino que cualquier
    cita: cuenta en el cupo y en el paquete, recibe la confirmación y el enlace. Si la dueña lo borra o lo mueve, la copia
    se quita. Solo cuenta un evento de la dueña con enlace o que diga que es una clase, y con el nombre de UNA persona de
    la lista (si hay dos con ese nombre, se le pide el nombre completo).
  - Antes de negar un cupo o de agendar, mirar también el calendario de la dueña.
- **Dónde:** `services/pilatesCalendarImport.js`, `services/calendarService.js#findClientEvent` (PR #309 y el de esta
  lección).

## 2. Mover no es agendar (también para la dueña)

- **Qué pasó (Martha, 21-22 dic):** la clienta sí puede mover su clase sola con el bot, pero solo a una hora del horario
  con cupo. Martha pidió el martes a las 8 a. m., que no está en el horario, y el bot se la pasó a Bri (bien). Bri tenía
  que moverla con su asistente, y el asistente solo sabía *agendar* y *cancelar*: vio que ese día ya tenía clase y no
  cambió nada. El bot siguió con las 6 p. m.: le mandó el recordatorio y el enlace de esa hora.
- **Regla:** el asistente de la dueña necesita una acción de **mover** (soltar la cita vieja y tomar la nueva). Primero
  se reserva la nueva; si no se puede, la vieja no se toca. Se le avisa a la persona y a la dueña.
- **Dónde:** acción `mover_clase` en `handlers/flows/pilates.owner.agent.js`.

## 3. El enlace de la cita virtual

- **Qué pasó (Martha):** su clase no tenía enlace de Meet en el calendario. El bot solo le avisó a la dueña y la
  clienta se quedó esperando sin saber ("tu robot no deja").
- **Reglas:**
  - El bot manda el enlace unos minutos antes. Si no lo encuentra, le dice a la persona que la dueña se lo manda y le
    avisa a la dueña.
  - Una cuenta de servicio de Google **no puede crear salas de Meet**. Para que el bot cree el enlace de cada cita, la
    dueña conecta su Google una vez (OAuth, `scripts/conectar_google.js`) o se configura un enlace fijo
    (`PILATES_MEET_LINK`).
- **Dónde:** `services/pilatesClassLinks.js`, `services/googleUserAuth.js`.

## 4. Un "gracias" no es pedir una persona

- **Qué pasó (22 dic):** mientras un chat esperaba a la dueña, cada "Gracias" le llegaba como "Un cliente quiere hablar
  con una persona… Sigue esperando".
- **Regla:** los mensajes de puro cierre ("Gracias", "ok listo", "👍") no avisan, no se contestan y no alargan la espera.
  Si además piden algo, sí se avisa.
- **Dónde:** `services/closingMessage.js` (sirve para todos los bots), `handlers/handler.js` (PR #309).

## 5. Lo que la dueña escribe a mano no es una orden

- **Qué pasó (Martha, 21 dic):** Bri le escribió "ya te agendé martes 8am" desde el número del negocio, en el chat de la
  clienta. Eso no cambia la agenda del bot. Además, el bot podía aprender esa frase como respuesta para todas.
- **Reglas:** la agenda se cambia hablándole al asistente desde el número de la dueña. Del chat a mano solo se aprenden
  respuestas **generales** (horarios, precios), nunca las de una persona (una cita, un pago).
- **Dónde:** `services/ownerReplyLearning.js` (PR #308).

## 6. Una persona, dos identificadores

- **Qué pasó (Andrea, 18 dic):** WhatsApp a veces identifica a la persona por un código interno (`@lid`) y no por su
  número. Su clase estaba guardada con el número y el bot no la veía.
- **Regla:** buscar las citas con todos los identificadores de la persona.
- **Dónde:** `services/pilatesRoster.js#clientJids`, `upcomingBookings` en `pilates.agent.js`.

## 7. Cupo por cita y horario

- Bri: 6 personas por clase (confirmado por Johan, 22 dic). Las citas que la dueña pone a mano también ocupan cupo
  (lección 1). El cupo y el horario viven en la base y los cambia la dueña; un cambio de horario que hacemos nosotros se
  aplica UNA vez con marca, para no pisar lo que ella cambie después (`pilatesStore.applyScheduleUpdates`).

## 7b. Decir que no sin decir "no" (tono)

Johan, 22 dic 2026: "que ya las cosas no sean negativas… más cordial, más diplomático". Buenas prácticas de atención al
cliente (Call Centre Helper, HubSpot, Help Scout, Shopify):

1. Empezar por lo que SÍ se puede ("Los horarios disponibles en este momento son…").
2. Dar siempre una alternativa concreta.
3. Nunca "no está disponible", "no se puede", "lamentablemente", "eso no lo puedo hacer".
4. Dejar la puerta abierta ("si prefieres esa hora, le pregunto a Bri").
5. Cerrar con un paso claro ("¿Cuál te queda mejor?").

Cómo lo aplica el bot: la primera vez ofrece lo que hay; si la persona insiste en lo mismo, pasa a la dueña con una
frase que dice qué se va a hacer. La regla también está en el prompt de la IA (no solo en frases fijas).
**Dónde:** `offerOrAskBri` y regla 7k en `handlers/flows/pilates.agent.js`.

## 7c. Festivos y fechas especiales por aforo

- Solo hay clase si se completa el grupo. La persona queda anotada ("la clase se abre si se completa el grupo; ya te
  anoté y te aviso"), la dueña ve "Van 3 de 6" y decide; si abre, el bot les avisa a las anotadas.
- **Dónde:** `holidayReply` en `pilates.agent.js`, `services/pilatesFestivos.js` (`aforo`, `requesterChats`),
  `accionFestivo` en `pilates.owner.agent.js`.

## 7d. Días que la dueña cierra del todo (fiestas, vacaciones)

- **Qué pasó (23 dic 2026):** se acercaban el 24, 25, 31 y 1. El bot ya sabía de festivos (25 y 1), pero los abría por
  aforo, y del 24 y el 31 no sabía nada: los iba a ofrecer como días normales, y la noche anterior iba a pedir confirmación
  de clases que no iban a pasar.
- **Reglas:**
  - Un día cerrado no es un festivo: no hay nada, ni por aforo. No se ofrece, no se anota a nadie y se ofrece el cupo más
    cercano (en positivo, como en 7b).
  - La dueña lo dice desde su chat ("el 24 y el 31 no abro" / "al final el 31 sí abro") y eso gana sobre la ficha. En la
    ficha, el bloque `cierres` sirve para dejar listas las fechas de temporada; llega **apagado** hasta que la dueña
    confirme.
  - Lo que ya estaba agendado esos días no se borra solo: se le dice a la dueña quiénes son para que decida. No se pide
    confirmación de la noche de un día cerrado, y la propuesta de la semana siguiente no lo incluye.
  - Antes de cada temporada (Semana Santa, diciembre), preguntarle a la dueña qué días cierra.
  - **Media jornada** (Bri, 23 dic: "el 24 solo en la mañana, el 25 solo en la noche"): la dueña no siempre cierra el día
    entero. Se cierra por jornada (`jornada_cerrada`: "manana" antes de las 12:00, "tarde" de las 12:00 en adelante) y la
    parte que abre funciona normal, aunque sea festivo. A quien pide la parte cerrada se le ofrecen primero las horas de
    ese mismo día. La confirmación de la noche y la propuesta del sábado se miran clase por clase, no día por día.
- **Dónde:** `services/diasCerrados.js` (genérico: `create({ store, card })`), conectado en `services/pilatesFestivos.js`;
  `closedDayText` en `pilates.agent.js`; `accionCerrarDia` / `accionAbrirDia` en `pilates.owner.agent.js`. Ficha de
  ejemplo: `config/fichas/pilates_clientas.json` (`cierres`).

## 8. Fechas que la persona dice mal, festivos y horarios

- Una fecha pasada casi siempre es un error: se le ofrece el próximo día con ese nombre. Solo si insiste, a la dueña.
- Festivos de Colombia calculados sin internet; ese día no se ofrece salvo que la dueña lo abra.
- La confirmación de la noche sale en una franja fija (Bri: 7:00 a 7:30 p. m.) y no más tarde (Johan, 22 dic: "no debe
  llegar muy tarde").
- **Dónde:** `services/festivosColombia.js`, `services/pilatesFestivos.js`, `services/pilatesDayBeforeReminders.js`.

## 8b. Contarle a la dueña lo nuevo

- Cuando cambia algo que la dueña usa (horario, frases para su asistente), se le avisa **una sola vez** por el mismo
  canal donde maneja su agenda, con el texto aprobado por Johan y ejemplos de qué escribir. La marca queda en la base para
  que un reinicio no lo repita. **Dónde:** `services/pilatesOwnerNews.js`.

## 8c. La respuesta a un aviso del bot: el bot tiene que saber qué preguntó

- **Qué pasó (Johan probando el bot de Bri, 26 dic):** al aviso del sábado "¿Qué días y a qué hora quieres tus clases la
  próxima semana?" contestó "el miércoles", "sí", "agendo el viernes", "500". El bot respondió saludos o "Perdón, no te
  entendí bien" y nunca agendó. Causas:
  - Ese aviso (para quien no tenía clases que repetir) no quedaba anotado como pregunta: la respuesta llegaba sin
    contexto. La memoria del chat además se borra con cada reinicio del bot (cada actualización lo reinicia).
  - La regla de agendar pedía día **y** hora. Con un día solo, la IA escribía la lista de horas en su texto, el texto
    salía largo y al recortarlo quedaba "¿Te gustaría agendar alguna de estas clases?" **sin** las clases.
  - Un "sí" o una hora escrita como número ("500") no sabía a qué oferta respondía.
- **Reglas (sin parches de formulario: la IA entiende, el programa revisa la agenda):**
  - Todo aviso que hace una pregunta queda anotado en la **base** (evento) y la conversación lo reconstruye desde ahí, no
    solo desde la memoria del chat. Así sobrevive a un reinicio y a que la persona conteste desde su otro identificador
    (@lid).
  - La IA dice **qué entendió** (un día sin hora = `cita.fecha` con hora vacía) y el **programa** escribe las horas reales
    de ese día, completas. La IA nunca escribe listas de horas o cupos: el recorte por largo se las come.
  - Lo que el bot ofrece (día y horas) se guarda como **oferta pendiente** y la IA la ve en el siguiente mensaje para
    entender "sí", "esa", "la primera", "a las 7" o "500". Las horas escritas como número se leen contra la oferta (500 =
    5:00 a. m.; "5" sola con 5 a. m. y 5 p. m. ofrecidas = se pregunta cuál).
  - Si ya no le quedan clases (del mes o del paquete), se le dice **antes** de hacerle escoger día y hora (Johan: "la idea
    es optimizar tiempos, no estresar a la gente").
  - Una clase cuenta en el cupo del **mes en que se toma**, no del mes en que se pidió (si no, agendar enero en diciembre
    gasta el cupo de diciembre).
- **Dónde (genérico, para todo agente de citas nuevo):** `services/ofertaPendiente.js` (guardar lo ofrecido, leer
  horas escritas como número, las dos reglas del prompt `PROMPT_RULES`). Ya lo usan el agente de Bri
  (`toolOfrecerDias`, `noClassesLeft`, `creditFor` en `pilates.agent.js`; `weekQuestionFromStore` en
  `pilates.closedFlows.js`; `countBookingsThisMonth(jid, mes)` en `pilatesStore.js`) y el de la demo de odontología
  (`dayOffer` en `v2/citas.agent.js`). Pruebas: `test_bri_dia_sin_hora.js` y el caso 20 de `test_citas_agente.js`.

## 8d. Palabras neutras: no todos son mujeres

- **Qué pasó (26 dic):** el aviso a Bri decía "Johan (clienta) necesita que la atiendas", y la IA leía "TIPO: clienta".
- **Regla (Johan: "palabras unisex para los que sean hombres"):** en todo lo que escribe el bot, a la persona y a la
  dueña, palabras que sirvan para hombres y mujeres ("cliente", "persona", "necesita tu atención", "quienes se
  anotaron"), salvo que la persona hable de sí en masculino o femenino (regla 12a del prompt). Lo que la IA lee de la
  persona también va neutro, porque la IA copia las palabras que ve.
- **Dónde:** `pasarABri` y `describeProfile` en `pilates.agent.js`.

## 8e. El recibo de la semana: mostrarle al dueño lo que gana (28 dic 2026)

**Origen:** Johan, por llamada: lo que se vende es el resultado, no la herramienta. "Desde el día que lo instalamos
hasta hoy llevamos tantos mensajes en tantos chats, y lo que tú dices del dinero recuperado." El reporte semanal de Bri
ya contaba clases, confirmaciones y tiempo ahorrado; ahora todo agente de citas nace con este recibo.

- Cada domingo en la mañana (hora al azar en la franja, una vez aunque el bot se reinicie): citas agendadas, recordadas
  y confirmadas (inasistencias evitadas), movidas en vez de perdidas, espacios que se liberaron a tiempo, mensajes
  respondidos y en cuántos chats, la plata que valen esas citas y el total desde que se instaló.
- **La plata no se inventa.** Sale del precio de cada servicio en la ficha, o de `reporte_valor.valor_por_cita` (ficha
  o `.privado.json`, si el negocio no quiere su precio en el repo público), o de `REPORTE_VALOR_POR_CITA` en su `.env`.
  Sin valor, la línea no sale. Las citas de cortesía o valoración gratis no suman.
- Los mensajes salen del historial del bot (`conversationStore.replyStats`): no cuentan los avisos al dueño ni grupos.
  "Desde que empezamos" es la primera respuesta guardada, o `AGENTE_INSTALADO_DESDE` si el historial empezó después.
- Todo en positivo y sin nombres ni teléfonos de clientes. Semana quieta = no se manda nada.
- Código: `services/valorAgente.js` (la calculadora compartida), `v2/citasValorSemanal.js` (plantilla, se apaga con
  `CITAS_REPORTE_SEMANAL=0`) y `services/pilatesWeeklyValue.js` (Bri). Prueba: `test_reporte_valor_agente.js`.

## 9. Cómo se prueba un caso real

1. Reproducir el caso en una prueba con **IA simulada** y datos de prueba (nunca nombres ni números reales).
2. Ver que con el código viejo la prueba da el mismo mensaje que recibió la persona.
3. Arreglar y ver la prueba en verde. Ejemplos: `test_bri_clase_a_mano.js`, `test_bri_asistente_duena.js` (casos 14 y 15),
   `test_espera_humana.js` (3b).

## 10. De flujo a agente (regla 16c del ecosistema, 26 dic 2026)

Johan: "Ya no podemos seguir parchando… necesito que sea un agente, no tanto de flujo… que entienda 5 de la mañana, 6
de la mañana, lo que sea… que sepa más las fechas… y muy importante, que no agende primero, sino que mire cuántas
clases le quedan y ahí sí agende". Y: "Todos los agentes deben ser así".

En fácil: hoy la IA lee el mensaje y elige una acción, pero varias preguntas del bot (¿confirmas?, ¿quieres tu
cortesía?, ¿qué día?) se resuelven primero con listas de palabras ("sí", "dale", "el lunes"). Cuando la persona dice
algo que no está en la lista, la conversación se traba. Un agente no tiene listas: la IA entiende y usa herramientas.

**Cómo queda un agente de citas:**
1. **Herramientas que la IA llama** (con datos reales que le devuelve el programa): `ver_cupos(fecha)`,
   `mis_citas()`, `clases_que_le_quedan(mes)`, `agendar(fecha, hora)`, `reagendar(id, fecha, hora)`, `cancelar(id)`,
   `pasar_a_la_duena(motivo)`. Técnico: *function calling* del modelo, el programa valida y ejecuta.
2. **Contexto en vez de listas:** lo que el bot preguntó (aviso del sábado, confirmación de la noche, cortesía) y lo
   que ofreció (oferta pendiente) van en el contexto; la IA decide si la respuesta contesta eso. Las listas de palabras
   de hoy (`siNo`, `pickDay`, `pickHour`, `YES_RE`) dejan de decidir.
3. **Revisar antes de actuar:** `agendar` y `reagendar` revisan primero clases que le quedan, cupo, horario, festivos
   y si ya tiene cita; si algo no da, se le dice antes de hacerle escoger.
4. **Pruebas:** IA simulada con muchas formas de decir lo mismo (sí, sip, de una, 👍; 500, 5 am, 5 de la mañana;
   el lunes, pasado mañana, el 28) y la conversación real de cada error.

**Hecho en el bot de Bri (PR de "Bri como agente", 26 dic 2026):**
- Las preguntas pendientes (cortesía, confirmación de la noche, aviso del sábado) ya no las decide una lista de
  palabras: van como contexto a la IA y el programa aplica lo que ella entendió (`pilates.closedFlows.js#handle`). Las
  listas quedan solo de respaldo si la IA está caída (`onAiDown`). Ejemplo real de la lista vieja: "no sé si pueda, ¿a
  qué hora es?" se leía como un NO.
- Herramientas de consulta que la IA llama antes de responder (`accion: "consultar"`, máximo 2 por mensaje):
  `ver_cupos(fecha)` (cualquier día, no solo los 6 de la lista), `clases_que_le_quedan(mes)` y `mis_clases`
  (`runConsulta` en `pilates.agent.js`). Agendar y mover revisan la agenda real de ese día (`findSlotFor`).
- Mover una clase: mientras escoge la hora nueva queda anotado qué clase se mueve (`state.mover`), así su "a las 7"
  mueve esa clase y no agenda otra. Si la pasa a otro mes sin clases disponibles, se le dice antes de moverla.
- Pruebas: `test_bri_agente_lenguaje_natural.js` (8 formas de decir sí, la duda que la lista leía como no, IA caída,
  las herramientas, mover sin duplicar, revisar antes de mover).

**Bots que hoy tienen partes de flujo (para pasar a agente, uno por uno):**
| Bot | Qué es flujo hoy |
| --- | --- |
| Bri Pilates (`pilates.agent.js`) | Agente (26 dic 2026). Queda de flujo solo el menú viejo `pilates_clientas.flow.js`, que se usa si se apaga la IA. |
| Demo odontología (`v2/citas.agent.js`) | Agente (26 dic 2026): el sí/no del consentimiento y del recordatorio lo entiende la IA (`YES_RE`/`NO_RE` solo de respaldo con la IA caída) y la IA consulta `ver_horas(fecha, servicio)` y `mis_citas`. |
| Leo Financiero (`finance.flow.js`) | Mezcla IA con muchas reglas de texto (menús, comandos, frases). |
| Mundo Helados (`heladeria.flow.js`) y pescadería | Agente encendido con la IA; debajo queda el flujo viejo de reglas como respaldo. |
| Mascotas / seguros (`seguros.flow.js`), `booking.flow.js`, `pilates.flow.js` | Flujo de reglas sin IA (no se tocan sin que Johan lo pida, regla 16). |
| Recepcionista v2 | Ya es agente (anota encargos). |

## 11. Ningún mensaje se pierde en un reinicio: cola de mensajes con Redis (28 dic 2026)

**Qué pasaba:** el bot se acordaba de cada mensaje solo en su memoria. Si se reiniciaba mientras pensaba la respuesta
(pasa con cada actualización desde `develop`, y cuando WhatsApp Web se desconecta y el bot sale para arrancar limpio),
la persona se quedaba sin respuesta y nadie se enteraba. Además, la lista de "mensajes ya vistos" se borraba completa al
pasar de 1000, y en un reinicio se olvidaba.

**Qué se hizo (Bri Pilates primero):** cada mensaje se apunta en Redis antes de atenderlo y se tacha al terminar
(`services/colaMensajes.js`, guía en `bot-wasap/docs/COLA_MENSAJES.md`). Para un agente de citas nuevo:

1. Prender con `COLA_MENSAJES=redis` y `REDIS_URL` en el compose de ese bot, con su propio contenedor de Redis (copiar
   el bloque `bri-redis` de `deploy/oracle/stack/docker-compose.bri.yml`: sin red, sin puerto, 64 MB).
2. **Nunca contestar doble:** un mensaje con el mismo id no se atiende dos veces (Redis lo recuerda 3 días) y un turno
   que ya le escribió a la persona no se reintenta aunque falle después. Reintentar solo lo que falló antes de responder.
3. **No guardar lo que escribe la persona** en la cola: solo el id, el chat y la hora. Al recuperar, se le pide el
   mensaje a WhatsApp por su id.
4. **Lo que el bot ya no puede contestar solo va a la dueña** (más de 6 h, o WhatsApp ya no lo tiene), con el link al chat.
5. **Si Redis se cae, el bot sigue atendiendo** como antes (en memoria). La cola nunca puede ser la razón de no contestar.
6. Las herramientas del agente que se repiten en un reintento (agendar, reagendar) deben revisar antes de actuar si ya
   está hecho (lección 10, punto 3), para que repetir un turno no agende dos veces.
7. Prueba: `test_cola_mensajes.js` (sin IA y sin Redis instalado: trae un Redis de prueba).

## 12. El permiso de Google de la dueña vence si la app sigue "en prueba" (29 dic 2026)

**Qué pasó (Bri):** el WhatsApp estaba bien, pero el bot dejó de mandar el link de Meet. El bot usaba el permiso de
Google de Bri (OAuth) para todo el calendario. Con la app de Google Cloud en modo **Prueba**, ese permiso vence a los
**7 días**; desde ahí cada llamada fallaba (`invalid_grant`), el bot no veía los eventos y a la clienta le decía "Bri te
manda el enlace". Nadie se enteró de por qué. Además, si Bri volvía a autorizar, el bot seguía con el permiso viejo
hasta reiniciarse.

**Reglas para todo agente de citas que use el Google de la dueña:**

1. **La app de OAuth va "En producción"**, nunca "Prueba" (en producción el permiso no vence solo). Pasos en
   `bot-wasap/docs/PERMISO_GOOGLE_DUENA.md`.
2. **Si Google rechaza el permiso, el bot no se queda ciego:** sigue con la cuenta de servicio (lee el calendario y los
   Meet que puso la dueña; solo no crea salas nuevas) y avisa a Johan por Jarvis **una vez por permiso**, con los pasos.
3. **Permiso nuevo = se usa sin reiniciar:** el bot compara la fecha del permiso guardado y arma el cliente de nuevo.
4. Un error que no es de permiso (Google caído, evento borrado) no cambia de cuenta ni avisa.

**Dónde:** `services/calendarService.js` (`withCalendar`, `isAuthError`), `services/googleUserAuth.js` (`tokenStamp`).
Prueba: `test_bri_permiso_google.js` (Google y Telegram falsos, sin IA).
