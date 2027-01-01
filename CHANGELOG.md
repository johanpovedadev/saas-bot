# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/); versiones según
[SemVer](https://semver.org/lang/es/). Los detalles de cada cambio están en el mensaje de su commit.

## [Sin publicar]

### Agregado

- **Jarvis ve los reels de prueba de hoy y si el WhatsApp propio de cada bot está conectado** (Johan, 1 ene 2027:
  "Jarvis está un poco perdido"; le dijo que no se había publicado nada y que Bri estaba desconectada). Orden nueva
  `lion-ctl.sh reels` (`deploy/oracle/lion-ctl-reels.py`): lee la libreta de la agenda de AGentVents (selección del
  día, filas fijas, qué salió con su id de Instagram, qué espera su hora o la voz, qué se frenó y por qué) y la bandeja,
  y la entrega en JSON. Solo lectura: no publica, no llama a Meta, no gasta IA y del `.env` solo lee
  `REELS_PROGRAMADOS_AUTO` y `SELECTOR_REELS`. Además, `lion-ctl.sh resumen` pregunta el `/status` de cada bot y trae
  `whatsapp_conectado` (su sesión propia; el agente de Bri no usa la instancia `bri302` de Evolution). Si el bot no
  contesta, el dato queda `null`, nunca "desconectado" inventado. Pruebas en `bot-wasap/test_lion_ctl.js`.

- **Vista previa del primer reporte semanal de Bri, solo para Johan** (Johan, 31 dic 2026: "pruébalo... para el
  primer reporte, más o menos con los datos... me lo envías a Jarvis"). Antes del primer reporte que le llega a Bri
  (domingo 3 ene 2027, 10 a 10:30 a. m.), el bot le manda a Johan una sola vez por Telegram (Jarvis) cómo va el reporte
  con los datos reales de la semana en curso. A Bri no le llega nada. Solo lectura, sin IA. Se apaga con
  `PILATES_WEEKLY_PREVIEW=0` (`services/pilatesWeeklyValue.js`).

- **Leo con dos versiones: la normal y la de agente, que es paga** (Johan, 28 dic 2026: "vamos a manejar dos
  versiones, la de normal que manejamos ahorita y la de agente. La de agente va a ser paga"; regla 16c). La versión
  normal no cambia. La de agente (`services/financeAgent.js`) primero consulta los datos reales del usuario (saldo,
  gastos por categoría, meta, movimientos, préstamos; máximo 2 vueltas) y después responde o actúa; lo que guarda
  sigue anclado al mensaje y las cifras de su respuesta salen de los datos. Quién la usa lo decide
  `services/financeEdition.js`: plan basic/master vigente (`/set_tier`) o el administrador, con el interruptor
  `LEO_AGENTE_PAGO` (apagado por defecto; `admin` = solo Johan; `1` = Johan y planes pagos). Los 15 días de IA gratis
  siguen en la versión normal. Con la IA caída, responde la versión normal.
- **Leo para negocios, dentro de la versión de agente** (Johan, 28 dic 2026: "si ya tiene negocios, entonces la idea
  es que pueda subir facturas… como la contabilidad"). Al entrar, Leo pregunta una vez si es personal o para su
  negocio; con negocio pide el nombre, y se cambia después con "pasame a mi negocio" / "volvamos a lo personal". La
  foto de una factura se lee (proveedor, NIT, número, fecha, subtotal, IVA, total), la persona dice si fue compra o
  venta y queda en el cuaderno del negocio, aparte de la plata personal; avisa si ya estaba. Resumen del mes con
  ventas, compras, resultado e IVA (`services/financeBusiness.js`). Fuera de esta etapa: factura electrónica DIAN,
  impuestos, estados financieros y facturas en PDF.
- **Inventario del negocio** (Johan, 28 dic 2026: "es una mamera ponerse uno a grabar iPhone 12, iPhone 13, color
  azul…"). Por mensaje o audio: "llegaron 3 iPhone 13 azules a 1.200.000", "vendí 1 iPhone 13 azul en 1.500.000".
  Antes de restar revisa que haya y que no sean dos productos parecidos; avisa cuando algo se está acabando (mínimo
  configurable) y, con precio, la compra o la venta también queda en las cuentas del negocio
  (`services/financeInventory.js`). El módulo Django `inventario/` es un esqueleto vacío y no se usó.
- Pruebas: `test_finance_agente_pago.js` y `test_finance_agente_negocio.js` (IA simulada).
- **Cola de mensajes con Redis en el bot de Bri Pilates** (Johan, 28 dic 2026: "de una vez meterlo al proyecto").
  Cada mensaje se apunta en Redis antes de atenderlo y se tacha al terminar: si el bot se reinicia a mitad de una
  respuesta, al volver la retoma; un mensaje repetido no se contesta dos veces (Redis recuerda el id 3 días, antes la
  lista en memoria se borraba completa al pasar de 1000); si falla antes de responder se reintenta a los 2 s y a los 8 s;
  lo que ya no se puede contestar solo (más de 6 h, o WhatsApp ya no lo tiene) le llega a la dueña con el link al chat.
  No guarda el texto de las alumnas. Si Redis no está, el bot atiende igual que antes. Apagada por defecto
  (`COLA_MENSAJES=redis`); en Bri, Redis corre en su propio contenedor `bri-redis` sin red ni puerto (socket Unix),
  topado en 64 MB. Cliente RESP propio sin dependencias (`services/redisMini.js`) porque el servidor no reinstala
  `node_modules` solo. `services/colaMensajes.js`, guía `bot-wasap/docs/COLA_MENSAJES.md`, lección 11 en
  `docs/AGENTES_DE_CITAS_LECCIONES.md`, prueba `test_cola_mensajes.js`.
- **Reporte semanal de valor para todos los agentes de citas** (Johan, 28 dic 2026, por llamada: "desde el día que lo
  instalamos hasta hoy llevamos tantos mensajes en tantos chats, y lo que tú dices del dinero recuperado"). Cada
  domingo entre 10:00 y 10:30 a. m. el dueño recibe el recibo de su semana: citas agendadas, recordadas y confirmadas
  (inasistencias evitadas), movidas en vez de perdidas, espacios liberados a tiempo, mensajes respondidos y en cuántos
  chats, la plata que valen esas citas y el total desde que se instaló el agente. La plata solo sale con un valor que
  dio el negocio (precio del servicio en la ficha, `reporte_valor.valor_por_cita` o `REPORTE_VALOR_POR_CITA`): no se
  inventa. Plantilla: `v2/citasValorSemanal.js` (apagar con `CITAS_REPORTE_SEMANAL=0`); cálculo compartido:
  `services/valorAgente.js`; lección 8e en `docs/AGENTES_DE_CITAS_LECCIONES.md`. Prueba: `test_reporte_valor_agente.js`
  (32, sin IA ni red).
- **El reporte semanal de Bri suma mensajes, chats y plata.** La línea de conversaciones dice también cuántos mensajes
  respondió y en cuántos chats ("💬 Atendí 8 conversaciones: 25 mensajes respondidos en 6 chats"), cierra con el total
  desde que empezamos y, cuando Bri diga cuánto vale una clase (en su ficha privada o `REPORTE_VALOR_POR_CITA`), la
  plata de las clases pagas agendadas y de las movidas. Hoy su ficha no tiene ese valor, así que la plata no sale.
  Historial: `conversationStore.firstReplyAt` (fecha de la primera respuesta). `.privado.json` acepta `reporte_valor`.

### Corregido

- **El reporte semanal de Bri ya no cuenta como suyas las clases que Bri puso a mano en su calendario.** El bot las
  copia a su base para mandarles confirmación y enlace (`cal_...`), pero no las agendó él: antes sumaban en "📅 Agendé
  N clases por ti" y en el tiempo ahorrado.

- **El link de Meet de Bri ya no se pierde cuando vence el permiso de Google** (Johan, 29 dic 2026: "el link del Meet"
  y "la idea sería dejarlo pero por mucho tiempo"). Si Google rechaza el permiso de la dueña (`invalid_grant`, la app
  de OAuth en modo Prueba lo borra a los 7 días), el bot sigue con la cuenta de servicio, encuentra el Meet de su
  evento y avisa a Johan por Jarvis una vez con los pasos. Cuando ella vuelve a autorizar, el bot usa el permiso nuevo
  sin reiniciarse (antes se quedaba con el viejo). Guía para dejarlo sin vencimiento:
  `bot-wasap/docs/PERMISO_GOOGLE_DUENA.md`. Lección 12 en `docs/AGENTES_DE_CITAS_LECCIONES.md`. Prueba:
  `test_bri_permiso_google.js`.

## [1.14.0] - 2026-12-27

### Agregado

- **Leo: tres ideas de Kebo** (Johan, 23 dic 2026: "actualiza leo con esos temas"). Kebo es una app de finanzas de
  código abierto (kebo-ai/kebo, Apache 2.0); se tomaron ideas, no código. Novedad 1.13.0 en el informe de la noche.
  - **Presupuesto por categoría**: _presupuesto comida 400 mil_, _mis presupuestos_, _quitar presupuesto comida_, sin
    IA y también en el plan Gratis. Barra del mes (en modo privado solo el porcentaje) y un aviso, una sola vez, al
    80 % y al 100 %, sin culpa. Se guarda cifrado. `services/financeBudgets.js`, prueba `test_finance_presupuestos.js`.
  - **Biblioteca de Leo**: 9 fichas para aprender de plata (fondo de emergencia, 50/30/20, CDT, interés compuesto,
    salir de deudas, ahorrar con poco, gastos hormiga, vivienda, mentalidad) en `bot-wasap/config/leo-biblioteca/`.
    _aprender_, _enseñame de deudas_ o _¿qué es un CDT?_ responden con la ficha tal cual, con el aviso de que Leo no es
    asesor financiero. Con IA, la herramienta `aprender` solo escoge la ficha (no redacta). Johan puede sumar las suyas
    copiando una (README de la carpeta). `services/financeLibrary.js`, prueba `test_finance_biblioteca.js`.
  - **Categorías de una lista cerrada**: la IA escoge la categoría de la lista (`enum`); si escribe otra
    ("Alimentación"), se traduce, y si no se puede, se usan las palabras clave. Lo que el usuario le enseñó a Leo para
    un comercio gana. `services/financeCategories.js`, prueba `test_finance_categorias.js`.

- **Demo de odontología como agente** (Johan, 26 dic 2026: "arranca con la demo"; regla 16c). La autorización de
  datos y la confirmación del recordatorio las entiende la IA ("sip", "de una", "👍 listo"); las listas de palabras
  quedan de respaldo con la IA caída. La IA puede consultar las horas libres reales de cualquier día para un servicio
  (`ver_horas`) y sus citas (`mis_citas`) antes de responder. Caso 21 de `test_citas_agente.js` (IA simulada).
- **Creador de agentes de citas en un mensaje** (Johan, 26 dic 2026: "quiero generar esto para Lion IA, más fácil que
  lo fácil", tras ver la historia de Dapta). El dueño cuenta su negocio en un mensaje y `v2/creadorAgente.js` arma la
  ficha del agente de citas y la configuración del negocio, con la lista de lo que falta preguntar. La IA propone y el
  programa firma: borra precios que el dueño no escribió, descarta horarios que no existen, no guarda celulares, pasa
  la ficha por `businessCard.validate` y no pisa un negocio que ya existe. Desde la consola:
  `node scripts/crear_agente.js --clave <negocio> --archivo mensaje.txt [--guardar]` (una llamada a la IA real por
  negocio). Detalle en `bot-wasap/docs/CREADOR_DE_AGENTES.md`. Prueba: `test_creador_agente.js` (42, IA simulada).
- **Bot de Bri como agente** (Johan, 26 dic 2026: "necesito que sea un agente, no tanto de flujo… que mire cuántas
  clases le quedan y ahí sí agende"; regla 16c). Las preguntas pendientes ya no se deciden con listas de palabras: la
  IA entiende con el contexto y el programa aplica (las listas quedan de respaldo con la IA caída). La IA puede
  consultar antes de responder: cupos de cualquier día, clases que le quedan en un mes y sus clases. Mover una clase
  ya no agenda otra por error, y si la pasa a un mes sin clases disponibles se le dice antes. Prueba:
  `test_bri_agente_lenguaje_natural.js` (IA simulada).
- **Interruptor del agente de prospectos para Lion Platform** (Johan, 23 dic 2026: "que pueda entrar y prenderlo
  desde allí"). La escucha del 313 responde `GET/POST /agente-prospectos` con el mismo token de `/status` y la misma
  forma que `/grupos` del lector de grupos (`{ok, disponible, prendido, motivo}`). El estado se guarda y sobrevive
  reinicios; si falta la llave de IA, el Telegram o Evolution, queda "no disponible" con el motivo. Sigue apagado.
- **Lector de grupos de la escucha** (Johan, 23 dic 2026: "que me saquen esos datos importantes"). La escucha por
  Evolution lee **todos los grupos** ("la idea es que miren todos los grupos"), menos los de `GRUPOS_EXCLUIR_313`,
  cifrados, sin teléfonos ni autor, por 7 días, y una vez al día (17:45) la IA saca **primero las ofertas** (trabajo y oportunidades, "lo más importante" según
  Johan), luego posibles clientes para **todos sus negocios**, herramientas, eventos e ideas, y **va aprendiendo** (no
  repite lo ya contado y sabe qué suele salir en cada grupo). Va al
  cartero como resumen (sección "Grupos de tecnología del 313"), sin canal nuevo. **Queda prendido** ("el de escucha sí lo vamos a dejar
  prendido"): al arrancar le dice a Evolution que avise de grupos. Interruptor para Lion Platform: `GET/POST /grupos`
  en la escucha (mismo token que `/status`). Sirve para otro número en
  su propio contenedor. Pasos en `bot-wasap/docs/GRUPOS_LECTOR.md`. Prueba: `test_grupos_lector.js` (53, IA simulada).
- **Días que el negocio cierra del todo, para todos los agentes de citas** (Johan, 23 dic 2026: "que el bot de Bri no
  agende el 24, 25, 31 y 1"). `services/diasCerrados.js`: un día cerrado no se ofrece ni por aforo, no anota a nadie y
  ofrece el cupo más cercano ("El *jueves 24 dic* Bri no da clase (Nochebuena) 🎄 Estos son los cupos más cercanos…").
  La dueña cierra o reabre desde su chat ("el 24 y el 31 no abro", "al final el 31 sí abro"); al cerrar, le dice quiénes
  ya tenían clase. Sin confirmación de la noche en un día cerrado y fuera de la propuesta del sábado. También media jornada
  (`jornada_cerrada`: "manana" o "tarde"): la parte que abre va con horario normal, aunque sea festivo, y a quien pide la
  parte cerrada se le ofrecen las horas de ese día. Días de Bri (confirmados el 23 dic): el 24 y el 31 solo mañana; el 25
  y el 1 solo tarde. Lección 7d en
  `docs/AGENTES_DE_CITAS_LECCIONES.md`. Prueba (IA simulada): `test_bri_dias_cerrados.js`.
- **Demo del agente de citas para consultorios odontológicos** (20 dic 2026, pedido de Johan). Un agente de citas
  1:1 genérico (`v2/citas.agent.js`) que agenda, mueve y cancela de verdad según la duración y el profesional de cada
  servicio, sin cruzar citas. Trae lo aprendido con Bri (calendario, festivos, fechas pasadas, su propia cita, paso a
  una persona) y lo propio de un consultorio: nada de medicamentos ni dosis (se descarta la respuesta), urgencias al
  consultorio o a la línea 123, autorización de datos antes de la primera cita (Ley 1581), recordatorio del día antes
  con sí/no y reporte diario al dueño. En modo demo se presenta, avisa a Johan quién la prueba, muestra cada aviso
  como le llega al consultorio y *reporte* enseña el reporte del dueño. Negocio nuevo = ficha nueva
  (`config/fichas/demo-odontologia.json`). Se enciende con `CITAS_AI_AGENT=1`. Puerto 8106. Investigación, riesgos,
  requisitos y pasos del número de demos: `bot-wasap/docs/DEMO_ODONTOLOGIA.md`. Prueba: `test_citas_agente.js`.
- **Agente de prospectos del 313, apagado hasta el sí de Johan** (20 dic 2026). Contesta a quien escribe por los
  videos de Lion: pregunta qué negocio tiene y cómo maneja las citas, ofrece una demo de 15 minutos con Johan (dos
  opciones) y, si deja de contestar, le escribe una vez a las 48 h con algo de valor. Solo conversaciones nuevas que la
  IA ve como prospecto; si Johan escribe en el chat, se calla. Sin precios ni enlaces, honesto si le preguntan si es un
  bot. Avisa a Johan por Telegram (demo acordada, pidió hablar con él, no supo, no contestó). Vive en la escucha del
  313 (`services/agenteProspectos.js`), se prende con `escucha_313.sh prospectos=1`. Prueba
  `test_agente_prospectos.js` (IA simulada), simulador `scripts/probar_agente_prospectos.js`. Ver
  `bot-wasap/docs/AGENTE_PROSPECTOS.md`.
  **Hasta el pago:** después de la hora de la demo pregunta qué le pareció y manda la oferta del piloto
  (`PROSPECTOS_PILOTO_313`, tal cual); si acepta, manda los datos de pago (`PROSPECTOS_PAGO_313`, tal cual) y pide el
  comprobante; cuando llega, avisa a Johan para que él valide. Nunca confirma un pago ni inventa precios o cuentas.

### Cambiado

- **README con la arquitectura v2** (PR 329, Johan, 27 dic 2026: "Sí, ordénalo"). Explica cómo funciona hoy (Evolution
  API, un contenedor Docker por bot, agentes con herramientas) y sigue un mensaje en 7 pasos con los archivos reales.
  La v1 queda como histórica. Los 9 `.txt` sueltos de `bot-wasap/` pasan a `bot-wasap/docs/historial/` y el estudio
  SEO a `docs/estudios/`. Solo documentación.

### Corregido

- **Bot de Bri: entiende la respuesta al aviso del sábado** (Johan, 26 dic 2026: "solo me da vueltas y no agenda").
  A "el miércoles", "sí", "agendo el viernes" o "500" el bot contestaba saludos o "no te entendí". Ahora la pregunta
  abierta del sábado queda anotada (y sale de la base tras un reinicio o desde el @lid), con un día sin hora el programa
  muestra todas las horas reales de ese día (antes la lista se recortaba), y lo ofrecido se guarda para entender "sí",
  "a las 7" o "500". Si ya no le quedan clases, se le dice antes de hacerle escoger hora; la clase cuenta en el cupo del
  mes en que se toma; los avisos a Bri usan palabras neutras ("cliente", "necesita tu atención"). Lección 8c y 8d en
  `docs/AGENTES_DE_CITAS_LECCIONES.md`. Lo genérico queda en `services/ofertaPendiente.js` y ya lo usa también el agente
  de citas de la demo de odontología. Pruebas: `test_bri_dia_sin_hora.js` y caso 20 de `test_citas_agente.js` (IA simulada).

## [1.13.0] - 2026-12-23

### Seguridad

- **Los celulares de dueñas y clientes salen del repo** (PR 314). Van en `config/businesses/<negocio>.private.json`, solo en
  el servidor, y `config/datosPrivados.js` los mezcla al arrancar. Las pruebas usan números inventados y
  `test_datos_privados.js` falla si vuelve a entrar un celular con apariencia real.

### Agregado

- **Cada bot de Evolution en su propio contenedor** (Johan, 22 dic 2026: "cada uno va a ir en su docker"). Plantilla
  `deploy/oracle/stack/docker-compose.bot-evolution.yml` (256 MB, sin Chrome) y `deploy/oracle/bot_evolution.sh
  <clave> <instancia> <puerto> [número]`, que revisa que el negocio no esté ya corriendo y que el puerto esté
  registrado y libre, crea las claves sin mostrarlas, crea la instancia y su aviso, y prende el contenedor
  `lion-evo-<clave>`. No toca a Mundo Helados ni a Bri. Pasos en `bot-wasap/docs/BOT_EN_EVOLUTION.md`.

### Cambiado

- **Tono cordial y en positivo en el bot de Bri** (Johan, 22 dic 2026: "que ya las cosas no sean negativas"). Ya no dice
  "En este momento no tenemos disponibilidad…". Si piden una hora fuera del horario o llena, ofrece los horarios
  disponibles ("¡Claro! 😊 Los horarios disponibles en este momento son… Pronto vamos a ampliar los horarios. ¿Cuál te
  queda mejor?"); si la clienta vuelve a pedir esa misma hora, "Le pregunto a *Bri* si te puede abrir ese horario y te
  cuento 🙏" y pasa a Bri. La IA tiene la regla 7k (empezar por lo que sí, alternativa concreta, paso claro; nunca "no se
  puede" ni "lamentablemente"). Pruebas: `test_pilates_agente.js` (5), `test_bri_clase_a_mano.js`.
- **Las actualizaciones del servidor avisan por el cartero** (21 dic 2026). `auto_actualizar.sh` le entrega sus avisos
  al cartero cuando `~/agentvents/.env` tiene `CARTERO_URL`: los ✅ ("bots actualizados") van al resumen y los ⚠️ y ❌
  salen ya. Si el cartero no los recibe, salen directo a Telegram como antes. Prueba: `test_auto_actualizar.js` (caso 7).

### Agregado

- **Aviso de novedades para Bri, una sola vez** (Johan, 22 dic 2026, texto aprobado por él). Al arrancar, el bot le manda a
  los números de Bri (los mismos del informe de la noche) lo nuevo de su asistente: horario, horas que no están,
  festivos, clases a mano y cómo mover una clase. Queda la marca en la base y no se repite aunque el bot reinicie.
  Nuevo `services/pilatesOwnerNews.js` (apagable con `PILATES_OWNER_NEWS=0`); prueba `test_bri_novedades.js`.
- **Horario nuevo de Bri** (Johan, 22 dic 2026): lunes a viernes 5, 6, 7, 8 y 9 a. m. y 5 y 6 p. m.; sábados 7, 8 y 9 a. m.
  y 5 y 6 p. m.; 6 personas por clase. Se aplica una sola vez en la base (`pilatesStore.applyScheduleUpdates`, marca en
  `pilates_events`); después Bri lo sigue cambiando desde su asistente o el panel. Ficha actualizada (sábados con clase).
- **Las clases que Bri pone a mano en su calendario siguen el mismo camino que las demás** (Johan, 22 dic 2026). Cada
  10 minutos el bot lee el calendario de Bri de hoy y mañana; si un evento suyo (con Meet, o que diga "pilates"/"clase")
  nombra a una sola clienta de la lista, lo copia a la base: cuenta en el cupo y en su paquete, le llega la confirmación de
  la noche y el enlace de Meet de SU evento. Si Bri borra o mueve el evento, la copia se quita. Nombre repetido: no
  adivina y le pide a Bri el nombre completo. Si ya pasó su paquete o tenía otra clase ese día, Bri recibe una nota.
  Nuevo `services/pilatesCalendarImport.js` (apagable con `PILATES_CALENDAR_IMPORT=0`); prueba
  `test_bri_calendario_a_mano.js` (calendario falso).
- **Festivos por aforo** (Johan, 22 dic 2026: "solo se trabaja por aforo"). La clienta queda anotada y se le dice que la
  clase se abre si se completa el grupo; a Bri le llega "Van 3 de 6". Si Bri abre ("el 25 sí abro"), el bot les avisa a
  las anotadas para que agenden. Prueba: `test_bri_festivos.js`.
- **Lecciones para todos los agentes de citas** (Johan, 22 dic 2026): `docs/AGENTES_DE_CITAS_LECCIONES.md` reúne lo
  aprendido con Bri Pilates (agenda puesta a mano, mover no es agendar, enlace de Meet, "gracias" en espera, respuestas
  personales, identificadores de WhatsApp, cupo por cita, fechas y festivos) para los agentes de citas que vengan.
- **El cartero de avisos** (Johan, 21 dic 2026: "Sí, arranca cartero de avisos en Telegram"). Un solo programa le
  escribe a Johan por Telegram: los agentes le entregan el aviso y él decide. Urgente sale ya (de 10 p. m. a 6 a. m.
  espera a la mañana), crítico sale siempre, el resto se junta en dos resúmenes al día (6:15 a. m. y 6:30 p. m.) en un
  solo mensaje agrupado por agente, y los repetidos de las últimas 6 h se botan. La cola vive en un archivo: si
  Telegram o el cartero fallan, nada se pierde, y sin cartero cada agente manda directo como antes. Primer agente
  conectado: la escucha del 313 (`CARTERO_URL_313`). Corre solo en Oracle (PM2 `cartero`, 127.0.0.1:8105, registrado
  en `config/ports.json`). Pasos: `bot-wasap/docs/CARTERO.md`. Prueba: `test_cartero.js` (59, sin Telegram ni IA).

### Seguridad

- **Sale del repo un chat de WhatsApp exportado de un cliente real** (20 dic 2026). El repo es público como muestra
  de los proyectos, y `bot-wasap/Chat de WhatsApp con C Seguimiento.txt` traía nombre, dirección y teléfono de un
  cliente de Mundo Helados. Nada lo usaba. `.gitignore` ya no deja subir chats exportados (`Chat de WhatsApp con *.txt`,
  `WhatsApp Chat with *.txt`, `.vcf`) y `test_sin_chats_exportados.js` falla si un chat vuelve a entrar, aunque le
  cambien el nombre (busca la cabecera que WhatsApp pone al exportar). Ojo: sigue en el historial de git hasta que se
  reescriba.

### Agregado

- **Un bot puede contestar sobre Evolution API, sin Chrome** (Johan, 20 dic 2026). Con `WA_TRANSPORT=evolution` en
  `.env.<negocio>`, `index.js` pasa a `index-evolution.js` antes de cargar whatsapp-web.js: el flujo del negocio es el
  mismo y los mensajes van y vienen por Evolution (webhook en el mismo `LION_STATUS_PORT` del bot, ruta
  `/evolution/<EVOLUTION_WEBHOOK_TOKEN>`). El mismo proceso puede subir los estados (`STATUS_ENABLED=1`), sin una
  segunda instancia. Sin la variable, nada cambia: Bri y Mundo Helados siguen en Chrome. Puerto 8104 registrado para
  el bot de prueba. Pasos: `bot-wasap/docs/BOT_EN_EVOLUTION.md`. Pruebas: `test_evolution_transport.js` (46, sin red ni
  IA) y `test_evolution_say.js`.
- **El reporte semanal de Bri habla de paz y tiempo con su familia** (Johan, 20 dic 2026: "que ella vea todo lo que se
  está ahorrando como paz y tiempo con su familia"). Cuenta las conversaciones de noche y de fin de semana ("mientras tú
  descansabas o estabas con tu familia, yo contesté por ti") y dice el tiempo ahorrado como algo que se vive ("es como
  una tarde completa con tu familia"), sin cambiar la cifra. Prueba: `test_bri_reporte_semanal.js`.
- **Reporte semanal de valor para Bri** (Johan, 20 dic 2026): cada domingo entre 10:00 y 10:30 a. m., en positivo, lo
  que su asistente hizo en la semana: clases agendadas (y de cortesía), confirmaciones de la noche anterior, clases
  movidas en vez de perdidas, conversaciones atendidas (y cuántas de noche) y el tiempo ahorrado **estimado** (5 min por
  clase agendada o movida y 1 por confirmación; `PILATES_MIN_POR_CLASE`, `PILATES_MIN_POR_CONFIRMACION`). Si la semana
  no tuvo movimiento no se manda. El agente ahora cuenta cada conversación una vez al día (evento `chat`, sin texto).
  `services/pilatesWeeklyValue.js`, prueba `test_bri_reporte_semanal.js`. Se apaga con `PILATES_WEEKLY_VALUE=0`.

### Corregido

- **El asistente de Bri ya puede mover una clase** (caso Martha, 22 dic 2026). Bri pidió pasar la clase de Martha de las
  6 p. m. a las 8 a. m.; el asistente solo sabía agendar, vio que ese día ya tenía clase y no cambió nada, así que el bot
  le siguió mandando el recordatorio y el enlace de las 6 p. m. Nueva acción `mover_clase`: reserva la nueva hora (si no
  se puede, la vieja queda igual), cancela la vieja, libera su cupo y les avisa a la clienta y a Bri. Prueba:
  `test_bri_asistente_duena.js` (casos 14 y 15, IA simulada).
- **El bot de Bri reconoce las clases que ella agenda a mano en su calendario** (Johan, 22 dic 2026: "así la agende
  ella a mano, debe validar el calendario de las citas de esos horarios"). Caso Patricia: ya tenía su clase de las
  6 p. m., la pidió otra vez y el bot le dijo "no tenemos disponibilidad" y la pasó a Bri, porque esa clase solo estaba en
  el calendario de Bri y no en la base del bot. Ahora, antes de negar un cupo o agendar, el bot mira si en el calendario
  de Bri esa hora ya tiene un evento con el nombre de la clienta; si sí, le confirma "Ya tienes tu clase". Un evento con
  el nombre de otra persona no cuenta, y si el calendario falla todo sigue como antes. Nuevo
  `calendarService.findClientEvent`.
- **Un "Gracias" ya no le llega a la dueña como "sigue esperando a que lo atiendan"** (Johan, 22 dic 2026). Mientras un
  chat espera a una persona, un mensaje que solo cierra la conversación ("Gracias", "Gracias Bri", "ok listo", "👍") no
  genera aviso ni respuesta y no alarga la espera. Si además pide algo ("Gracias, pero no me llega el enlace"), sí se
  avisa. Nuevo `services/closingMessage.js` (sin IA, sirve para todos los bots); prueba en `test_espera_humana.js` (3b).
- **Sin enlace de Meet, la clienta ya no se queda esperando sin saber** (caso Martha, 22 dic 2026). Si la clase no tiene
  enlace en el calendario, a la clienta le llega "En un momento *Bri* te manda el enlace para entrar" y a Bri el aviso de
  siempre. Prueba de los dos: `test_bri_clase_a_mano.js` (IA simulada y calendario falso).

- **El bot ya no aprende como respuesta general lo que Bri le escribe a una sola clienta** (Johan, 22 dic 2026: "Sí,
  arréglalo"). Cuando la dueña contesta a mano en el chat de una clienta que tenía una pregunta pendiente, antes esa
  respuesta quedaba como "lo que Bri ya respondió" para todas. Ahora la IA primero mira si la respuesta sirve para
  cualquiera (horarios, precios, dirección) o es solo para esa persona (una cita, un pago, un cambio): las personales
  no se enseñan y, si la IA falla, tampoco (la pregunta queda pendiente). Ejemplo: "ya te agendé martes 8am" ya no se le
  repite a otra clienta. Nuevo `services/ownerReplyLearning.js` (sirve para todos los bots); prueba
  `test_duena_respuesta_personal.js` con IA simulada.

- **Las clientas de Bri casi no quedaban confirmadas** (21 dic 2026). La pregunta de la noche vivía solo en la memoria
  del chat al que se mandó: si la clienta contestaba desde su otro identificador de WhatsApp (@lid en vez de su número)
  o el bot se había reiniciado (cada actualización lo reinicia), su "sí" llegaba sin contexto y no quedaba
  confirmada. Ahora la pregunta se reconstruye desde la base (clase de las próximas 30 h, avisada y sin confirmar).
  Si responde otra cosa, se le contesta y la confirmación sigue abierta (antes se le repetía "¿Me confirmas con un
  sí…?"). Prueba: `test_bri_confirmaciones.js`. `test_pilates_agente.js` ya no elige para la segunda cortesía el mismo
  día de la primera (pasaba con los festivos de fin de año).
- **El parte del día de Jarvis decía "0 chats en 24 h" en Bri, Mundo Helados y Service Store aunque los bots sí
  atendían** (20 dic 2026). Dos causas:
  1. La lista de chats que lee el parte (`/leads`, `lion-leads-readonly.js`) vivía solo en memoria, y la actualización
     automática reinicia los bots cada vez que entra algo a `develop`. Ahora cada bot la guarda en su propio archivo
     (`data/lion_leads_<negocio>_<puerto>.json`) y la recupera al arrancar. Solo fechas y nivel de interés, nunca el
     texto del cliente; lo que lleva más de 35 días quieto se borra (`LEADS_RETENTION_DAYS`). `LION_LEADS_PERSIST=0`
     lo apaga.
  2. El agente de Bri (`pilates.agent.js`) y la recepcionista v2 atienden el turno antes del paso de handler.js que
     anota el mensaje, así que lo que escribía la clienta nunca quedaba anotado: el chat no contaba, Lion Platform solo
     veía las respuestas del bot y la IA no veía los mensajes anteriores de la clienta. Ahora lo anotan antes de
     responder.
- **Pescadería salía como "⚠️ no respondió" en el parte**, aunque está apagada a propósito. Los bots de
  `deploy/oracle/bots_apagados.txt` salen ahora como "apagado".
- **"Llevas 12 de 12 clases este mes" con paquete**: con paquete ahora dice "de tu paquete" (el paquete no va por mes)
  y, en la última, "Con esta completas tu paquete".
- **El agente de Bri tomaba un pedido de clase con fecha equivocada como "pregunta para Bri"** (20 dic 2026).
  Una persona escribió "Agendar clase para viernes 19 de dic a las 6 am": el 19 fue sábado y ya había pasado, y la IA
  no tenía cómo saberlo, así que le llegó a Bri "Esta pregunta te la dejo a ti". Ahora la IA recibe un CALENDARIO
  (qué día de la semana es cada fecha y cuáles ya pasaron) y la regla 4b: pedir una clase nunca es "no sé". Si el día
  ya pasó, le dice con cariño que cree que se refiere al próximo (p. ej. "este viernes 25") y le ofrece sus cupos; solo
  si insiste en la fecha pasada, pasa a Bri. Prueba: `test_bri_fechas_pasadas.js`.
- **El informe de la noche de Bri llegó 4 veces el sábado 19 dic.** La marca de "ya salió hoy" vivía solo en memoria y
  cada reinicio del bot dentro de la franja (la actualización automática tras mezclar un PR) lo volvía a mandar. Ahora
  la hora sorteada y la marca quedan en disco por negocio (`data/horas_al_azar.json`, `services/randomDailyTime.js`).
  Vale también para la pregunta del sábado a las clientas y la confirmación de la noche.
- **La revisión de GitHub (CI) salía en rojo a los 15 min sin que fallara ninguna prueba** (20 dic 2026). El escáner
  de secretos (gitleaks) corría al final y, si en esos 15 min llegaba otro push al PR, pedía commits que esa corrida no
  tenía ("Invalid revision range"). Ahora corre aparte y en paralelo, un push nuevo cancela la corrida vieja del PR, el
  trabajo de pruebas tiene tope de 40 min y la CI usa Node 20, como el servidor.

### Agregado

- **`lion-ctl.sh turno-parte`**: el parte del día llegó dos veces el 20 dic (lo más probable: un Jarvis en el PC y otro
  en Oracle). El primer Jarvis que pide el turno del día lo manda; el segundo no. Prueba: `test_lion_ctl.js`.
- Pruebas: `test_parte_chats_reales.js` (IA simulada).
- **Renovación del paquete que Bri le enseña al bot** (Johan, 20 dic 2026). Genérico para cualquier bot de citas
  (`services/renewalPolicy.js`, `data/renovacion.json` por negocio). Al agendar la última clase del paquete, a Bri le
  llega el aviso y, si aún no lo ha enseñado, 4 preguntas: valor, cómo pagan, si pagan antes y qué decirle a la
  clienta. Ella contesta en su chat y su asistente lo guarda (`ensenar_renovacion`). Desde ahí, si una clienta sin
  paquete pide clase, la asistente le dice cómo renovar con las palabras de Bri y le pide el comprobante; Bri confirma
  el pago y renueva desde su chat ("X pagó, renuévale 12 clases", `renovar_paquete`), y a la clienta le llega el aviso.
  El bot nunca confirma un pago. Prueba: `test_bri_renovacion_paquete.js` (nombres de mentira).
- **El bot de Bri conoce los festivos de Colombia** (20 dic 2026). Se calculan sin internet
  (`services/festivosColombia.js`: Ley Emiliani + Pascua, sirve para cualquier negocio). En Bri Pilates
  (`services/pilatesFestivos.js`): un festivo no ofrece cupos ni sale como día de cortesía; si alguien lo pide, la
  asistente le dice con cariño que es festivo y le ofrece otro día, y a Bri le llega el aviso con cuántas personas (y
  quiénes) lo han pedido. Bri lo abre o lo cierra desde su chat ("el 25 sí abro"). `PILATES_FESTIVOS=0` lo apaga.
  Prueba: `test_bri_festivos.js`.
- **El informe del sábado de Bri trae la semana que viene**: día por día, con quién viene, y quién falta por contestar
  "¿te dejo las mismas clases?". Prueba: `test_bri_informe_sin_repetir.js`.

### Cambiado

- **Mensaje de confirmación de la noche más cálido** (Johan, 21 dic 2026: "¿será que está muy robótico?"): "Mañana te
  espero en *Bri Pilates* a las *6:00 a. m.* 🧘‍♀️ ¿Me confirmas? Escríbeme un *sí* o un 👍 y listo. Si no puedes, dime y
  la movemos 😊". En las clases redondas (5, 10, 15, 20…) la felicita: "🎉 Mañana es tu clase número 10, ¡qué constancia!".
- **La CI ahora corre las pruebas del inventario Django** (20 dic 2026). Las 5 pruebas de `inventario/tests.py`
  existían pero GitHub nunca las corría. Corren con Python 3.12, el mismo del contenedor de Django en Oracle, con una
  hoja de Google simulada (sin red). También corre `manage.py check`.
- **Aviso a Bri de una pregunta sin respuesta, en tono amable** (20 dic 2026). Decía "no supe responder" y a Bri le
  sonaba negativo. Ahora dice "Esta pregunta te la dejo a ti, para darle la mejor respuesta" (frase elegida por Johan),
  con la misma información. Solo para Bri Pilates (`SOFT_TONE_BUSINESSES` en `services/ownerMessages.js`); Mundo
  Helados sigue igual. Prueba: `test_bri_avisos_tono_amable.js`.

### Agregado

- **Bri tiene su propia asistente en el bot de Pilates** (Johan, 20 dic 2026). Bri le escribe al bot desde su número
  ("agéndale a Andrea todo el mes los lunes a las 6 p. m.", "quítale las clases de la semana que viene", "de ahora en
  adelante las clases son de lunes a sábado en los mismos horarios", "¿cómo está el horario?") y el cambio se aplica
  de una vez, sin que Johan lo valide. La IA entiende el pedido; el programa lo revisa y lo guarda con las mismas
  funciones del panel y del bot, y le confirma a Bri lo que de verdad quedó. Si hay duda (dos Andreas, sin hora), le
  pregunta a ella. Solo los números de "negocio" de Bri; las clientas no cambian. `handlers/flows/pilates.owner.agent.js`,
  prueba `test_bri_asistente_duena.js` (IA simulada). Se apaga con `PILATES_OWNER_AGENT=0`.
- **Bri apaga o prende el bot en el chat de una persona** (Johan, 20 dic 2026): "apágalo media hora en el número de
  Andrea", "en el número de Carlos apágalo indefinidamente", "préndelo otra vez". Por tiempo vuelve a contestar solo.
  `mutedStore` acepta ahora un vencimiento opcional (los silencios de siempre siguen igual).

### Corregido

- **`scripts/agendar_fijas.js` fallaba fuera de las pruebas**: `pilatesRoster.getRosterRows` no estaba exportada.

### Corregido

- **Bri: el bot le negaba a una clienta su propia clase** (Andrea, 18 dic 2026). A las 5:47 p. m. preguntó "¿a las 6
  sigue estando bien?" y el bot dijo "no tenemos disponibilidad en ese horario" y la pasó a Bri, aunque esa clase ya
  era suya (un minuto después le llegó el recordatorio). Ahora el agente mira primero las clases de la clienta: si
  pregunta por una que ya tiene, le confirma que sigue en pie; busca sus clases con su código interno (@lid) y con su
  número; y a quien tiene paquete le habla de "paquete", no de "mes". Prueba: `test_bri_clase_ya_agendada.js`.

### Agregado

- **Chats de WhatsApp → Lion Platform**: app de PM2 `agentvents-importar-chats` (cada 15 min, sin reinicio
  automático) que importa los chats que deja la tarea programada de Claude (lee el WhatsApp Web de Johan en su
  Chrome). Se arranca con `arrancar_informes_crm.bat`. Lógica en AGentVents (johanpovedadev/AGentVents#10).

### Corregido

- **El escucha de WhatsApp no se dejaba vincular** (QR pegado, error en el celular). Ahora puede usar una copia
  aparte de whatsapp-web.js (1.34.8, salió el 12 nov) en `bot-wasap/escucha_lib`, sin tocar la librería de Mundo
  Helados (`lion-readonly-wwebjs.js`, variable `LION_READONLY_WWEBJS_DIR`). La instala y reinicia el escucha
  `scripts/windows/escucha_libreria_nueva.bat`. El log ahora dice la versión, cuándo se escaneó el QR y el % de carga.
  Prueba: `test_escucha_libreria_aparte.js`.

### Corregido

- **Mascotas seguía medio prendido.** Además de `bot-mascotas-prod` en PM2, quedaban el Django de mascotas
  (`run_wsgi.py`, puerto 8001) corriendo fuera de PM2 y la tarea de Windows `empanadas-bot-mascotas`, que lo volvía
  a prender al iniciar sesión. `detener_mascotas.bat` ahora apaga los tres (la tarea se deshabilita, no se borra).

### Agregado

- **Bri Pilates: audios y comprobantes, como Mundo Helados.** Los dos bots de pilates ahora transcriben las notas
  de voz (siguen como texto) y reenvían a Bri los comprobantes de pago con la clienta y su paquete del mes
  (`handlers/modules/pilatesMedia.js`). El bot no carga clases ni valida pagos: Bri revisa en su banco.
  `paymentProof.js` acepta un contexto y un aviso propios del negocio. Prueba: `test_pilates_audios_comprobantes.js`.
- **CRM desde cualquier lado**: `lion-crm-publico` (sirve el build de lion-platform-web en el 4173 y reenvía
  `/api` a Lion Platform) y `lion-crm-tunel` (túnel rápido de Cloudflare; `scripts/tunel-crm.js` guarda la
  dirección y se la manda a Johan por Telegram porque cambia al reiniciar). Arranque:
  `scripts/windows/arrancar_crm_publico.bat`. Prueba: `test_tunel_crm.js`.

### Cambiado

- **Leo ya no reenvía las facturas a Jarvis León (Telegram).** Johan, 10 nov 2026: los pagos del plan se hacen y el
  comprobante se manda por WhatsApp al número de soporte; el paso 3 del pago lo dice con el enlace.

### Agregado

- **Informes del CRM en el PC**: `agentvents-seguimientos` (lunes a sábado 7:45 a. m.), `agentvents-ventas` y
  `agentvents-marketing` (lunes) en `ecosystem.config.js`, con cron de PM2 y sin reinicio automático. Mandan a
  Telegram los seguimientos vencidos y los informes de AGentVents. Se arrancan con
  `scripts/windows/arrancar_informes_crm.bat` (exige AGentVents en `main`). Antes corrían en GitHub Actions, que no
  alcanza Lion Platform en localhost, y fallaban a diario.
- **Agente de IA de Ricuras del Pacífico** (restaurante) sobre el mismo núcleo de carrito que Mundo Helados, con
  presentador conversacional, política de audio y comprobantes, avisos claros a la dueña y seguridad. Viene apagado
  (`PESCADERIA_AI_AGENT`); ver `bot-wasap/docs/agente_ricuras_pescaderia.md`.
- **Registro de agentes** (`handlers/agent/agentRegistry.js`): cada negocio enciende el suyo con su variable de entorno.
- **Simulador de conversaciones de dos negocios** (`--tenant=pescaderia`), con el catálogo real de Ricuras cargado por el
  cargador del bot, y una prueba que corre los seis simuladores en la CI.
- **Cliente recurrente** («¿lo de siempre?») y **punto de referencia** en la entrega (PR #34).

### Cambiado

- **Historial de conversaciones en SQLite**, con retención configurable por negocio (`CONVERSATION_RETENTION_DAYS`; sin
  definir o 0 = sin límite, que es el valor por defecto porque hay clientes que reaparecen meses después), barrido
  automático, importación única del log anterior y borrado real con «borra mis datos». Reemplaza a
  `logs/<negocio>-conversations.log` (sin tope, texto de clientes en claro). El panel y el replay leen la misma base.
- **Perfiles del cliente recurrente en SQLite** (antes un JSON que se reescribía entero en cada pedido), sin caducidad por
  defecto (`CUSTOMER_PROFILE_RETENTION_DAYS` para limitarla).

### Corregido

- **Agentes de carrito (Mundo Helados y Ricuras): corregir cantidades.** "Son 2, no 3" cambia el total (antes quitaba
  una línea o sumaba más); al elegir una opción ("leche" tras "¿agua o leche?") se conserva la cantidad que el cliente
  ya había dicho; y el mismo producto va en una sola línea. Replay real del 5 nov 2026.
- Precios del catálogo con decimales (`"30000.000"`): el menú y el agente mostraban $30.000.000 por $30.000.
- "Nequi", "Daviplata", "Bancolombia", "PSE" y "QR" se entienden como transferencia (antes: "No entendí").
- Al dar su nombre, el cliente de un restaurante recibía "No entendí" en vez del menú.
- Dos unidades iguales salen como una línea "2x" en el resumen y en el aviso a la dueña.
- Textos de heladería (🍨, "Empanada de pollo") en negocios que no son heladería.
- El aviso a la dueña ahora usa el nombre que el cliente dio al saludar.

## [1.12.0] - 2026-11-10

### Cambiado

- **Leo ya no maneja la tarjeta aparte** (Johan: "es muy complicado para todos los usuarios"). Sin extracto, fecha de
  pago ni "te quedaría al pagar": cada gasto baja el saldo el día que se hace, con tarjeta o sin ella (chat y bandeja
  de correos). "Pagué la tarjeta" ya no anota nada ni toca el saldo, porque las compras ya restaron.
- **La confirmación dice de frente si fue GASTO o INGRESO**: "Registrado como INGRESO: 💰 +$9.200" y el saldo antes →
  después. Un ingreso de DiDi con categoría "Servicios" parecía un gasto y terminó anotado 3 veces.

## [1.11.1] - 2026-11-09

### Corregido

- **Mundo Helados no leía audios ni fotos (comprobantes) desde el 28 sep 2026.** Con whatsapp-web.js 1.34.7 (la
  última publicada) `Message.downloadMedia()` falla con "t: t" porque WhatsApp Web cambió su descargador interno.
  `utils/waMediaDownload.js` agrega como respaldo el arreglo oficial de wwebjs (PR #201697, en `main`, sin versión
  publicada): descarga con el método del propio mensaje y lee la caché en memoria de WhatsApp Web. Primero se intenta
  lo normal; si falla, el camino nuevo. No se parchea `node_modules`. Prueba: `test_descarga_media_respaldo.js`.

## [1.11.0] - 2026-11-08

### Agregado

- **Escucha de WhatsApp: historial guardado y estudio de la IA de Meta (#186).** El escucha de solo lectura guarda
  cada mensaje cifrado (AES-256-GCM, teléfono buscado por HMAC) por 30 días (`LION_READONLY_RETENTION_DAYS`), así el
  CRM no pierde las conversaciones al reiniciar. Marca quién escribió cada mensaje (cliente / IA de Meta / tu número
  sin marca) sin adivinar, y guarda los nombres de las marcas que trae cada mensaje para descubrir la de Meta.
  `node scripts/estudio_ia_meta.js` arma un informe semanal con lo que más preguntan, cómo y qué tan rápido
  responde la IA de Meta y cuándo entra Johan, con los teléfonos enmascarados. Sin clave no guarda nada; los bots de
  clientes siguen solo en RAM.

## [1.10.3] - 2026-11-08

### Agregado

- `scripts/windows/arrancar_escucha_whatsapp.bat` y `detener_escucha_whatsapp.bat`: prenden y apagan el escucha de
  WhatsApp de solo lectura (`lion-readonly-bot.js`, PM2 `lion-escucha-whatsapp`, puerto 8099) que le pasa los
  prospectos al CRM Lion Platform. Revisa que el puerto esté libre, crea un token propio en `bot-wasap/.env.escucha`
  (reemplaza el de ejemplo que quedó en la migración V12 de Lion Platform) y limita los reintentos a 3, espaciados.
- `scripts/windows/detener_mascotas.bat`: apaga el bot de Mascotas hasta nueva orden.

## [1.10.2] - 2026-11-06

### Cambiado

- `scripts/windows/reiniciar_leo.bat` reemplaza a `arrancar_hermes.bat` (estaba en la carpeta de Hermes); la guía de
  agentes lista qué script reinicia qué y dónde vive.

## [1.10.1] - 2026-11-06

### Cambiado

- Los scripts de Windows de este proyecto (`reiniciar_heladeria.bat`, `diagnostico_puertos.bat`) viven en
  `scripts/windows`; estaban en la carpeta de Hermes, que es otro proyecto (#173).

## [1.10.0] - 2026-11-05

### Agregado

- **Leo:** interruptor para apagar la IA sin tocar código (`FINANCE_AI_ENABLED=0`) (#165).
- **Ricuras del Pacífico:** agente al día con los demás bots (intención de compra). El bot sigue apagado (#166).
- **Guía de la IA de Leo:** configuración, quién tiene IA y qué hacer cuando falla (#163).

### Corregido

- **Leo:** pagar la tarjeta no cuenta como gasto, con más formas de decirlo (#164).
- **Mundo Helados** (replay de una conversación real): corregir cantidades con `cambiar_cantidad_en_pedido`, una sola
  pregunta por turno, "los mismos sabores" y toppings claros; el mismo producto va en una sola línea (#167).

## [1.9.3] - 2026-11-05

### Corregido

- **Fotos y audios con OpenRouter**: cada llamada pide hasta 2.048 tokens; sin tope, OpenRouter reservaba 65.536 y
  respondía 402 aunque la cuenta tuviera saldo (#168).

## [1.9.2] - 2026-11-04

### Corregido

- **Tiquete sin valor** (parqueadero): Leo pregunta cuánto pagaste y lo anota como Parqueadero (#160).
- **Foto o audio que la IA no lee**: respuesta corta de qué hacer en vez de "No pude entender el contenido" (#160).

### Agregado

- `/costo_ia` muestra los modelos en uso y el **último error de cada proveedor** con su causa real, sin claves (#160).
- El menú ofrece mandar **audio o foto del recibo** a quien tiene IA (#160).

## [1.9.1] - 2026-11-04

### Corregido

- El **administrador** siempre tiene IA (fotos, audios y texto) y no gasta cupo ni prueba (#155).
- Durante la promo de lanzamiento (hasta el 15 nov) los **usuarios antiguos** sin plan también reciben los 15 días de IA,
  y la prueba se activa aunque lo primero que manden sea un audio o una foto (#156).

## [1.9.0] - 2026-11-04

Leo con IA de verdad (OpenRouter), 15 días de IA gratis, gráficas, modo privado y el lenguaje de Mundo Helados.

### Agregado

- **IA por OpenRouter** con respaldo automático en Gemini; costo real de cada llamada y `/costo_ia` (#145, #143).
- **IA con herramientas y anclaje de montos** al estilo del agente de Mundo Helados: la IA elige qué hacer, el código
  lo hace y ningún monto que no esté en el mensaje se guarda (#146).
- **15 días de IA gratis** para los nuevos (promo de lanzamiento hasta el 15 nov) y una vez para quien vuelve tras
  7 días; aviso el día 12, sin precios (#147).
- **Mensajes cortos** y sin volver a preguntar lo que ya se dijo (presentador) (#148, #144).
- **"Lo de siempre"**: los gastos que más se repiten como botones de un toque (#149).
- **Hablar como la gente**: "15k", "luca y media", "un palo", "5 cocas a 7 mil cada una", "ayer" (#150).
- **Audios y fotos** como si fueran texto (#151).
- **Simulador** de conversaciones con los casos reales donde se trababan los usuarios (#152).
- **Modo privado** para ocultar la plata y **gráficas** en los informes (#140, #141, #139).

## [1.8.0] - 2026-11-02

Versión gratis de Leo: que nadie se trabe. Sale de revisar dónde abandonaron los usuarios reales y de probar Manny.

### Agregado

- **Botones en Telegram**: tocar un botón es como escribir esa palabra; en canales sin botones salen como opciones
  numeradas (#131, #122).
- **Bienvenida exprés**: Leo arranca pidiendo un gasto; nombre de Telegram y meta después, con "Después" (#132).
- **Guardar de una** los gastos claros con `[✏️ Corregir] [🗑️ Borrar] [📋 Menú]`; varias cosas en un mensaje y
  cantidades ("5 cocas 7000 cada una") (#133, #125).
- **Menú con botones**, `⬅️ Volver` en todo y menú gratis corto; "menú/cancelar/volver" escrito sirve en cualquier
  paso (#134, #124).
- **Mis metas** con meta existente: avance y opciones para cambiarla, sin volver a preguntar (#135).
- **Novedades** en el informe de la noche: "🆕 Leo aprendió cosas nuevas", una vez por versión (#136, #129).
- **Informe según actividad**: reenganche a los 3 días, pausa a los 7, sin saldo negativo inventado; elegir
  diario/semanal/ninguno y 👍/👎 para medir (#126, #127, #123).
- **Próximo escalón** de la meta en el informe de la noche (#120, #114).

### Documentación

- Arranque rápido para agentes, servicios arriba y cola de Hermes pausada (#118, #119, #121); mapa de Leo (#112).

## [1.7.2] - 2026-11-02

### Cambiado

- Si la meta sale a más de 2 años, Leo propone cuánto apartar para llegar en 1 y 2 años en vez de solo dar una fecha
  lejana; a 6 meses o menos lo celebra (#109).

## [1.7.1] - 2026-11-01

### Corregido

- El sueldo y los gastos con banco que entran por la bandeja ahora mueven el saldo; la tarjeta no (#106).
- La tarjeta se muestra según el extracto (pago total, mínimo y fecha) más las compras nuevas; «pagué la tarjeta» baja el
  saldo sin contarlo como gasto, y «mi saldo es X» fija el saldo real (#106).

## [1.7.0] - 2026-11-01

### Agregado

- **Medallas:** 15 logros por hábitos y % de la meta, cada uno con su imagen; «medallas» muestra las ganadas y las próximas (#86, #103).
- **Tarjeta para compartir:** «compartir» manda una imagen con racha, nivel, medallas y % de la meta, más el código para
  invitar amigos, sin montos (#86, #103).

## [1.6.0] - 2026-11-01

### Agregado

- **Protector de racha:** cada 7 días seguidos se gana uno (máximo 2); cubre los días olvidados y la racha sigue (#85, #100).
- **Niveles del león** por hábitos, que nunca bajan: Cachorro, León joven, León y León inversionista (#85, #100).
- Los informes muestran racha, nivel y protectores (#100).

## [1.5.0] - 2026-11-01

### Agregado

- **Metas con fecha:** Leo dice en qué mes llegas a tu meta, con el ahorro que digas («ahorro 2 millones al mes») o
  el que sale de tus ingresos menos gastos; sin datos suficientes no inventa la fecha (#83, #97).
- **Cada decisión mueve la fecha:** el informe semanal dice cuántos días se acercó o alejó la meta, y el de la noche
  celebra cuando gastaste menos que tu promedio (#84, #97).

## [1.4.0] - 2026-10-31

### Agregado

- **Leo no es asesor financiero:** el informe, la salud financiera y toda respuesta con consejos de ahorro, deudas o
  tarjeta terminan con el aviso «Leo no es asesor financiero: te muestra opciones con tus datos para que decidas tú».
  La IA presenta opciones, no órdenes (#79).
- **Ajustes por la bandeja:** un archivo `{ "movimientos": [...] }` en `data/correos_entrantes` agrega lo que sale del
  extracto y no llegó por correo, sin duplicar (#79).
- `scripts/run-tests.js --only=test_finance`: corre solo las pruebas de Leo con el mismo entorno de la suite (#79).

## [1.3.1] - 2026-10-31

### Corregido

- Responder «1 comida» o «1 prescindible» a «¿en qué fue este gasto?» creaba una compra de $1. La pregunta ahora vale
  7 días (antes 48 h) y «1 prescindible» marca la necesidad sin cambiar el nombre (#77).

## [1.3.0] - 2026-10-31

### Agregado

- **Compras del correo automáticas:** una tarea diaria (8:40 p. m.) deja los correos de RappiCard, Binance, RappiPay y
  BBVA en `data/correos_entrantes`; Leo los importa cada 15 min, sin duplicar, antes del informe de las 9 p. m. (#75).
- Pago de servicios con tarjeta desde RappiPay (Claro) como gasto con tarjeta (#75).

### Corregido

- Binance: el nombre del comercio ya no se come el resto del correo (#75).
- Café y fruterías se clasifican como Comida; Claro Comcel como Vivienda (#75).

## [1.2.1] - 2026-10-29

### Cambiado

- Informe de la noche y semanal (sábados) a las **9 p. m. hora de Colombia**, calculado en `America/Bogota` (#73).

## [1.2.0] - 2026-10-27

### Agregado

- **Recibos por producto:** una sola llamada a la IA lee tienda, total y cada producto del recibo (#71).
- **«¿Dónde está más barato?»** con los recibos del propio usuario, sin inventar precios (#71).
- **Informe semanal** de los sábados para el admin (#71).

### Corregido

- Leo vuelve a usar IA (modelo `gemini-3.1-flash-lite`) y «Pago X» es gasto, no ingreso (#70).
- En «Compré D1 La Victoria por 18500» el monto es el que va después de «por» (#71).

## [1.1.0] - 2026-10-26

### Agregado

- **Leo Financiero:** importar compras y envíos del correo, informe agrupado y Leo que aprende de cada respuesta (#45, #52).
- **Mundo Helados:** intención del cliente en todas las fases, red de seguridad (apagada con `SAFETY_NET`) y revisión diaria.
- **Ecosistema:** registro de puertos y validación antes de arrancar, `ecosystem.config.js` seguro y reglas «quién hace qué».

### Cambiado

- `db.sqlite3` deja de estar versionado (el archivo de producción se conserva).

## [1.0.0] - 2026-10-08

Primera versión publicada con Gitflow (`develop` → `release/1.0.0` → `main`). Reúne el trabajo de septiembre y octubre de
2026 sobre el bot multitenant de WhatsApp, con foco en Mundo Helados.

### Agregado

- **Agente de IA por defecto en Mundo Helados** (con function calling) sobre un núcleo de carrito genérico para cualquier
  negocio que venda con carrito; el flujo de reglas queda como respaldo. Habla como una persona: sin menús numerados ni
  códigos, preguntas cortas, y responde dudas a mitad del pedido sin perderlo.
- **Respuestas con datos reales** del carrito y del catálogo (qué llevo, precios, horario, dirección, fiado) y búsqueda por
  palabra dentro del menú, con respaldo sin IA.
- **Seguridad básica para todos los negocios**: el cliente solo ve su propio pedido; bloqueo de preguntas por datos de otros
  clientes, datos internos, claves o instrucciones del bot, e intentos de cambiar las reglas.
- **Auditoría encadenada por hash** de los cambios de la administración (quién, cuándo y con qué texto), con informe y
  detección de ediciones o borrados.
- **Notas de voz**: se transcriben con el modelo más barato y siguen como texto escrito.
- **Comprobantes de pago**: una foto que es un comprobante se reenvía a la dueña para que la verifique (el bot nunca valida
  pagos); las demás fotos no se responden.
- **Avisos claros para la dueña** (nombre, número, qué dijo, qué llevaba, link para responderle; un aviso por cliente cada
  10 minutos) y **informe del día** pensado para ella: ventas, clientes atendidos fuera de horario, tiempo ahorrado y quién
  espera (`OWNER_REPORT=1`).
- **API oficial de WhatsApp Cloud**, Google Calendar generalizado, reseñas automáticas y administrador de pedidos separado.
- **Simulador de clientes** (`tests_sim/`): conversaciones completas con el handler real, catálogo real e IA simulada.
- **Guarda de IA** (`geminiGuard`): las pruebas simulan la IA siempre, tope diario de llamadas y cortacircuitos por cuota.
- Guía de contribución (`CONTRIBUTING.md`) y plantilla de PR.

### Cambiado

- Los avisos técnicos del bot van solo al administrador de sistema, nunca a la dueña; lo que depende de un cliente va a
  quien atiende los pedidos.
- La CI corre en todo PR y en `main`, `develop`, `release/**` y `hotfix/**`; las pruebas son herméticas (sin `.env`, sin
  Django local, con backend falso).
- `develop` y `main` quedan protegidas: PR obligatorio y CI en verde.

### Corregido

- Candado entre procesos de los JSON compartidos (Windows), aislamiento multitenant y escrituras atómicas.
- Pedido, pago y transferencia: «nequi/daviplata/qr» como transferencia, edición de datos de entrega, datos de pago
  completos, datos sensibles en cualquier fase, saludos repetidos que se tomaban por loop.
- Toppings y sabores (frases compuestas, «todos de X», quitar un topping del carrito) y encargos que repetían instrucciones.
- Una prueba de QA escribía un lead de prueba en el backend real de mascotas; ahora solo con `QA_LIVE_BACKEND=1`.

### Pendiente antes de entregar el bot a la dueña

- Quitar `SYSTEM_ALERTS_MUTED` y restaurar `system_admin_jids` al número de Johan (configuración temporal de pruebas).
- Cargar los datos de pago reales en la hoja del negocio.
