'use strict';

/**
 * Pruebas: el agente de Bri entiende la respuesta al aviso del sábado (26 dic 2026) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_bri_dia_sin_hora.js
 *
 * Qué pasó (Johan lo probó desde su número de prueba): al aviso "¿Qué días y a qué hora quieres tus clases la próxima
 * semana? (lunes, miércoles o viernes)" contestó "Holi el miércoles", "Si miercoles", "Agendo el viernes" y "Si". El bot
 * respondió saludos o "Perdón, no te entendí bien" y nunca agendó. Tres causas:
 *  1. Ese aviso (el de quien no tiene clases que repetir) no quedaba anotado como pregunta abierta: su respuesta llegaba
 *     sin contexto. Tampoco sobrevivía a un reinicio del bot ni a un cambio de identificador (@lid).
 *  2. La regla de agendar pedía día Y hora. Con "el miércoles" la IA escribía la lista de horas en su texto, el texto
 *     salía largo (4 frases) y al recortarlo quedaba "¿Te gustaría agendar alguna de estas clases?" SIN las clases.
 *  3. Un "sí" no sabía a qué le decía que sí (la IA no veía lo que se le había ofrecido).
 * Ahora (sin parches de formulario, la IA entiende y el programa revisa la agenda):
 *  - El aviso abierto queda anotado (y se reconstruye desde la base); la IA recibe la pregunta como pista.
 *  - La IA dice qué día entendió (cita.fecha sin hora) y el programa escribe las horas reales de ese día, completas.
 *  - Lo ofrecido se guarda (OFERTA PENDIENTE) y la IA lo ve para entender "sí", "esa" o "a las 7".
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-dia-sin-hora-'));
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
const camp = require('./services/pilatesCampaign');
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
    const handled = await agent.processMessage(null, jid, text, session, {});
    const replies = (chats[jid] || []).filter((m) => m.fromMe).slice(before).map((m) => m.text);
    return { handled, reply: replies.join('\n') };
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const dow = (f) => new Date(`${f}T12:00:00`).getDay();
/** El próximo día con ese número de semana (desde dentro de 2 días) que tenga clase normal y cupos. */
function nextClassDay(n) {
    let f = addDays(iso(new Date()), 2);
    for (let i = 0; i < 60; i++, f = addDays(f, 1)) {
        if (dow(f) === n && !festivos.noClass(f) && flow.getOfferedSlots(f).length) return f;
    }
    return null;
}
/** El próximo domingo (no hay clase). */
function nextSunday() { let f = addDays(iso(new Date()), 1); while (dow(f) !== 0) f = addDays(f, 1); return f; }

(async () => {
    console.log('\n📅 Bri: entiende "el miércoles" y "sí" al aviso del sábado (IA simulada)\n');

    const W = nextClassDay(3);
    const wLabel = agent.dateLabel(W);
    const horasW = flow.getOfferedSlots(W).map((s) => s.start);
    const johan = '573130000001@c.us';
    store.upsertLocalClient(johan, 'Johan Prueba', '573130000001', 8);

    console.log('0) Lo que fallaba: la lista de horas escrita por la IA se recortaba');
    const larga = `¡Hola! Qué bueno saludarte. Para el ${wLabel} tengo cupo a las 6:00 a. m., 7:00 a. m. y 6:00 p. m. ¿Te gustaría agendar alguna de estas clases?`;
    check(agent.shorten(larga) === '¡Hola! Qué bueno saludarte. ¿Te gustaría agendar alguna de estas clases?', 'antes: al recortar quedaba "alguna de estas clases" sin las clases (por eso ahora el programa escribe la lista)');

    console.log('\n1) El aviso abierto queda anotado como pregunta');
    const ctx = { sessions: {} };
    const sent = [];
    await camp.runWeekConfirmation(null, ctx, { say: async (s, jid, text) => { sent.push({ jid, text }); }, minDelayMs: 0, maxDelayMs: 1 });
    const aviso = sent.find((x) => x.jid === johan);
    check(aviso && /¿Qué días y a qué hora quieres tus clases la próxima semana\?/.test(aviso.text), 'sin clases que repetir, le llega la pregunta abierta');
    const session = ctx.sessions[johan];
    check(session && session.briAgent && session.briAgent.semana && session.briAgent.semana.step === 'dias', 'y su chat queda con la pregunta abierta (antes quedaba vacío)');
    chats[johan] = [{ fromMe: true, text: aviso.text }];

    console.log('\n2) "Holi el miércoles Mor ?" -> le muestra las horas reales del miércoles');
    let visto = '';
    script = [(content) => { visto = content; return { accion: 'responder', respuesta: '¡Hola! Qué bueno saludarte 😊', cita: { fecha: W, hora: '' } }; }];
    let r = await turn(johan, 'Holi el miércoles Mor ?', session);
    check(/En el aviso del sábado le preguntamos/.test(visto) && /un día sin hora/i.test(visto), 'la IA sabe qué se le preguntó y qué devolver con un día sin hora');
    check(r.reply.includes(`El *${wLabel}* tengo cupo a las`) && horasW.every((h) => r.reply.includes(`*${agent.timeLabel(h)}*`)), `le muestra TODAS las horas con cupo de ese día: "${r.reply.split('\n').slice(-2).join(' / ')}"`);
    check(/¿Cuál te aparto\?$/.test(r.reply), 'y cierra con una pregunta concreta');
    check(r.reply.startsWith('¡Hola! Qué bueno saludarte 😊'), 'la frase corta de la IA va primero, siguiendo la conversación');
    check(session.briAgent.oferta && session.briAgent.oferta.dias[0].fecha === W, 'queda guardado lo que se le ofreció');

    console.log('\n3) "Si miercoles" -> la IA ve la oferta; sin hora elegida, el programa le pregunta cuál');
    script = [(content) => { visto = content; return { accion: 'agendar', respuesta: '', cita: { fecha: W, hora: '' } }; }];
    r = await turn(johan, 'Si miercoles', session);
    check(visto.includes(`OFERTA PENDIENTE`) && visto.includes(`(${W})`), 'la IA recibe la oferta pendiente');
    check(r.reply.startsWith(`¿A qué hora te aparto el *${wLabel}*? Tengo`) && (r.reply.match(/\?/g) || []).length === 1, `pregunta la hora con otras palabras y una sola pregunta: "${r.reply}"`);
    check(!/no te entend/i.test(r.reply), 'nunca "no te entendí"');

    console.log('\n4) "a las 7" -> agenda');
    const hora = horasW.includes('07:00') ? '07:00' : horasW[0];
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: W, hora } }];
    r = await turn(johan, `a las ${Number(hora.slice(0, 2))}`, session);
    check(/Te espero el \*/.test(r.reply) && store.getActiveBookingByJid(johan).length === 1, `queda agendado: "${r.reply.split('\n')[0]}"`);
    check(!session.briAgent.oferta && !session.briAgent.semana, 'la oferta y la pregunta del sábado se cierran');

    console.log('\n5) Un día sin clase ("agendo el domingo") -> le ofrece los cupos más cercanos y entiende el "sí"');
    const ana = '573130000002@c.us';
    store.upsertLocalClient(ana, 'Ana Prueba', '573130000002', 8);
    const sa = {};
    const D = nextSunday();
    script = [{ accion: 'responder', respuesta: '', cita: { fecha: D, hora: '' } }];
    r = await turn(ana, 'Agendo el domingo', sa);
    check(r.reply.includes(`El *${agent.dateLabel(D)}* no tengo clase`) && /cupos más cercanos/.test(r.reply), `en positivo, con los cupos que sí hay: "${r.reply.split('\n')[0]}"`);
    const ofrecida = sa.briAgent.oferta && sa.briAgent.oferta.dias[0];
    check(!!ofrecida, 'lo que se le ofreció queda guardado');
    script = [(content) => { visto = content; return { accion: 'agendar', respuesta: '', cita: { fecha: ofrecida.fecha, hora: ofrecida.horas[0] } }; }];
    r = await turn(ana, 'Si', sa);
    check(visto.includes('OFERTA PENDIENTE') && visto.includes(ofrecida.fecha), 'con "Si" la IA ve qué se le ofreció');
    check(/Te espero el \*/.test(r.reply), 'y agenda el primero de la oferta');

    console.log('\n6) Bot reiniciado (o contestó desde su @lid): la pregunta del sábado sale de la base');
    const luisa = '573130000003@c.us';
    store.upsertLocalClient(luisa, 'Luisa Prueba', '573130000003', 8);
    store.recordEvent('semana_pregunta', { jid: luisa, name: 'Luisa Prueba' }, Date.now() - 3600e3);
    const sl = {}; // sesión vacía, como después de un reinicio
    script = [(content) => { visto = content; return { accion: 'agendar', respuesta: '', cita: { fecha: W, hora: '' } }; }];
    r = await turn(luisa, 'el miércoles porfa', sl);
    check(/En el aviso del sábado le preguntamos/.test(visto), 'la IA recibe la pregunta del sábado aunque la memoria del chat estaba vacía');
    check(r.reply.includes(`El *${wLabel}* tengo cupo a las`), 'y le ofrece las horas del miércoles');
    store.recordEvent('semana_pregunta', { jid: '573130000004@c.us' }, Date.now() - 7200e3);
    store.recordEvent('agendo', { jid: '573130000004@c.us' }, Date.now() - 3600e3);
    const T4 = { state: {}, d: { now: () => new Date(), store }, profile: { proximas: [], jids: ['573130000004@c.us'] }, jid: '573130000004@c.us' };
    check(C.weekQuestionFromStore(T4, Date.now()) === null, 'si ya agendó después de la pregunta, no se reabre');

    console.log('\n7) Si dice "no" a las mismas clases, la pregunta de los días queda abierta');
    const st = { semana: { step: 'si_no', clases: [{ fecha: W, start: horasW[0] }], at: Date.now() } };
    const sm = {};
    const T5 = { state: st, d: { now: () => new Date(), store }, profile: { nombre: 'Sara', proximas: [], jids: ['5731300005@c.us'] }, jid: '5731300005@c.us', h: { send: async (t) => sm.out = t } };
    check((await C.handle(T5, 'no')).hint, 'la respuesta la entiende la IA (pista), no una lista de palabras');
    await C.afterAi(T5, { accion: 'responder', respuesta: '', siNo: 'no' }, 'no');
    check(st.semana && st.semana.step === 'dias' && /¿Qué días y a qué hora/.test(sm.out), 'le pregunta qué días y deja esa pregunta abierta');

    console.log('\n7b) "500" después de ofrecerle las horas -> 5:00 a. m. (aunque la IA falle)');
    const pedro = '573130000006@c.us';
    store.upsertLocalClient(pedro, 'Pedro Prueba', '573130000006', 8);
    const sp = {};
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: W, hora: '' } }];
    await turn(pedro, 'el miércoles', sp);
    check(agent.hourCandidates('500', horasW).join() === (horasW.includes('05:00') ? '05:00' : ''), '"500" se lee como 5:00 a. m.');
    check(agent.hourCandidates('5', ['05:00', '17:00']).length === 2 && agent.hourCandidates('5 pm', ['05:00', '17:00']).join() === '17:00'
        && agent.hourCandidates('lunes 28 a las 7', ['07:00', '19:00']).length === 2 && agent.hourCandidates('7am', ['07:00', '19:00']).join() === '07:00', '"5" sola queda en duda (mañana o tarde); "5 pm", "7am" y "lunes 28 a las 7" se leen bien');
    const h500 = horasW.includes('05:00') ? '05:00' : null;
    if (h500) {
        script = [(content) => { visto = content; return { accion: 'responder', respuesta: '' }; }, { accion: 'responder', respuesta: '' }]; // la IA falla dos veces
        r = await turn(pedro, '500', sp);
        check(/SU MENSAJE PARECE UNA HORA DE LA OFERTA/.test(visto) && visto.includes('05:00'), 'la IA recibe que "500" parece la hora 5:00 de la oferta');
        check(/Te espero el \*/.test(r.reply) && !/no te entend/i.test(r.reply), `aunque la IA no responda bien, agenda las 5:00 en vez de "no te entendí": "${r.reply.split('\n')[0]}"`);
    }

    check(owner.length === 0, 'hasta aquí nada de esto molesta a Bri');

    console.log('\n7c) Sin clases este mes: se le dice ANTES de escoger hora, y en palabras neutras');
    const mario = '573130000007@c.us';
    store.upsertLocalClient(mario, 'Mario Prueba', '573130000007', 1);
    const hoyIso = iso(new Date());
    // Una clase de este mes ya agendada (su único cupo).
    let mismoMes = null;
    for (let f = addDays(hoyIso, 1); f.slice(0, 7) === hoyIso.slice(0, 7); f = addDays(f, 1)) { if (flow.getOfferedSlots(f).length && !festivos.noClass(f)) { mismoMes = f; break; } }
    let otroDia = null;
    if (mismoMes) for (let f = addDays(mismoMes, 1); f.slice(0, 7) === hoyIso.slice(0, 7); f = addDays(f, 1)) { if (flow.getOfferedSlots(f).length && !festivos.noClass(f)) { otroDia = f; break; } }
    if (mismoMes && otroDia) {
        const slot = flow.getOfferedSlots(mismoMes)[0];
        const ses = store.findOrCreateSession('x', mismoMes, slot.start, slot.end);
        store.incrementSessionCount(ses.id);
        store.saveBooking({ id: `b_${mario}`, jid: mario, name: 'Mario Prueba', phone: '', day: 'x', timeLabel: slot.start, status: 'confirmada', sessionId: ses.id, calendarSynced: false, calendarEventId: null, isCortesia: false });
        const sm2 = {};
        owner.length = 0;
        script = [(content) => { visto = content; return { accion: 'agendar', respuesta: '', cita: { fecha: otroDia, hora: '' } }; }];
        r = await turn(mario, `quiero el ${agent.dateLabel(otroDia)}`, sm2);
        check(/YA USÓ LAS CLASES DE ESTE MES/.test(visto), 'la IA sabe desde el principio que ya usó las clases del mes');
        check(/Ya tomaste tus \*1 clases\* de este mes/.test(r.reply) && !/tengo cupo a las/.test(r.reply), `se le dice de una vez, sin hacerle escoger hora: "${r.reply}"`);
        check(owner.some((t) => /cliente con paquete\) necesita tu atención/.test(t)) && !owner.some((t) => /\(clienta\)|que la atiendas/.test(t)), 'el aviso a Bri es neutro: "(cliente con paquete) necesita tu atención"');
    } else console.log('  (sin días de clase este mes para probar el cupo: se salta)');

    console.log('\n7d) Una clase del mes que viene cuenta en el cupo del mes que viene');
    const ym = (f) => f.slice(0, 7);
    const luego = addDays(hoyIso, 40);
    const ses2 = store.findOrCreateSession('x', luego, '07:00', '08:00');
    store.saveBooking({ id: 'b_mes_siguiente', jid: '573130000008@c.us', name: 'Nora', phone: '', day: 'x', timeLabel: '07:00', status: 'confirmada', sessionId: ses2.id, calendarSynced: false, calendarEventId: null, isCortesia: false });
    check(store.countBookingsThisMonth('573130000008@c.us') === 0 && store.countBookingsThisMonth('573130000008@c.us', ym(luego)) === 1, 'se pidió hoy pero es de otro mes: no gasta el cupo de este mes');

    console.log('\n8) Lo que recibe la IA');
    const sys = agent.buildPrompt(require('./v2/businessCard').load());
    check(/4a\. DÍA SIN HORA/.test(sys) && /NUNCA escribas tú la lista de horas/.test(sys), 'regla 4a: día sin hora -> el sistema muestra las horas');
    check(/4e\. RESPUESTAS CORTAS/.test(sys) && /OFERTA PENDIENTE/.test(sys), 'regla 4e: un "sí" responde a lo último ofrecido');
    const v = agent.validate({ accion: 'agendar', respuesta: '', cita: { fecha: W, hora: '' } }, { sources: '', lastBot: '' });
    check(v.ok && v.dias.length === 1 && v.dias[0] === W && !v.cita, 'un día sin hora ya no se pierde al validar');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
