# Agentes de citas: lecciones aprendidas

Johan, 22 dic 2026: "Toda esa información, como son para citas, debe quedar en el repositorio para todos los agentes
que vengan para citas". Este archivo es eso: lo que aprendimos con el bot de Bri Pilates (el primer agente de citas)
para que cualquier agente nuevo de citas (estudio, consultorio, peluquería…) nazca sin estos errores.

Cada lección dice qué pasó, la regla y dónde está hecha hoy (para copiarla o generalizarla).

En fácil: es la lista de "esto ya nos pasó, que no vuelva a pasar".

## 1. La dueña también agenda por fuera del bot

- **Qué pasó (Patricia, 22 dic):** ya tenía su clase de las 6 p. m., puesta a mano por Bri en su Google Calendar. La
  pidió otra vez y el bot le dijo "no tenemos disponibilidad", porque esa clase no estaba en la base del bot.
- **Regla:** antes de negar un cupo o de agendar, revisar también el calendario de la dueña. Si a esa hora hay una cita
  con el nombre de la persona, es suya: confirmarla, no negarla ni duplicarla. La dueña debe poner el nombre de la
  persona en el evento.
- **Dónde:** `services/calendarService.js#findClientEvent`, `handlers/flows/pilates.agent.js` (PR #309).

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

## 7. Cupo por cita

- **Hoy:** cada clase de Bri admite 6 personas (Bri, 2 dic 2026; Johan lo confirmó el 22 dic). El bot no deja pasar de
  ahí. Las citas que la dueña pone a mano en su calendario **no** se cuentan en ese cupo.
- **Regla para agentes nuevos:** el cupo lo dice la dueña y se guarda en el horario (no en el código). Si la dueña agenda
  por fuera del bot, esas citas también deberían ocupar cupo.

## 8. Fechas que la persona dice mal, festivos y horarios

- Una fecha pasada casi siempre es un error: se le ofrece el próximo día con ese nombre. Solo si insiste, a la dueña.
- Festivos de Colombia calculados sin internet; ese día no se ofrece salvo que la dueña lo abra.
- La confirmación de la noche sale en una franja fija (Bri: 7:00 a 7:30 p. m.) y no más tarde (Johan, 22 dic: "no debe
  llegar muy tarde").
- **Dónde:** `services/festivosColombia.js`, `services/pilatesFestivos.js`, `services/pilatesDayBeforeReminders.js`.

## 9. Cómo se prueba un caso real

1. Reproducir el caso en una prueba con **IA simulada** y datos de prueba (nunca nombres ni números reales).
2. Ver que con el código viejo la prueba da el mismo mensaje que recibió la persona.
3. Arreglar y ver la prueba en verde. Ejemplos: `test_bri_clase_a_mano.js`, `test_bri_asistente_duena.js` (casos 14 y 15),
   `test_espera_humana.js` (3b).
