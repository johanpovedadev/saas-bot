'use strict';

/**
 * Pruebas del AGENTE de Bri Pilates (handlers/flows/pilates.agent.js) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_pilates_agente.js
 *
 * Qué se prueba:
 *  - Persona nueva (Bri, 3 dic 2026): preguntas cerradas en orden (¿cortesía? -> día -> jornada -> hora -> nombre),
 *    solo los dos próximos lunes/miércoles/viernes, horario abierto de 6 a 10 a. m., sin información del servicio por
 *    chat; si la IA inventa un precio, se descarta. Bri recibe el aviso; una segunda cortesía ya no.
 *  - Clienta con paquete: agenda (también varias fechas en un mensaje), "llevas X de 4", ve, reagenda y cancela.
 *  - Hora fuera de la agenda: la frase de Bri y pasa a ella. Paquete agotado: pasa a Bri.
 *  - Confirmación de la noche anterior: sí confirma; no -> motivo -> salud pasa a Bri / personal reprograma.
 *  - Semana del sábado: "sí" agenda las mismas clases. Informe corto de la noche para Bri.
 *  - IA caída, "quiero hablar con Bri" y 2 "no sé" seguidos: la persona nunca queda sin respuesta y Bri se entera.
 *  - Se enciende solo para pilates_clientas con PILATES_AI_AGENT=1.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pilates-agente-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
// Ficha de prueba = la ficha real + un .privado.json de mentira (en el repo público no van datos de pago reales).
// Sin los cierres de temporada de la ficha real (23 dic 2026): esta prueba no es de días cerrados (eso lo prueba
// test_bri_dias_cerrados.js) y no debe cambiar según la fecha en que se corra.
fs.writeFileSync(path.join(tmp, 'pilates_clientas.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), 'utf8')), cierres: undefined }));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({
    pagos: ['Bre-B (llave de prueba): @PRUEBA123'],
    enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' }
}));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;

const PHASE = require('./utils/phases');
const store = require('./services/pilatesStore');

// 22 dic 2026: la base nueva trae el horario ampliado de Bri. Esta prueba revisa la lógica con el horario de antes
// (mañana L-M-V 6 y 7, tarde L-V 5 y 6), así que lo fija al empezar.
const HORARIO_VIEJO = [[['lunes', 'Lunes', 1], ['martes', 'Martes', 2], ['miercoles', 'Miércoles', 3], ['jueves', 'Jueves', 4], ['viernes', 'Viernes', 5]],
    [['06:00', '07:00', '1,3,5'], ['07:00', '08:00', '1,3,5'], ['17:00', '18:00', '1,2,3,4,5'], ['18:00', '19:00', '1,2,3,4,5']]];
store.replaceSchedule(...HORARIO_VIEJO);
const agent = require('./handlers/flows/pilates.agent');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

// --- Mundo falso: chat, avisos a Bri y la IA simulada -------------------------------------------------------------------
const chats = {};      // jid -> [{fromMe, text}]
const owner = [];      // avisos a Bri
let script = [];       // respuestas que dará la IA simulada, en orden (función(content) -> objeto | 'throw')
const prompts = [];    // lo que le llegó a la IA

const fakeDeps = {
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1).concat([]).filter(Boolean),
    notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    model: async (system, content) => {
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        const out = typeof step === 'function' ? step(content) : step;
        if (out === 'throw') throw new Error('503 IA caída (simulada)');
        return JSON.stringify(out);
    }
};
agent._setDeps(fakeDeps);

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = (chats[jid] || []).filter((m) => m.fromMe).length;
    const handled = await agent.processMessage(null, jid, text, session, {});
    const replies = (chats[jid] || []).filter((m) => m.fromMe).slice(before).map((m) => m.text);
    return { handled, reply: replies.join('\n') };
}

/** Las fechas/horas de CUPOS LIBRES que vio la IA (para que la prueba no dependa del día en que corre). */
function cuposDe(content) {
    const block = content.split('CUPOS LIBRES (fecha')[1] || '';
    const out = [];
    for (const line of block.split('\n')) {
        const m = line.match(/^- (\d{4}-\d{2}-\d{2}) \(([^)]+)\): (.+)$/);
        if (m) out.push({ fecha: m[1], etiqueta: m[2], horas: (m[3].match(/\d{2}:\d{2}/g) || []) });
    }
    return out;
}

function activeBookings(jid) { return store.getActiveBookingByJid(jid); }

(async () => {
    console.log('\n🧘‍♀️ Agente de Bri Pilates (IA simulada)\n');
    const C = require('./handlers/flows/pilates.closedFlows');
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const hoy = iso(new Date());
    const [op1, op2] = C.nextClassDays(hoy);
    const dowName = (f) => agent.dateLabel(f).split(' ')[0];

    // ---------------------------------------------------------------------------------------------------------------
    console.log('1) Persona nueva con la IA caída: el respaldo de reglas igual la atiende (26 dic 2026: con IA, decide la IA)');
    const nueva = '573001110001@c.us';
    const sNueva = {};
    const ia0 = prompts.length;
    let r = await turn(nueva, 'Hola', sNueva);
    check(/Bri Pilates – Movimiento Consciente/.test(r.reply) && /clase de cortesía/.test(r.reply) && /sí\/no/.test(r.reply), `saluda y pregunta si quiere la cortesía: "${r.reply.split('\n')[1]}"`);
    check(!/asistente virtual/.test(r.reply), 'saludo natural, sin "asistente virtual"');
    r = await turn(nueva, 'si', sNueva);
    check(r.reply.includes(agent.dateLabel(op1)) && r.reply.includes(agent.dateLabel(op2)) && !/mañana o/.test(r.reply), `solo el día, con las dos próximas fechas: ${agent.dateLabel(op1)} o ${agent.dateLabel(op2)}`);
    check([op1, op2].every((f) => [1, 3, 5].includes(new Date(`${f}T12:00:00`).getDay())), 'las fechas son lunes, miércoles o viernes');
    r = await turn(nueva, `el ${dowName(op2)}`, sNueva);
    check(/\*mañana\* o en la \*tarde\*/.test(r.reply), 'luego solo la jornada');
    r = await turn(nueva, 'en la mañana', sNueva);
    check(/6:00, 7:00, 8:00, 9:00 o 10:00 a\. m\./.test(r.reply), `luego solo la hora (horario abierto): "${r.reply}"`);
    r = await turn(nueva, 'a las 9', sNueva);
    check(/nombre/.test(r.reply) && activeBookings(nueva).length === 0, 'pide el nombre antes de agendar');
    owner.length = 0;
    r = await turn(nueva, 'Laura Gómez', sNueva);
    const bNueva = activeBookings(nueva);
    check(bNueva.length === 1 && bNueva[0].is_cortesia === 1 && bNueva[0].name === 'Laura Gómez', 'agenda la cortesía en la base');
    check(r.reply.includes(agent.dateLabel(op2)) && /9:00 a\. m\./.test(r.reply) && /forms\.gle\/PRUEBA/.test(r.reply), `confirma con fecha, hora y formulario: "${r.reply.split('\n')[0]}"`);
    check(owner.some((t) => /cortesía/i.test(t) && /Laura/.test(t)), 'a Bri le llega el aviso de la nueva cortesía');
    check(prompts.length > ia0, 'primero se le pregunta a la IA (agente); como está caída, responde el respaldo');

    console.log('\n1b) Persona nueva que pide información: no se explica el servicio');
    const curiosa = '573001110010@c.us';
    const sCur = {};
    script = [
        { accion: 'responder', respuesta: 'El plan de 4 clases vale *$350.000* 😊' },  // inventado: se descarta
        { accion: 'responder', respuesta: 'Bri te cuenta en la clase' }
    ];
    r = await turn(curiosa, 'cuanto vale el mes y como funciona?', sCur);
    check(!/350/.test(r.reply), 'el precio inventado ($350.000) nunca le llega a la persona');
    check(/en la cortesía te cuento todo/.test(r.reply) && /clase de cortesía/.test(r.reply) && /Te saluda/.test(r.reply), `solo invita a la cortesía: "${r.reply.replace(/\n/g, ' / ')}"`);
    check(/NO te presentes como "asistente virtual"/.test(agent.buildPrompt({ negocio: 'Bri Pilates' })) && /NUNCA se explica cómo funciona/.test(agent.buildPrompt({ negocio: 'Bri Pilates' })), 'el prompt: natural y sin explicar el servicio');
    const p0 = prompts[prompts.length - 1];
    check(/FICHA DEL ESTUDIO/.test(p0) && /persona nueva/.test(p0) && /CONVERSACIÓN GUIADA/.test(p0), 'la IA recibe la ficha, sabe que es persona nueva y en qué pregunta va');
    check(!/400\.000/.test(p0), 'la ficha no le da precios a la IA (los da Bri)');
    check(/@PRUEBA123/.test(p0) && /forms\.gle\/PRUEBA/.test(p0), 'la IA ve los datos de pago y el formulario del archivo privado');
    const cupos = cuposDe(p0);
    check(cupos.length >= 2 && cupos.every((c) => c.horas.every((h) => ['06:00', '07:00', '17:00', '18:00'].includes(h))), `cupos reales de clientas: 6 y 7 a. m., 5 y 6 p. m. (${cupos.slice(0, 3).map((c) => c.etiqueta).join(', ')})`);
    check(cupos.every((c) => !/^(sábado|domingo)/.test(c.etiqueta)), 'fines de semana sin agenda');
    const martesJueves = cupos.filter((c) => /^(martes|jueves)/.test(c.etiqueta));
    check(martesJueves.length > 0 && martesJueves.every((c) => !c.horas.includes('06:00') && !c.horas.includes('07:00')), 'martes y jueves solo tarde (la mañana es L-M-V)');
    script = [{ accion: 'responder', respuesta: 'ok', si_no: 'si' }];
    r = await turn(curiosa, 'bueno pues de una agéndame', sCur);
    check(r.reply.includes(agent.dateLabel(op1)), 'con un sí, sigue con el día');

    console.log('\n1c) Todo en un mensaje y clase llena: la cortesía igual queda (Bri la mueve después)');
    const rapida = '573001110013@c.us';
    const sRap = {};
    const lleno = store.findOrCreateSession('lunes', op1, '08:00', '09:00');
    while (store.incrementSessionCount(lleno.id)) { /* se llena la clase de las 8 */ }
    r = await turn(rapida, `quiero mi cortesía el ${dowName(op1)} a las 8 de la mañana`, sRap);
    check(/Te saluda/.test(r.reply) && /nombre/.test(r.reply), 'entiende día, jornada y hora juntos; solo falta el nombre');
    r = await turn(rapida, 'Ana', sRap);
    check(activeBookings(rapida).length === 1, 'agenda aunque la clase de las 8 esté llena (horario abierto para cortesías)');

    console.log('\n1d) "No" a la cortesía');
    const noQuiere = '573001110014@c.us';
    const sNo = {};
    await turn(noQuiere, 'buenas tardes', sNo);
    r = await turn(noQuiere, 'no gracias', sNo);
    check(/Cuando quieras/.test(r.reply) && activeBookings(noQuiere).length === 0, 'respeta el no, sin insistir');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n3) La cortesía es una sola vez: la segunda pasa a Bri');
    const manana = cupos.filter((c) => c.horas.includes('06:00') && c.horas.includes('07:00'));
    const dia1 = manana[0];
    const otro = manana.find((c) => c.fecha !== dia1.fecha && c.fecha !== op2) || manana[1];
    // 21 dic 2026: un día distinto al de su cortesía (op2). Con los festivos (25 dic) quedaban pocos días de mañana en la
    // lista y "otro" caía en el mismo día de su cortesía; ahí el bot, con razón, contestaba "ya tienes clase ese día".
    const otroDia = cupos.find((c) => c.horas.includes('07:00') && c.fecha !== op2) || otro;
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: otroDia.fecha, hora: '07:00' } }];
    owner.length = 0;
    r = await turn(nueva, `y el ${otroDia.etiqueta.split(' ')[0]} a las 7?`, sNueva);
    check(activeBookings(nueva).length === 1, 'no agenda una segunda cortesía');
    check(/Bri/.test(r.reply) && sNueva.phase === PHASE.WAITING_HUMAN, 'le pasa la solicitud a Bri');
    check(owner.some((t) => /Necesita plan/i.test(t)), 'Bri sabe que debe confirmarle el plan');
    r = await turn(nueva, 'ok gracias', sNueva);
    check(r.handled === false, 'mientras Bri la atiende, el agente no responde');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n4) Clienta con paquete: agenda, contador tipo Leo, ver, reagendar y cancelar');
    const clienta = '573001110002@c.us';
    store.upsertLocalClient(clienta, 'Camila Ruiz', '573001110002', 4);
    const sCl = {};
    script = [(content) => {
        check(/cliente con paquete/.test(content) && /4 clases/.test(content), 'la IA sabe que es cliente con paquete (palabra neutra, 26 dic 2026) y cuántas clases tiene');
        return { accion: 'agendar', respuesta: 'Va', cita: { fecha: dia1.fecha, hora: '07:00' } };
    }];
    r = await turn(clienta, `apartame el ${dia1.etiqueta.split(' ')[0]} a las 7`, sCl);
    check(activeBookings(clienta).length === 1 && activeBookings(clienta)[0].is_cortesia === 0, 'agenda (no como cortesía)');
    check(/Camila/.test(r.reply) && /Llevas \*1 de 4\*/.test(r.reply), `contador: "${(r.reply.match(/Llevas[^\n]*/) || [''])[0]}"`);

    script = [{ accion: 'ver_clases', respuesta: '' }];
    r = await turn(clienta, 'que clases tengo?', sCl);
    check(/próximas clases/i.test(r.reply) && /7:00 a\. m\./.test(r.reply), 've sus clases');

    const idViejo = activeBookings(clienta)[0].id;
    const sesionVieja = activeBookings(clienta)[0].session_id;
    script = [{ accion: 'reagendar', respuesta: '', reserva_id: idViejo, cita: { fecha: otro.fecha, hora: '06:00' } }];
    r = await turn(clienta, `muevela para el ${otro.etiqueta.split(' ')[0]} a las 6`, sCl);
    const tras = activeBookings(clienta);
    check(tras.length === 1 && tras[0].id !== idViejo, 'reagenda: queda una sola clase, la nueva');
    check(store.getSessionById(sesionVieja).booked_count === 0, 'el cupo viejo se libera');
    check(/Moví tu clase/.test(r.reply), 'le confirma el cambio');

    script = [{ accion: 'cancelar', respuesta: '' }];
    r = await turn(clienta, 'cancela mi clase porfa', sCl);
    check(activeBookings(clienta).length === 0 && /cancelé/i.test(r.reply), 'cancela y lo confirma');

    console.log('\n4b) Varias fechas en un mensaje: las agenda todas');
    const dosDias = manana.slice(0, 2);
    script = [{ accion: 'agendar', respuesta: '', citas: dosDias.map((x) => ({ fecha: x.fecha, hora: '06:00' })) }];
    r = await turn(clienta, `el ${dosDias[0].etiqueta.split(' ')[0]} y el ${dosDias[1].etiqueta.split(' ')[0]} a las 6`, sCl);
    check(activeBookings(clienta).length === 2 && dosDias.every((x) => r.reply.includes(x.etiqueta)), `agenda las dos: "${r.reply.replace(/\n/g, ' / ')}"`);
    for (const b of activeBookings(clienta)) store.cancelBooking(b.id);

    console.log('\n5) Hora fuera de la agenda (22 dic 2026, tono positivo): primero los horarios que hay; si insiste, pasa a Bri');
    owner.length = 0;
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: dia1.fecha, hora: '09:00' } }];
    r = await turn(clienta, 'a las 9 se puede?', sCl);
    check(activeBookings(clienta).length === 0, 'no agenda un horario sin cupo');
    check(/Los horarios disponibles en este momento son/.test(r.reply) && /Pronto vamos a ampliar/.test(r.reply) && !/no tenemos disponibilidad|no está disponible|no se puede/i.test(r.reply),
        `le ofrece los horarios en positivo: "${r.reply.split('\n')[0]}"`);
    check(owner.length === 0 && sCl.phase !== PHASE.WAITING_HUMAN, 'la primera vez no molesta a Bri');
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: dia1.fecha, hora: '09:00' } }];
    r = await turn(clienta, 'es que necesito a las 9', sCl);
    check(/Le pregunto a \*Bri\* si te puede abrir ese horario/.test(r.reply), `si insiste, se lo pregunta a Bri: "${r.reply}"`);
    check(sCl.phase === PHASE.WAITING_HUMAN && owner.some((t) => /insiste en esa hora/.test(t)), 'y Bri recibe la solicitud');

    console.log('\n5c) Embarazo o lesión (persona nueva): explica la valoración y pasa a Bri');
    const emb = '573001110011@c.us';
    const sEmb = {};
    owner.length = 0;
    script = [{ accion: 'pasar_al_dueno', motivo: 'salud', respuesta: '¡Claro que puedes! 💛 Antes de iniciar Bri te hace una valoración previa para ajustar la frecuencia y las recomendaciones médicas. No reemplaza una terapia.' }];
    r = await turn(emb, 'estoy embarazada, puedo hacer pilates?', sEmb);
    check(/valoración previa/.test(r.reply) && /Bri/.test(r.reply), 'explica la valoración previa y avisa que Bri le escribe');
    check(sEmb.phase === PHASE.WAITING_HUMAN && owner.some((t) => /SALUD/.test(t)), 'Bri recibe el caso de salud');

    console.log('\n5d) Clienta pide fin de semana: pasa la solicitud a Bri');
    const finde = '573001110012@c.us';
    store.upsertLocalClient(finde, 'Marta', '573001110012', 4);
    const sFin = {};
    owner.length = 0;
    script = [{ accion: 'pasar_al_dueno', motivo: 'agenda', respuesta: 'Los fines de semana no hay agenda, pero le paso tu solicitud a Bri 💛' }];
    r = await turn(finde, 'puedo el sabado?', sFin);
    check(sFin.phase === PHASE.WAITING_HUMAN && owner.some((t) => /FIN DE SEMANA/.test(t)), 'sábado: Bri recibe la solicitud para programarla a mano');

    console.log('\n6) Paquete agotado: pasa a Bri');
    const llena = '573001110003@c.us';
    store.upsertLocalClient(llena, 'Sofía', '573001110003', 1);
    // La clase ya tomada va en el mismo mes que la que pide, otro día (30 dic 2026): sin fecha contaba en el mes de hoy,
    // y cuando dia1 caía en el mes siguiente (cupo nuevo, 26 dic) la prueba fallaba según el día en que corría.
    const diaTomada = `${dia1.fecha.slice(0, 7)}-${dia1.fecha.slice(8, 10) === '01' ? '02' : '01'}`;
    const sesTomada = store.findOrCreateSession('Lunes', diaTomada, '08:00', '09:00');
    store.saveBooking({ id: 'ya_tomada', jid: llena, name: 'Sofía', day: 'Lunes', timeLabel: '8:00 am', status: 'confirmada', sessionId: sesTomada.id });
    const sLl = {};
    owner.length = 0;
    script = [{ accion: 'agendar', respuesta: 'Listo', cita: { fecha: dia1.fecha, hora: '06:00' } }];
    r = await turn(llena, `quiero el ${dia1.etiqueta.split(' ')[0]} a las 6`, sLl);
    check(activeBookings(llena).every((b) => b.id === 'ya_tomada'), 'no agenda por encima del paquete');
    check(/1 clases/.test(r.reply) && owner.some((t) => /clase extra|1 clases del mes/.test(t)), 'le explica y avisa a Bri');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n6b) Corto y sin suponer que es mujer (Johan, 5 dic 2026)');
    const hombre = '573001110040@c.us';
    store.upsertLocalClient(hombre, 'Johan', '573001110040', 4);
    script = [
        { accion: 'responder', respuesta: 'Te entiendo tanto, Johan. A veces el cuerpo siente lo que el corazón no puede decir. Aquí estamos para acompañarte con mucha suavidad y cariño en tu movimiento. ¿Quieres que mantengamos tus clases así o prefieres que movamos alguna para que te sientas más cómoda? 🙏 Estamos contigo en cada paso.' },
        { accion: 'responder', respuesta: 'Te entiendo, Johan, ánimo 💛 ¿Dejamos tus clases así o movemos alguna?' }
    ];
    r = await turn(hombre, 'ha sido una semana muy dura', {});
    check(!/cómoda/.test(r.reply) && r.reply.length <= 300, `la respuesta larga se descarta y sale la corta: "${r.reply}"`);
    const pr = agent.buildPrompt({ negocio: 'Bri Pilates' });
    check(/NO SUPONGAS QUE ES MUJER/.test(pr) && /UNA frase corta y sencilla de apoyo/.test(pr), 'el prompt pide no suponer el género y apoyo corto');
    check(/cómo habla de sí misma la persona/.test(pr) && /estoy cansado/.test(pr) && /habla neutro/.test(pr), 'el género sale de cómo habla la persona; si no se sabe, neutro');
    check(!/Bienvenida/.test(require('./handlers/flows/pilates.closedFlows').NO_INFO + ' ' + r.reply), 'el saludo fijo es neutro');

    console.log('\n6c) Dos respuestas largas seguidas: se recorta, nunca "no te entendí" (caso real 5 dic)');
    const largo2 = '573001110041@c.us';
    store.upsertLocalClient(largo2, 'Pedro', '573001110041', 4);
    const larga = 'Claro que sí, Pedro. Las clases son virtuales y duran una hora. Te conectas desde tu casa por Meet. Bri te acompaña en cada movimiento. ¿Quieres que te agende la próxima?';
    script = [{ accion: 'responder', respuesta: larga }, { accion: 'responder', respuesta: larga }];
    r = await turn(largo2, 'como son las clases?', {});
    check(!/no te entendí/i.test(r.reply), 'no responde "no te entendí"');
    check(/virtuales/.test(r.reply) && /agende/.test(r.reply) && r.reply.length <= 260, `queda lo esencial y la pregunta para avanzar: "${r.reply}"`);
    check(agent.shorten('Uno. Dos. Tres. Cuatro. ¿Cinco?') === 'Uno. Dos. ¿Cinco?', 'el recorte deja 2 frases y la pregunta');

    console.log('\n7) Nunca sin respuesta');
    const p4 = '573001110004@c.us';
    store.upsertLocalClient(p4, 'Diana', '573001110004', 4);
    owner.length = 0;
    script = ['throw'];
    r = await turn(p4, 'hola, una pregunta', {});
    check(/Bri/.test(r.reply) && owner.some((t) => /IA sin servicio/.test(t)), 'IA caída: respuesta segura y aviso a Bri');

    const p5 = '573001110005@c.us';
    const s5 = {};
    owner.length = 0;
    r = await turn(p5, 'quiero hablar con una persona', s5);
    check(s5.phase === PHASE.WAITING_HUMAN && owner.length === 1, '"hablar con una persona": pasa a Bri sin gastar IA');

    const p6 = '573001110006@c.us';
    store.upsertLocalClient(p6, 'Paula', '573001110006', 4);
    const s6 = {};
    owner.length = 0;
    script = [
        { accion: 'no_sabe', respuesta: 'Déjame confirmarlo con Bri y ya te cuento 🙏', pregunta_sin_respuesta: '¿hay parqueadero?' },
        { accion: 'no_sabe', respuesta: 'Eso también lo confirmo con Bri 🙏', pregunta_sin_respuesta: '¿y duchas?' }
    ];
    await turn(p6, 'hay parqueadero?', s6);
    check(owner.some((t) => /Esta pregunta te la dejo a ti, para darle la mejor respuesta/.test(t) && !/no supe/i.test(t) && /Conversación:/.test(t) && /lo aprendo/.test(t)), 'lo que no sabe le llega a Bri con la conversación (y que lo aprende)');
    await turn(p6, 'y duchas?', s6);
    check(s6.phase === PHASE.WAITING_HUMAN, 'a la segunda vez sin poder resolver, pasa a Bri');

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n9) Confirmación de la noche anterior (sí / no -> motivo)');
    const reminders = require('./services/pilatesDayBeforeReminders');
    const manIso = iso(new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1, 12));
    const sesMan = store.findOrCreateSession('lunes', manIso, '06:00', '07:00');
    const conf = { si: '573001110020@c.us', salud: '573001110021@c.us', personal: '573001110022@c.us' };
    for (const [k, jid] of Object.entries(conf)) {
        const nom = { si: 'Rosa', salud: 'Lucía', personal: 'Fabio' }[k];
        store.upsertLocalClient(jid, nom, jid.split('@')[0], 8);
        store.incrementSessionCount(sesMan.id); // la sesión cuenta sus reservas (sin esto, un sábado no hay nada que recordar)
        store.saveBooking({ id: `conf_${k}`, jid, name: nom, day: 'lunes', timeLabel: '6:00', status: 'confirmada', sessionId: sesMan.id });
    }
    const ctxR = { sessions: {} };
    for (const jid of Object.values(conf)) ctxR.sessions[jid] = {};
    const avisos = [];
    await reminders.checkAndSendDayBeforeReminders(null, ctxR, { minDelayMs: 0, maxDelayMs: 1, say: async (sock, jid, text) => { avisos.push({ jid, text }); } });
    check(avisos.filter((a) => Object.values(conf).includes(a.jid)).length === 3 && /Mañana te espero en .* a las \*6:00 a\. m\.\*/.test(avisos[0].text), `aviso de las 7 p. m.: "${avisos[0].text.split('\n')[1]}"`);
    const ia1 = prompts.length;
    r = await turn(conf.si, 'Sí', ctxR.sessions[conf.si]);
    check(/Te espero mañana/.test(r.reply) && store.getBookingById('conf_si').attendance_confirmed === 1, '"sí": queda confirmada');

    r = await turn(conf.salud, 'no', ctxR.sessions[conf.salud]);
    check(/por qué no puedes asistir/.test(r.reply), '"no": siempre pregunta el motivo');
    r = await turn(conf.salud, 'me duele mucho la espalda', ctxR.sessions[conf.salud]);
    check(/qué tan fuerte/i.test(r.reply), 'salud: pregunta qué tan fuerte es');
    owner.length = 0;
    r = await turn(conf.salud, 'moderada', ctxR.sessions[conf.salud]);
    check(ctxR.sessions[conf.salud].phase === PHASE.WAITING_HUMAN && owner.some((t) => /SALUD/.test(t) && /espalda/.test(t) && /moderada/.test(t)), 'y pasa a Bri para adaptar la clase');
    check(prompts.length > ia1, 'sí / no / dolor propio: primero entiende la IA (aquí caída: responde el respaldo)');

    await turn(conf.personal, 'no', ctxR.sessions[conf.personal]);
    script = [{ accion: 'responder', respuesta: '', motivo_ausencia: 'salud' }]; // la IA se confunde: el enfermo es el hijo
    r = await turn(conf.personal, 'mi hijo está enfermo y lo tengo que llevar al médico', ctxR.sessions[conf.personal]);
    const [re1, re2] = C.nextClassDays(manIso);
    check(/Deseo|Ánimo|resuelva/.test(r.reply) && r.reply.includes(agent.dateLabel(re1)) && r.reply.includes(agent.dateLabel(re2)), `personal: ánimo + día cerrado: "${r.reply.replace(/\n/g, ' / ')}"`);
    r = await turn(conf.personal, `el ${dowName(re1)}`, ctxR.sessions[conf.personal]);
    check(/A qué hora/.test(r.reply) && /6:00 a\. m\./.test(r.reply), 'luego la hora con los cupos de ese día');
    r = await turn(conf.personal, '6', ctxR.sessions[conf.personal]);
    const fab = store.getActiveBookingByJid(conf.personal);
    check(fab.length === 1 && fab[0].id !== 'conf_personal' && /Listo/.test(r.reply), 'reprograma: queda solo la clase nueva');

    console.log('\n10) Semana del sábado: "sí" agenda las mismas clases');
    const camp = require('./services/pilatesCampaign');
    const semJid = '573001110030@c.us';
    store.upsertLocalClient(semJid, 'Gloria', semJid.split('@')[0], 8);
    const sab = new Date(); sab.setDate(sab.getDate() + ((6 - sab.getDay() + 7) % 7));
    const lunesEsta = new Date(sab.getFullYear(), sab.getMonth(), sab.getDate() - 5, 12);
    const sesSem = store.findOrCreateSession('lunes', iso(lunesEsta), '07:00', '08:00');
    store.saveBooking({ id: 'sem_1', jid: semJid, name: 'Gloria', day: 'lunes', timeLabel: '7:00', status: 'confirmada', sessionId: sesSem.id });
    const plan = camp.nextWeekPlan(semJid, sab);
    const msgSem = camp.buildWeekMessage('Gloria', plan);
    check(plan.length === 1 && /mismas clases y horarios/.test(msgSem) && /7:00 a\. m\./.test(msgSem) && /\*sí\* o \*no\*/.test(msgSem), `pregunta cerrada: "${msgSem.replace(/\n/g, ' / ')}"`);
    const sSem = { briAgent: { semana: { step: 'si_no', clases: plan } } };
    r = await turn(semJid, 'si', sSem);
    check(store.getActiveBookingByJid(semJid).some((b) => store.getSessionById(b.session_id).date_iso === plan[0].fecha) && /semana quedó así/.test(r.reply), 'agenda la clase de la semana siguiente');

    console.log('\n11) Informe corto de la noche para Bri');
    const informe = require('./services/pilatesNightlyReport').buildReport(new Date());
    check(/cortesía/.test(informe) && /Laura/.test(informe), 'cortesías del día');
    check(/Fabio reprogramó \(mi hijo está enfermo/.test(informe), 'quién reprogramó y por qué');
    check(/🩺 Lucía: me duele mucho la espalda \(moderada\)/.test(informe), 'el caso de salud');
    check(/Mañana/.test(informe) && /Rosa ✅/.test(informe), 'quién viene mañana y quién confirmó');
    // 26 dic 2026: los sábados el informe trae además la semana que viene completa (PR #287, a propósito), así que el
    // límite de 10 líneas es para el resumen del día. Antes se contaba todo y la prueba fallaba solo los sábados.
    const lineas = informe.split('\n');
    const corte = lineas.findIndex((l) => /\*Semana que viene\*/.test(l));
    const delDia = corte === -1 ? lineas : lineas.slice(0, corte);
    check(delDia.length <= 10, `el resumen del día es conciso (${delDia.length} líneas)`);
    check((new Date().getDay() === 6) === (corte !== -1), new Date().getDay() === 6 ? 'el sábado trae la semana que viene' : 'entre semana no trae la semana que viene');
    console.log(informe.split('\n').map((l) => `     ${l}`).join('\n'));

    // ---------------------------------------------------------------------------------------------------------------
    console.log('\n8) Se enciende solo donde toca');
    agent._setDeps(null);
    const registry = require('./handlers/agent/agentRegistry');
    const settings = require('./services/settingsStore');
    const fromPanel = settings.aiEnabled();
    process.env.PILATES_AI_AGENT = '1';
    check(fromPanel === false || registry.active() === agent, 'PILATES_AI_AGENT=1 en pilates_clientas enciende el agente');
    process.env.BUSINESS_KEY = 'heladeria';
    check(registry.active() !== agent, 'en otro negocio no se enciende');
    process.env.BUSINESS_KEY = 'pilates_clientas';
    check(agent.shouldPresentRules() === false, 'sin presentador de carrito');

    console.log(`\nResultado: ${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* nada */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
