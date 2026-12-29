# Agente de Bri Pilates (1 dic 2026)

**En fácil:** antes había dos bots de menú (uno para personas nuevas y otro para clientas). Ahora hay **un solo
agente** en el número de Bri: entiende lo que le escriben, responde con los datos reales del estudio, agenda, mueve y
cancela clases de verdad, y le pasa a Bri lo que no puede resolver. Es lo mismo que se hizo con Mundo Helados.

**Términos:** *agente* = la IA decide qué hacer; *herramienta* = la acción que hace el programa (agendar en la base y en
el Calendar); *grounding* = la IA solo dice datos que existen. Para recordarlo: **la IA habla, el programa firma**.

## Cómo funciona

| Pieza | Dónde |
| --- | --- |
| Agente | `handlers/flows/pilates.agent.js` |
| Ficha del estudio (precios, horario, reglas) | `config/fichas/pilates_clientas.json` |
| Agenda real (días, horas, cupos) | `services/pilatesStore.js`; se edita desde el panel |
| Audios y comprobantes | `pilates_clientas.flow.js#handleMedia` (el audio transcrito llega al agente como texto) |
| Preguntas cerradas (cortesía, confirmación, semana) | `handlers/flows/pilates.closedFlows.js` |
| Confirmación de la noche anterior | `services/pilatesDayBeforeReminders.js` (7:00 a 7:30 p. m., hora al azar cada día; `PILATES_CONFIRM_FROM/_TO`) |
| Semana del sábado | `services/pilatesCampaign.js` (8 a 10 a. m., hora al azar) |
| Hora al azar de todo lo programado | `services/randomDailyTime.js` |
| Informe de la noche para Bri | `services/pilatesNightlyReport.js` (8:00 a 8:30 p. m., hora al azar cada día; `PILATES_REPORT_FROM/_TO`) |
| Reporte semanal de valor para Bri | `services/pilatesWeeklyValue.js` (domingos 10:00 a 10:30 a. m.; tiempo ahorrado estimado: 5 min por clase, 1 por confirmación; noche y fin de semana como tiempo con su familia; el tiempo también dicho como algo que se vive: café, comida en familia, tarde, medio día) |
| Encendido | `PILATES_AI_AGENT=1` con `BUSINESS_KEY=pilates_clientas`, o el interruptor de IA de Lion Platform |
| Pruebas | `test_pilates_agente.js` (IA simulada, base temporal) |

Cada turno, la IA recibe la ficha, **quién escribe** (clienta con paquete, persona nueva o alguien que ya tomó su
cortesía), sus próximas clases, los **cupos libres reales** de los próximos días y la conversación. Responde en JSON con
una acción: `responder`, `agendar`, `reagendar`, `cancelar`, `ver_clases`, `no_sabe`, `no_entendi` o `pasar_al_dueno`.

## Reglas que cumple (ajustadas con Bri el 3 dic 2026)

**Persona nueva: preguntas cortas y cerradas, una a la vez.**

1. Saludo: "Bienvenida a *Bri Pilates – Movimiento Consciente*. ¿Te gustaría tener tu clase de cortesía? (sí/no)".
2. Día: solo los **dos próximos** lunes, miércoles o viernes, con fecha (domingo → lun/mié; martes → mié/vie;
   viernes → lun/mié).
3. Jornada: mañana o tarde.
4. Hora: en la mañana el horario es abierto para cortesías (6, 7, 8, 9 o 10 a. m.), aunque la clase esté llena; Bri
   las mueve después. En la tarde, las horas de la agenda.
5. Nombre y queda agendada, con el formulario. A Bri le llega el aviso.

Por WhatsApp **no se explica el servicio**: si pregunta, "Te agendo la cortesía y en la cortesía te cuento todo". Si
lo dice todo en un mensaje ("el lunes a las 8 de la mañana"), se salta lo que ya dijo. Lo obvio (sí, no, "el lunes",
"en la mañana", "a las 7") se entiende **sin gastar IA**; lo demás lo interpreta la IA y el programa sigue el orden.

**Clientas.**

- **Noche anterior, entre 7:00 y 7:30 p. m. (cada día a una hora distinta):** "Buenas noches… Paso para confirmar tu asistencia de mañana a las 6:00 a. m. Envíame un
  sí para confirmar o un no para reprogramar."
  - *Sí* → queda confirmada (✅ en el informe).
  - *No* → siempre se pregunta el motivo.
    - Salud propia (dolor, lesión) → qué tan fuerte y pasa a Bri para adaptar la clase.
    - Personal (aunque el enfermo sea un familiar) → frase de ánimo y se reprograma: día (los dos próximos), luego hora.
- **Sábado en la mañana:** "¿Te dejo las mismas clases y horarios de esta semana? sí/no". Sí → se agendan; no → qué
  días quiere.
- **Varias fechas en un mensaje:** se agendan todas las que tienen cupo.
- **Hora fuera de la agenda o llena:** "En este momento no tenemos disponibilidad en ese horario. Sin embargo, deseamos
  brindarte el mejor servicio, te conecto con la persona encargada" y pasa a Bri (las personalizadas las maneja ella).
- Agenda dentro de su paquete ("Llevas 2 de 4 clases este mes 💪"); si ya lo usó todo, pasa a Bri.

**Informe de la noche (entre 8:00 y 8:30 p. m., hora al azar), corto:** cortesías del día, quién reprogramó **y por qué**, salud, cancelaciones, y
quién viene mañana con ✅ a quien confirmó. **El sábado** trae además la semana que viene, día por día con quién viene, y
quién falta por contestar la pregunta de la semana (20 dic 2026). Cada mensaje programado sale **una sola vez al día**
aunque el bot se reinicie: la marca queda en `data/horas_al_azar.json`.

**Siempre:**

- Precios y cifras solo de la ficha y la agenda; si la IA inventa, se descarta.
- Las confirmaciones las escribe el programa con lo que de verdad quedó guardado.
- Menos de 2 horas para la clase: no cancela ni mueve sola; avisa a Bri.
- Nunca sin respuesta: con la IA caída avisa a Bri. Si piden a Bri, si se nota molesta o si no se entiende 2 veces
  seguidas, pasa el chat.
- Una pregunta cerrada sin responder vence: la de la noche a la hora de la clase, la del sábado a los 3 días.

## La asistente de Bri (20 dic 2026)

**En fácil:** Bri le escribe al bot desde su número, como a una secretaria, y el cambio queda hecho sin pasar por
Johan. La IA entiende el pedido y lo convierte en una orden; el programa la revisa y la aplica con las mismas funciones
del panel; a Bri le contesta con lo que de verdad quedó guardado.

| Bri escribe | Qué pasa |
| --- | --- |
| "Agéndale a Andrea todo el mes los lunes y miércoles a las 6 p. m." | Clases fijas entre dos fechas (cupo, Calendar, lista). No duplica. |
| "Pásale a Martha la clase del martes para las 8 a. m." | Mueve esa clase (22 dic 2026): reserva la nueva, cancela la vieja, libera el cupo y les avisa a las dos. Si la nueva está llena, no toca la vieja. |
| "Quítale a Andrea las clases de la semana que viene" | Cancela esas clases y libera los cupos. |
| "De ahora en adelante las clases son de lunes a sábado en los mismos horarios" | Cambia días y horas del horario; las clientas ya pueden pedir esos días. |
| "¿Cómo está el horario?" | Le muestra días y horas. |
| "Apágalo media hora en el número de Andrea" | El bot deja de contestarle a esa persona por ese tiempo y luego vuelve solo. |
| "En el número de Carlos apaga el bot indefinidamente" | Igual, hasta que Bri diga "préndelo". Si no es clienta, le pide el número. |
| "Préndelo otra vez con Andrea" | El bot le vuelve a contestar. |
| "ok", "gracias" | Nada (no gasta IA). |

- **Quién es Bri:** los números de "negocio" de Lion Platform o, si no hay, `business_admin_jids` de
  `config/businesses/pilates_clientas.json`: hoy los que terminan en **5015** y **4344**, los dos de Bri (confirmado por
  Johan el 20 dic 2026). Cualquier otro número sigue como clienta.
- **Si hay duda**, le pregunta a Bri (dos clientas con el mismo nombre, falta la hora, más de dos meses de una vez,
  un horario que quedaría vacío). Su respuesta se junta con el pedido de antes.
- **Lo que se quita del horario** no borra clases ya agendadas: se le avisa cuántas hay.
- **Apagar el bot en un chat** usa el mismo registro de chats silenciados del panel y de Lion Platform
  (`services/mutedStore.js`), ahora con vencimiento opcional. Apagado, el bot no contesta en ese chat; los
  recordatorios de clase sí le siguen llegando.
- Todo queda en el registro de auditoría (`owner_schedule_client`, `owner_cancel_client`, `owner_schedule_change`).
- **Términos:** *intérprete* = la IA que convierte el texto en una orden; *esquema* = la forma fija de esa orden;
  *validación* = el programa la revisa antes de tocar la base. Para recordarlo: la IA traduce, el programa firma.
- Código: `handlers/flows/pilates.owner.agent.js`; se llama desde el bloque de admins de `handlers/handler.js`.
  Se apaga con `PILATES_OWNER_AGENT=0` o con la IA apagada en Lion Platform. Prueba: `test_bri_asistente_duena.js`.

## Fechas equivocadas (20 dic 2026)

Caso real: "Agendar clase para viernes 19 de dic a las 6 am", escrito cuando ese día ya había pasado (y el 19 fue
sábado). Antes la IA no sabía qué día de la semana era cada fecha y lo mandaba a Bri como pregunta sin respuesta.

- La IA recibe un **CALENDARIO**: la semana pasada y las dos que vienen, con el nombre de cada día y cuáles ya pasaron.
- **Regla 4b**: pedir, mover o cancelar una clase nunca es "no_sabe". Si el día ya pasó o el día y el número no
  coinciden, casi siempre es una equivocación: le dice con cariño "creo que te refieres a este viernes 25" y le ofrece
  los cupos de ese día.
- El programa también lo revisa (`pastDateText` / `pastDateReply` en `pilates.agent.js`): si la cita ya pasó, ofrece el
  próximo día con ese nombre (a la misma hora si hay cupo). **Solo si insiste** en una fecha pasada, pasa a Bri.
- Si la IA trae una cita (día y hora) pero dijo "no_sabe", el mensaje se trata como de agenda.
- Prueba (IA simulada): `test_bri_fechas_pasadas.js`.

## Festivos (20 dic 2026)

Bri normalmente no da clase en festivo; ella decide abrir si varias personas lo piden (p. ej. 2 o más).

- **Cálculo sin internet**: `services/festivosColombia.js` (fijos, los que se corren al lunes y los de Pascua). No
  depende de una página ni de una librería, así que no falla si el servidor está sin conexión.
- **Sin cupos en festivo**: `getOfferedSlots` devuelve vacío y `nextClassDays` (cortesía) lo salta. El CALENDARIO de
  la IA lo marca "FESTIVO" y la regla 4c le dice que nunca lo ofrezca como día normal.
- **Si alguien lo pide**: "El *viernes 25 dic* es festivo (Navidad) y normalmente Bri no da clase ese día 😊 Ya le
  pregunto si lo abre y te cuento", con otros cupos. A Bri le llega "📅 Piden clase en festivo" con cuántas personas y
  quiénes. El chat sigue con la asistente.
- **Bri decide** desde su chat: "el 25 sí abro" (`abrir_festivo`) o "mejor no abro" (`cerrar_festivo`). Se guarda en
  el registro de eventos (`festivo_abierto` / `festivo_cerrado` / `festivo_pedido`), sin tabla nueva.
- `PILATES_FESTIVOS=0` apaga todo esto (los festivos vuelven a ser días normales).
- Prueba (IA simulada): `test_bri_festivos.js`.

## Días que Bri cierra del todo (23 dic 2026)

Johan: "que el bot de Bri no agende el 24, 25, 31 y 1". Un día cerrado no es un festivo: ese día no hay clase ni por
aforo. Lo maneja el módulo genérico de citas `services/diasCerrados.js` (conectado en `services/pilatesFestivos.js`).

- **De dónde sale**: (1) Bri desde su chat: "el 24 y el 31 no abro", "cierro del 24 al 1", "el 24 solo en la mañana"
  (`cerrar_dia`, con `jornada` o `cierres` para media jornada), "al final el 31 sí abro" (`abrir_dia`); se guarda en el
  registro de eventos (`dia_cerrado` / `dia_reabierto`, el detalle lleva `|manana` o `|tarde` si es media jornada).
  (2) La ficha `config/fichas/pilates_clientas.json`, bloque `cierres`. Gana lo último que dijo Bri.
- **Media jornada** (Bri, 23 dic 2026): `"jornada_cerrada": "manana"` (antes de las 12:00) o `"tarde"` (de las 12:00 en
  adelante; "noche" también es tarde). La parte que abre va con el horario normal, aunque sea festivo (Bri ya decidió ese
  día; no va por aforo). Días de Bri en la ficha: el 24 y el 31 dic solo mañana; el 25 dic y el 1 ene solo tarde.
- **Qué hace el bot**: no ofrece cupos en lo cerrado (`getOfferedSlots`, cortesía), la IA lo ve "CERRADO" o "CERRADO EN
  LA TARDE" en el CALENDARIO (regla 4d). En media jornada ofrece primero las horas de ese mismo día ("El *jueves 24 dic* en
  la tarde Bri no da clase (Nochebuena) 🎄 Ese día hay clase en la mañana: *5:00 a. m.*, … ¿Te sirve alguna?"). Si piden
  un día cerrado entero: "El *jueves 24 dic* Bri no da clase (Nochebuena) 🎄 Estos son los cupos más
  cercanos… ¿Cuál te queda mejor?". No anota a nadie ni le avisa a Bri (ella ya decidió).
- **Lo que ya estaba agendado** esos días no se borra solo: al cerrar, el asistente le dice a Bri quiénes tenían clase
  para que las mueva o cancele; la noche anterior no se pide confirmación de un día cerrado.
- **Confirmación del sábado**: si la semana que viene tiene un día cerrado, esa clase no se propone y se le cuenta a la
  clienta en una línea.
- Prueba (IA simulada): `test_bri_dias_cerrados.js`.

## Renovación del paquete (20 dic 2026)

Genérico para cualquier bot de citas con paquetes: lo que la dueña enseña vive en `services/renewalPolicy.js`
(`data/renovacion.json`, una llave por negocio; en pruebas solo memoria).

1. **Última clase**: "Llevas 12 de 12 clases de tu paquete. Con esta completas tu paquete". A Bri le llega "🎉 X completó
   su paquete" y, si aún no lo ha enseñado, 4 preguntas (valor, cómo pagan, si pagan antes, qué decirle a la clienta).
2. **Bri enseña** contestando en su chat: su asistente lo guarda con sus palabras (`ensenar_renovacion`).
3. **La clienta pide otra clase**: con lo enseñado, la asistente le dice cómo renovar y le pide el comprobante; a Bri le
   llega "🔁 X quiere renovar". Sin enseñanza, pasa a Bri como antes, con las preguntas.
4. **Bri revisa el pago** y escribe "X pagó, renuévale 12 clases" (`renovar_paquete`): el conteo empieza desde ese momento
   y a la clienta le llega "Bri confirmó tu pago y renovó tu paquete".

El bot nunca confirma un pago. Los avisos no llevan datos sensibles de la clienta. Prueba: `test_bri_renovacion_paquete.js`.

## Confirmación de la noche (21 dic 2026)

Entre 7:00 y 7:30 p. m. (hora al azar) cada clienta con clase mañana recibe:

> Buenas noches, Ana 🌙
> Mañana te espero en *Bri Pilates – Movimiento Consciente* a las *6:00 a. m.* 🧘‍♀️
> ¿Me confirmas? Escríbeme un *sí* o un 👍 y listo. Si no puedes, dime y la movemos 😊

- En clases redondas (5, 10, 15, 20, 25, 30, 40, 50…) agrega "🎉 Mañana es tu clase número 10, ¡qué constancia!".
- **La pregunta sale de la base, no de la memoria**: si contesta desde su @lid o después de un reinicio, igual queda
  confirmada (clase de las próximas 30 h, avisada y sin confirmar). Vence a la hora de la clase.
- Respuestas libres ("ahí estaré", "sí voy", "si señora"): las obvias sin IA, las demás las entiende la IA.
- Si pregunta otra cosa, se le contesta y la confirmación sigue abierta (no se le repite la pregunta).
- Una **reacción** 👍 sobre el mensaje no le llega al bot (por eso dice "escríbeme").
- Prueba: `test_bri_confirmaciones.js`.

## Lo que Bri escribe a mano en un chat (22 dic 2026)

Lo que Bri escribe desde el número del negocio en el chat de una clienta **no es una orden para el bot**: no agenda,
no mueve ni confirma nada. Para cambiar la agenda, Bri le escribe a su asistente desde 4344 o 5015 (por ejemplo
"Agéndale a Martha mañana martes a las 8 a. m.").

Si esa clienta tenía una pregunta pendiente, el bot sí aprende de la respuesta de Bri, pero solo si es **general**
(sirve para cualquiera). Si es **personal** (una cita, un pago, algo de esa persona), queda guardada como respondida
pero no se enseña a las demás. Si la IA no puede decidir, no se aprende. Archivo: `services/ownerReplyLearning.js`.
Prueba: `test_duena_respuesta_personal.js`.

## Clases que Bri agenda a mano (22 dic 2026)

- Antes de decir "no hay cupo" o de agendar, el bot mira el **calendario de Bri**: si a esa hora hay un evento con el
  nombre de la clienta (puesto a mano por Bri), le confirma "¡Sí! Ya tienes tu clase…" y no la pasa a Bri.
- Un evento con el nombre de otra persona no cuenta. Si el calendario no responde, el bot sigue como antes.
- Para que funcione, el evento de Bri debe llevar el **primer nombre** de la clienta (como "Pilates Patricia").
- **Enlace de Meet**: unos 10 min antes de la clase el bot manda el enlace. Si no lo encuentra, a la clienta le dice
  que Bri se lo manda en un momento y a Bri le avisa.
- Prueba: `test_bri_clase_a_mano.js`.
- **Permiso de Google de Bri (29 dic 2026):** si vence, el bot sigue con la cuenta de servicio y avisa a Johan por
  Jarvis. Para que no venga a los 7 días, la app de OAuth va "En producción": `docs/PERMISO_GOOGLE_DUENA.md`.

## Horario, tono, festivos y clases a mano (22 dic 2026)

- **Horario:** L-V 5, 6, 7, 8 y 9 a. m. y 5 y 6 p. m.; sábado 7, 8 y 9 a. m. y 5 y 6 p. m.; 6 por clase. Se aplicó una vez
  en la base; Bri lo sigue cambiando con su asistente ("de ahora en adelante…") o desde el panel.
- **Tono:** nada de "no hay disponibilidad". Hora fuera del horario o llena: el bot ofrece los horarios disponibles y dice
  que pronto se amplían; si la clienta vuelve a pedir esa hora, "Le pregunto a Bri si te puede abrir ese horario" y pasa
  a Bri.
- **Festivos:** se abren por aforo. La clienta queda anotada; a Bri le llega "Van 3 de 6". Bri: "el 25 sí abro" → el bot
  les avisa a las anotadas.
- **Clases que Bri pone a mano** en su calendario (evento con Meet o que diga "pilates"/"clase", con el nombre de la
  clienta): cada 10 min el bot las copia a su base. Reciben la confirmación de la noche y el enlace de Meet de SU evento,
  y cuentan en el cupo y en el paquete. Si Bri borra el evento, se quitan. Si el nombre es de varias clientas, el bot le
  pide a Bri el nombre completo. Apagar: `PILATES_CALENDAR_IMPORT=0`.
- Pruebas: `test_bri_calendario_a_mano.js`, `test_bri_festivos.js`, `test_pilates_agente.js` (5).
- **Aviso a Bri:** estas novedades le llegan una sola vez a sus números al arrancar el bot (`services/pilatesOwnerNews.js`,
  `test_bri_novedades.js`). Para una novedad futura se agrega otra entrada con su propio id.

## Horario cargado

Lunes, miércoles y viernes. Las clases van de 6 a 10 a. m., pero por ahora solo hay cupos a las **6:00** y a las **7:00**.
Son 6 cupos por clase hasta que Bri confirme el número real. Las clases son virtuales y duran 1 hora. El plan cuesta
**$400.000 por 4 clases al mes**.

## En Oracle

```bash
bash ~/lion-stack/saas-bot/deploy/oracle/bri_bot.sh 573000001202   # número de pruebas
bash ~/lion-stack/saas-bot/deploy/oracle/bri_bot.sh 57XXXXXXXXXX   # después, el de Bri
```

- Corre en un contenedor aparte (`-p lion-bri`, servicio `bri-bot`) con el puerto de estado **8098**. El script revisa
  que el puerto esté libre.
- Crea el negocio y el bot en Lion Platform (si no existen) y muestra el **código de 8 letras** para vincular.
- Al cambiar de número, cierra la sesión vieja y pide un código nuevo.
- La escucha (`escucha_bri.sh`, puerto 8097) es aparte y puede vivir en el mismo número: WhatsApp acepta hasta 4
  dispositivos vinculados.

## Pendiente con Bri

Cupo máximo por clase, horarios de la noche, embarazadas y lesiones, tiempo para cancelar, plataforma de la clase,
condiciones de la cortesía, valor del servicio exclusivo, datos de pago, preguntas frecuentes y su correo.
