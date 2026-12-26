'use strict';

/**
 * Pruebas: el bot de Bri como AGENTE (26 dic 2026, regla 16c) — IA SIMULADA, base temporal. Nunca gasta tokens.
 * Correr: node test_bri_agente_lenguaje_natural.js
 *
 * Johan: "Ya no podemos seguir parchando… necesito que sea un agente, no tanto de flujo, sino que entienda 5 de la
 * mañana, 6 de la mañana, lo que sea… que sepa más las fechas… y muy importante, que no agende primero, sino que mire
 * cuántas clases le quedan y ahí sí agende. Porque imagínate, toca reagendar todo y después dice que no puede."
 *
 * Qué se prueba:
 *  1. Las preguntas pendientes (confirmación de la noche, cortesía) ya no se deciden con listas de palabras: la IA
 *     entiende y el programa aplica. Muchas formas de decir "sí" llegan a la IA. Un "no sé si pueda, ¿a qué hora es?"
 *     (que la lista vieja leía como "no") se contesta como pregunta.
 *  2. Herramientas de consulta: la IA pide los cupos de un día lejano o las clases que le quedan en otro mes, el
 *     programa se los da desde la base y ella decide.
 *  3. Mover una clase: mientras escoge la hora nueva, su "a las 7" mueve ESA clase (no agenda otra).
 *  4. Primero revisar, después mover: si la pasa a un mes sin clases disponibles, se le dice antes de moverla.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-agente-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.MUTED_STORE_PATH = path.join(tmp, 'muted_chats.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({
    pagos: ['Bre-B (llave de prueba): @PRUEBA123'],
    enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' }
}));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;

const store = require('./services/pilatesStore');
const agent = require('./handlers/flows/pilates.agent');
const C = require('./handlers/flows/pilates.closedFlows');
const festivos = require('./services/pilatesFestivos');
const flow = require('./handlers/flows/pilates_clientas.flow')._internal;

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

const chats = {};
const owner = [];
let script = [];
const prompts = [];

agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    knownContact: async () => false,
    model: async (system, content) => {
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        return JSON.stringify(typeof step === 'function' ? step(content) : step);
    }
});

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = (chats[jid] || []).filter((m) => m.fromMe).length;
    await agent.processMessage(null, jid, text, session, {});
    return (chats[jid] || []).filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const hoy = iso(new Date());
/** Días de clase normal con cupo, desde `desde` (n de ellos). */
function classDays(desde, n, pred = () => true) {
    const out = [];
    let f = desde;
    for (let i = 0; i < 120 && out.length < n; i++, f = addDays(f, 1)) {
        if (!festivos.noClass(f) && flow.getOfferedSlots(f).length && pred(f)) out.push(f);
    }
    return out;
}
function book(jid, name, fecha, start) {
    const slot = flow.getOfferedSlots(fecha).find((s) => s.start === start) || flow.getOfferedSlots(fecha)[0];
    const ses = store.findOrCreateSession('x', fecha, slot.start, slot.end);
    store.incrementSessionCount(ses.id);
    const id = `b_${jid}_${fecha}`;
    store.saveBooking({ id, jid, name, phone: '', day: 'x', timeLabel: slot.start, status: 'confirmada', sessionId: ses.id, calendarSynced: false, calendarEventId: null, isCortesia: false });
    return { id, ses, slot };
}

/** Sesión con la pregunta de la noche pendiente para esa clase (como la deja el aviso de las 7 p. m.). */
function pendiente(bookingId) {
    const b = store.getBookingById(bookingId);
    const ses = store.getSessionById(b.session_id);
    return { briAgent: { confirmar: { step: 'si_no', bookingId, fecha: ses.date_iso, hora: ses.start_time, nombre: b.name } } };
}

(async () => {
    console.log('\n🤖 Bri como agente: entiende lenguaje natural y usa herramientas (IA simulada)\n');

    console.log('1) Confirmación de la noche: muchas formas de decir "sí", todas las entiende la IA');
    const [manana] = classDays(addDays(hoy, 1), 1);
    const formas = ['Sí', 'sip', 'de una, ahí estaré', '👍', 'claro que voy', 'listo nos vemos', 'obvio jaja', 'ahí estaré a las 6'];
    let i = 0;
    for (const forma of formas) {
        const jid = `57300990${String(++i).padStart(4, '0')}@c.us`;
        store.upsertLocalClient(jid, `Prueba ${i}`, jid.split('@')[0], 8);
        const { id, ses } = book(jid, `Prueba ${i}`, manana, '06:00');
        store.markSessionDayBeforeReminded(ses.id);
        const antes = prompts.length;
        let visto = '';
        script = [(content) => { visto = content; return { accion: 'responder', respuesta: '', si_no: 'si' }; }];
        await turn(jid, forma, pendiente(id));
        const ok = store.getBookingById(id).attendance_confirmed === 1 && prompts.length === antes + 1 && /confirmación de su clase de mañana/.test(visto);
        check(ok, `"${forma}": la IA lo entiende y queda confirmada`);
    }

    console.log('\n1b) Lo que una lista de palabras entendía mal');
    check(C.siNo('no sé si pueda, ¿a qué hora es?') === 'no', 'antes: la lista leía "no sé si pueda…" como un NO');
    const duda = '573009900099@c.us';
    store.upsertLocalClient(duda, 'Duda Prueba', '573009900099', 8);
    const bd = book(duda, 'Duda Prueba', manana, '06:00');
    store.markSessionDayBeforeReminded(bd.ses.id);
    const sd = pendiente(bd.id);
    script = [{ accion: 'responder', respuesta: 'Es mañana a las *6:00 a. m.* 😊 ¿Te espero?' }];
    let r = await turn(duda, 'no sé si pueda, ¿a qué hora es?', sd);
    check(/6:00 a\. m\./.test(r) && !/por qué no puedes/i.test(r), `ahora se contesta como pregunta, sin preguntarle el motivo de faltar: "${r}"`);
    check(store.getBookingById(bd.id).attendance_confirmed !== 1 && store.getActiveBookingByJid(duda).length === 1, 'su clase sigue igual, esperando su respuesta');
    script = [{ accion: 'responder', respuesta: '', si_no: 'si' }];
    await turn(duda, 'ah bueno, a esa hora sí puedo', sd);
    check(store.getBookingById(bd.id).attendance_confirmed === 1, 'y cuando dice que sí con sus palabras, queda confirmada');

    console.log('\n1c) Si la IA está caída, el respaldo de reglas igual atiende lo simple');
    const caida = '573009900098@c.us';
    store.upsertLocalClient(caida, 'Caída Prueba', '573009900098', 8);
    const bc = book(caida, 'Caída Prueba', manana, '06:00');
    store.markSessionDayBeforeReminded(bc.ses.id);
    script = [];
    await turn(caida, 'sí', pendiente(bc.id));
    check(store.getBookingById(bc.id).attendance_confirmed === 1, 'con la IA caída, un "sí" claro igual confirma');

    console.log('\n2) Herramienta ver_cupos: un día lejano que no está en la lista');
    const nora = '573009900010@c.us';
    store.upsertLocalClient(nora, 'Nora Prueba', '573009900010', 8);
    const [lejos] = classDays(addDays(hoy, 25), 1, (f) => flow.getOfferedSlots(f).some((s) => s.start === '06:00'));
    let segunda = '';
    script = [
        { accion: 'consultar', respuesta: '', consulta: { herramienta: 'ver_cupos', fecha: lejos } },
        (content) => { segunda = content; return { accion: 'agendar', respuesta: '', cita: { fecha: lejos, hora: '06:00' } }; }
    ];
    r = await turn(nora, `para el ${agent.dateLabel(lejos)} a las 6 de la mañana hay cupo?`, {});
    check(/RESULTADO DE TU CONSULTA/.test(segunda) && segunda.includes(`ver_cupos ${lejos}`) && segunda.includes('06:00'), 'la IA pidió los cupos de ese día y el programa se los dio desde la agenda');
    check(/Te espero el \*/.test(r) && store.getActiveBookingByJid(nora).length === 1, `con el dato, agenda: "${r.split('\n')[0]}"`);

    console.log('\n2b) Herramienta clases_que_le_quedan: revisa ANTES de ofrecer');
    const tita = '573009900011@c.us';
    store.upsertLocalClient(tita, 'Tita Prueba', '573009900011', 1);
    const mesQueViene = iso(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)).slice(0, 7);
    const [enMes] = classDays(`${mesQueViene}-01`, 1);
    book(tita, 'Tita Prueba', enMes, '06:00'); // su única clase del mes que viene ya está tomada
    segunda = '';
    script = [
        { accion: 'consultar', respuesta: '', consulta: { herramienta: 'clases_que_le_quedan', mes: mesQueViene } },
        (content) => { segunda = content; return { accion: 'responder', respuesta: 'Ya tienes tu clase de ese mes agendada 😊 Si quieres una extra, le pregunto a Bri.' }; }
    ];
    r = await turn(tita, 'quiero otra clase el mes que viene', {});
    check(segunda.includes(`clases_que_le_quedan ${mesQueViene}: 1 clases, tomadas o agendadas 1, le quedan 0`), 'la IA ve cuántas le quedan en ese mes antes de ofrecer horas');
    check(/PRIMERO REVISA, DESPUÉS ACTÚA/.test(agent.buildPrompt(require('./v2/businessCard').load())), 'regla 0b del prompt: primero revisa, después actúa');

    console.log('\n3) Mover una clase: su "a las 7" mueve ESA clase, no agenda otra');
    const mara = '573009900012@c.us';
    store.upsertLocalClient(mara, 'Mara Prueba', '573009900012', 8);
    const [d1, d2] = classDays(addDays(hoy, 3), 2, (f) => f.slice(0, 7) === addDays(hoy, 3).slice(0, 7) || true);
    const vieja = book(mara, 'Mara Prueba', d1, '06:00');
    const sm = {};
    script = [{ accion: 'reagendar', respuesta: '', reserva_id: vieja.id, cita: { fecha: d2, hora: '' } }];
    r = await turn(mara, `muéveme la del ${agent.dateLabel(d1)} para el ${agent.dateLabel(d2)}`, sm);
    check(r.includes(`*${agent.dateLabel(d2)}*`) && /¿Cuál te aparto\?/.test(r), 'le muestra las horas del día nuevo');
    check(sm.briAgent.mover && sm.briAgent.mover.id === vieja.id, 'queda anotado qué clase se está moviendo');
    const horaNueva = flow.getOfferedSlots(d2).map((s) => s.start).find((h) => h === '07:00') || flow.getOfferedSlots(d2)[0].start;
    let visto = '';
    script = [(content) => { visto = content; return { accion: 'agendar', respuesta: '', cita: { fecha: d2, hora: horaNueva } }; }];
    r = await turn(mara, 'a las 7 de la mañana', sm);
    const activas = store.getActiveBookingByJid(mara);
    check(/ESTÁS MOVIENDO SU CLASE/.test(visto), 'la IA sabe que la hora es para mover esa clase');
    check(activas.length === 1 && activas[0].id !== vieja.id && /Moví tu clase/.test(r), `la mueve (queda una sola clase): "${r.split('\n')[0]}"`);

    console.log('\n4) Primero revisar, después mover: a un mes sin clases disponibles se le dice antes');
    const lia = '573009900013@c.us';
    store.upsertLocalClient(lia, 'Lia Prueba', '573009900013', 1);
    const [esteMes] = classDays(addDays(hoy, 1), 1, (f) => f.slice(0, 7) === hoy.slice(0, 7));
    const [otroMes1, otroMes2] = classDays(`${mesQueViene}-01`, 2);
    if (esteMes) {
        const suClase = book(lia, 'Lia Prueba', esteMes, '06:00');
        book(lia, 'Lia Prueba', otroMes1, '06:00'); // el mes que viene ya tiene su única clase
        owner.length = 0;
        script = [{ accion: 'reagendar', respuesta: '', reserva_id: suClase.id, cita: { fecha: otroMes2, hora: flow.getOfferedSlots(otroMes2)[0].start } }];
        r = await turn(lia, `pásame la clase de ${agent.dateLabel(esteMes)} para el ${agent.dateLabel(otroMes2)}`, {});
        check(/Ya tomaste tus \*1 clases\* de ese mes/.test(r) && store.getBookingById(suClase.id).status !== 'cancelada', `se le dice antes y su clase no se toca: "${r}"`);
    } else console.log('  (no quedan días de clase este mes para probarlo: se salta)');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
