# Demo del agente de citas para consultorios odontológicos (20 dic 2026)

**Pedido de Johan (20 dic 2026, por voz):** "necesitamos un agente para un consultorio odontológico… que le diga qué
días, que vuelva a agendar, que le explique: hola, soy el de la demo… todo lo que hemos aprendido con este bot lo
pasemos al negocio de esa persona… reportes todos los días, quizá también un agente de marketing… y vamos a dejar un
número para las demos."

## En fácil

Es la **recepción por WhatsApp** de un consultorio de ejemplo (*Consultorio Odontológico Sonrisa*). Un dueño de
consultorio le escribe al número de demos y la prueba como si fuera un paciente: pide una limpieza, la mueve, la
cancela, pregunta precios. El asistente agenda de verdad, sin cruzar citas, y le muestra al que prueba el aviso que le
llegaría al consultorio. Con **reporte** ve el resumen que el dueño recibe cada noche.

Por dentro es el mismo cerebro del bot de Bri Pilates (la IA entiende, el programa firma), pero para **citas de una
persona a la vez**: cada servicio dura distinto y lo hace un profesional distinto. **Negocio nuevo = ficha nueva**:
una barbería o un centro de estética se montan cambiando `config/fichas/<negocio>.json`, sin código.

**Términos (para la entrevista):**

| Término | Qué es | Truco para recordarlo |
|---|---|---|
| Agente | IA que decide qué hacer (agendar, mover, pasar al consultorio) | el *agente* actúa |
| Herramienta (*tool*) | La acción real que hace el programa (guardar la cita) | la IA habla, el programa firma |
| Grounding | La IA solo dice datos que están en la ficha o en la agenda | con los pies en la *tierra* (ground) |
| Choque de horarios (*overlap*) | Dos citas del mismo profesional que se pisan | dos personas en la misma silla |
| Recordatorio (*reminder*) | Mensaje el día antes con "¿confirma? sí/no" | baja las inasistencias (*no-shows*) |
| Recall | Invitar a volver (limpieza cada 6 meses) | *re-call* = volver a llamar |
| Habeas Data | Derecho a saber, corregir y borrar tus datos (Ley 1581 de 2012) | "tus datos son tuyos" |

## 1. Lo que necesita un consultorio odontológico (investigación)

- **Citas de una persona a la vez, con duración distinta por servicio.** Referencias de tiempos: valoración 15 a
  30 min, limpieza (profilaxis) unos 45 min, control de ortodoncia unos 20 min, urgencia unos 20 a 30 min, resina
  unos 60 min ([Minsal Chile, criterios de programación odontológica](https://www.minsal.cl/wp-content/uploads/2026/09/10-RPE-Criterios-tecnicos-para-la-programacion-de-actividades-odontologicas-en-APS-y-Especialidades.pdf)).
  En la ficha cada servicio trae su `duracion_min`.
- **Varios profesionales** (general, ortodoncista…), cada uno con su propia agenda.
- **Horario partido** (mañana y tarde, con almuerzo) y sábados medio día; domingos y festivos cerrado.
- **Valoración** como primera cita: el valor de casi todos los tratamientos se da después de revisar al paciente.
- **Recordatorio el día antes y confirmación**: es lo que más baja las inasistencias.
- **Urgencias**: dolor, diente roto, inflamación. El chat no evalúa síntomas: avisa al consultorio y ofrece la
  primera hora, o manda a urgencias si es grave ([Aurora Inbox, chatbot para clínicas dentales](https://www.aurorainbox.com/chatbot-clinicas-dentales-whatsapp/)).
- **Niños**: la cita va a nombre del niño y viene con un adulto responsable.
- **Convenios** (EPS, prepagada) y **medios de pago**: cambian por consultorio, van en la ficha.
- **Recall**: invitar a la limpieza cada 6 meses (es el "agente de marketing" del pedido, fase 2).

## 2. Riesgos y cómo los cubre la demo

> Esto no es asesoría jurídica. Antes de un consultorio real, el consultorio revisa su política de datos con su
> asesor.

| Riesgo | Cómo se cubre |
|---|---|
| Que el bot dé un diagnóstico o recete | Regla 3 del prompt y un candado en el programa: si la respuesta trae un medicamento, una dosis o "tómese…", se descarta y se pide otra (`CLINICAL_ADVICE_RE`). |
| Una urgencia que se quede esperando | La IA marca `urgencia`. Grave: la indicación de la ficha (urgencias, línea 123) y pasa al consultorio. Dolor o diente roto: aviso con prioridad y las primeras horas de "Urgencia". Con la IA caída, el mensaje de respaldo también trae la indicación de urgencias. |
| Datos de salud = datos sensibles ([Ley 1581 de 2012](https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=49981), Decreto 1377 de 2013) | El bot no pregunta síntomas ni historia médica: solo servicio, día, hora y nombre. Antes de la primera cita pide la autorización (sí/no) y guarda la fecha en la cita (`consentAt`). Con "no", no guarda nada y pasa al consultorio. "Borren mis datos": olvida su memoria y el consultorio recibe la solicitud. El registro del día guarda qué pasó, nunca lo que escribió el paciente. |
| Historia clínica (Resolución 1995 de 1999) | El bot no la toca ni la pide. |
| Mensajes comerciales ([Ley 2300 de 2023](https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=213990)): lunes a viernes 7 a. m. a 7 p. m., sábados 8 a. m. a 3 p. m., nunca domingos ni festivos | Los recordatorios son de servicio, pero igual salen entre 5:30 y 6:15 p. m. y nunca domingos ni festivos. El recall de marketing (fase 2) tiene que respetar esa franja. |
| Inventar precios u horas | Grounding: cifras solo de la ficha y la agenda. Los tratamientos sin precio dicen "lo da el odontólogo en la valoración". Las horas libres las calcula el programa. |
| Cruzar dos citas | `bookingStore` revisa el choque por profesional y por duración, también al mover una cita. |
| Cancelar a última hora por chat | Con menos de `horas_minimas_para_cambiar` (4 en la demo), no cancela ni mueve solo: pasa al consultorio. |
| Perder un paciente | Pide una persona o se molesta → consultorio. No se le entiende 2 veces → consultorio. Pregunta fuera de la ficha → la anota, avisa y la aprende cuando el consultorio responde. |
| Política de Meta contra chatbots genéricos (ene 2026) | Es un agente de un rubro concreto (citas de un consultorio), no un chat general. |
| Bot contra bot | El freno que ya existe (`docs/FRENO_BOT_CONTRA_BOT.md`) aplica igual. |

## 3. Requisitos

### Funcionales

- **RF-CIT-01 — Agendar:** el paciente pide servicio, día y hora en sus palabras; el agente agenda en una hora libre
  real del profesional de ese servicio, con su duración.
- **RF-CIT-02 — Reagendar y cancelar** sus citas, con el límite de horas de la ficha.
- **RF-CIT-03 — Ver sus citas.**
- **RF-CIT-04 — Fechas:** calendario con nombre de cada día; fecha pasada → propone el próximo día con ese nombre;
  festivos de Colombia y días sin atención no se ofrecen.
- **RF-CIT-05 — Su propia cita:** "¿sí quedé para mañana?" se confirma, no crea otra.
- **RF-CIT-06 — Autorización de datos** antes de la primera cita (sí/no), con la fecha guardada.
- **RF-CIT-07 — Urgencias:** grave → indicación y consultorio; prioritaria → aviso y primeras horas.
- **RF-CIT-08 — Nada clínico:** ni diagnósticos, ni medicamentos, ni dosis.
- **RF-CIT-09 — Recordatorio del día antes** con "sí/no": sí → confirmada; no → aviso al consultorio y le ofrece
  moverla. El sábado recuerda las del lunes.
- **RF-CIT-10 — Reporte diario al dueño:** citas agendadas, movidas y canceladas, urgencias, chats que pasaron,
  preguntas sin respuesta, quién avisó que no viene, y quién viene mañana con ✅ a quien confirmó. Si no pasó nada,
  no se manda.
- **RF-CIT-11 — Avisos al consultorio** de cada cita nueva, movida, cancelada, urgencia y pregunta sin respuesta,
  con el enlace al chat.
- **RF-CIT-12 — Demo:** se presenta una vez; a Johan le llega quién la prueba; quien prueba ve cada aviso como le
  llegaría al consultorio; *reporte* muestra el reporte del dueño; si pregunta cómo tenerlo en su consultorio, pasa a
  Johan.
- **RF-CIT-13 — Borrar mis datos.**

### No funcionales

- **RNF-CIT-01 — Negocio nuevo = ficha nueva** (servicios, duración, profesional, horario por día). Sin código.
- **RNF-CIT-02 — Pruebas con IA simulada** (`test_citas_agente.js`, 61 comprobaciones). Ninguna gasta tokens.
- **RNF-CIT-03 — Multitenant:** las citas van bajo la llave del negocio (`BUSINESS_KEY`).
- **RNF-CIT-04 — No toca a Bri:** el agente de Bri y `pilatesStore` no cambian.
- **RNF-CIT-05 — Mensajes cortos:** máximo 3 frases y 300 letras; la confirmación la escribe el programa.

## 4. Lo que se le pide al consultorio para montarlo de verdad

1. Nombre del consultorio, dirección y cómo llegar.
2. Horario por día (con la hora de almuerzo) y si atiende sábados o festivos.
3. Profesionales y qué servicios hace cada uno.
4. Servicios: nombre, duración y valor (o "lo da el odontólogo en la valoración").
5. Convenios (EPS, prepagada) y medios de pago.
6. Con cuántas horas de anticipación se puede cancelar o mover por chat.
7. Qué hacer con una urgencia (teléfono del consultorio, a partir de qué hora va a urgencias).
8. Su política de tratamiento de datos (el enlace o el texto) y quién responde las solicitudes de borrado.
9. Los números que reciben los avisos y el reporte.
10. Preguntas frecuentes y el tono (de usted o de tú).
11. El número de WhatsApp del consultorio (o uno nuevo solo para el asistente).

## 5. Agente de marketing (fase 2, no está construido)

Recall: cada día, los pacientes cuya última limpieza fue hace 6 meses o más reciben una invitación corta, dentro de la
franja de la Ley 2300 y solo si autorizaron recibir mensajes. Más adelante: campañas de temporada (blanqueamiento
antes de diciembre) con el agente de redes de AGentVents. Se construye cuando un consultorio real lo pida.

## 6. Cómo probarlo

**Sin WhatsApp (IA simulada):** `node test_citas_agente.js`.

**Con el número de demos** (lo hace Johan; depende del PR 290, "bots en Evolution"):

1. Consigue el número para las demos (una SIM nueva; nunca el 313 ni el de Bri).
2. En Evolution (Oracle), crea la instancia, por ejemplo `demo302`, con `groupsIgnore: true`, `readMessages: false`
   y `alwaysOnline: false`, y vincula el número con el código que da Evolution.
3. En el servidor, crea `.env.demo-odontologia` (nunca en el repo):
   ```
   BUSINESS_KEY=demo-odontologia
   CITAS_AI_AGENT=1
   WA_TRANSPORT=evolution
   EVOLUTION_URL=http://127.0.0.1:8090
   EVOLUTION_APIKEY=...
   EVOLUTION_INSTANCE=<instancia>
   EVOLUTION_WEBHOOK_TOKEN=...      # openssl rand -hex 24
   LION_STATUS_PORT=8105            # registrado en config/ports.json como bot-demo-odontologia
   LION_STATUS_TOKEN=...
   ```
4. Revisa el puerto: `node scripts/check-ports.js --app bot-demo-odontologia`.
5. Conecta el webhook de Evolution al bot (paso 5 de `docs/BOT_EN_EVOLUTION.md`, con el puerto 8105).
6. Arranca el bot como dice `docs/BOT_EN_EVOLUTION.md` (paso 6) con `BUSINESS_KEY=demo-odontologia`.
7. Pruébalo **desde un número que no sea el 313**: el 313 es el "consultorio" de la demo (le llegan los avisos) y los
   números de admin nunca se atienden como paciente. Prueba: saludar, pedir una limpieza, decir el nombre, aceptar
   los datos, mover la cita, preguntar "qué me tomo para el dolor" (no debe recetar), decir que se partió un diente,
   y escribir *reporte*. Las respuestas con IA real las paga esa prueba.

## 7. Archivos

| Archivo | Qué hace |
|---|---|
| `v2/citas.agent.js` | El agente: prompt, validación (grounding y candado clínico), herramientas, urgencias, autorización de datos, demo |
| `v2/citasAgenda.js` | Servicios, duración, profesionales, horario por día, festivos, horas libres sin choques |
| `v2/citasReporte.js` | Recordatorio del día antes y reporte diario del dueño (hora al azar, una vez al día) |
| `v2/citasEventos.js` | Lo que pasó en el día (sin textos del paciente), para el reporte |
| `handlers/flows/citas.flow.js` | La puerta del flujo y el arranque de lo programado |
| `handlers/agent/agentRegistry.js` | `CITAS_AI_AGENT=1` enciende el agente en cualquier negocio de citas |
| `services/bookingStore.js` | Ahora guarda también `consentAt`, `notes` y `confirmedAt` (opcionales) |
| `config/fichas/demo-odontologia.json` | La ficha del consultorio de ejemplo |
| `config/businesses/demo-odontologia.json` | El negocio de la demo (avisos al 313) |
| `test_citas_agente.js` | 61 comprobaciones con IA simulada |
