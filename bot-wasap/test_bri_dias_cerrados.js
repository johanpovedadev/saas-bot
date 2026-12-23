'use strict';

/**
 * Pruebas: días que Bri cierra del todo (23 dic 2026) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_bri_dias_cerrados.js
 *
 * Johan: "que el bot de Bri no agende el 24, 25, 31 y 1", apagado hasta que Bri confirme qué días cierra.
 * Qué se prueba:
 *  - El módulo genérico (services/diasCerrados.js): la ficha apagada no cierra nada; prendida, sí; nombres amables.
 *  - Un día cerrado no ofrece cupos ni cortesía, la IA lo ve CERRADO en el calendario y tiene la regla 4d.
 *  - Si alguien lo pide, se le dice en positivo y se le ofrecen otros cupos; no se anota ni se le avisa a Bri.
 *    Un festivo cerrado del todo tampoco se abre por aforo.
 *  - Bri cierra o reabre desde su chat ("el 24 y el 31 no abro" / "al final el 31 sí abro"); al cerrar le dice quién
 *    ya tenía clase; lo que dice Bri gana sobre la ficha.
 *  - La noche anterior a un día cerrado no se pide confirmación, y la propuesta del sábado lo deja por fuera.
 * Las fechas se calculan desde hoy, para que la prueba siga sirviendo después de diciembre.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-dias-cerrados-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.MUTED_STORE_PATH = path.join(tmp, 'muted_chats.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
const FICHA = path.join(tmp, 'pilates_clientas.json');
const fichaOriginal = JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), 'utf8'));
fs.writeFileSync(FICHA, JSON.stringify(fichaOriginal));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Bre-B (llave de prueba): @PRUEBA123'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = FICHA;
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.PILATES_OWNER_AGENT;
delete process.env.PILATES_FESTIVOS;

const diasCerrados = require('./services/diasCerrados');
const festivosCo = require('./services/festivosColombia');
const festivos = require('./services/pilatesFestivos');
const store = require('./services/pilatesStore');
const flowMod = require('./handlers/flows/pilates_clientas.flow');
const flow = flowMod._internal;
const C = require('./handlers/flows/pilates.closedFlows');
const agent = require('./handlers/flows/pilates.agent');
const owner = require('./handlers/flows/pilates.owner.agent');
const campaign = require('./services/pilatesCampaign');
const reminders = require('./services/pilatesDayBeforeReminders');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const dow = (f) => new Date(`${f}T12:00:00`).getDay();

/** Días normales de clase (lunes a viernes, sin festivo) desde dentro de 3 días. */
function normalDays(n) {
    const out = [];
    let f = addDays(iso(new Date()), 3);
    while (out.length < n) { if (dow(f) >= 1 && dow(f) <= 5 && !festivosCo.isHoliday(f)) out.push(f); f = addDays(f, 1); }
    return out;
}
function nextWeekdayHoliday() {
    let f = addDays(iso(new Date()), 2);
    for (let i = 0; i < 800; i++, f = addDays(f, 1)) if (festivosCo.isHoliday(f) && dow(f) >= 1 && dow(f) <= 5) return f;
    return null;
}
function writeFicha(cierres) {
    fs.writeFileSync(FICHA, JSON.stringify({ ...fichaOriginal, cierres }));
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000)); // otra fecha de modificación: la ficha se relee
    fs.utimesSync(FICHA, t, t);
}

const [D, N, D2, P, N2, P3] = normalDays(6);
// Así escribe las fechas la asistente de Bri ("mié 30 dic").
const briLabel = (f) => { const d = new Date(`${f}T12:00:00`); return `${['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'][d.getDay()]} ${d.getDate()} ${['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][d.getMonth()]}`; };
const DAY_KEYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const F = nextWeekdayHoliday();
const F2 = (() => { let f = addDays(F, 1); for (let i = 0; i < 800; i++, f = addDays(f, 1)) if (festivosCo.isHoliday(f) && dow(f) >= 1 && dow(f) <= 5) return f; return null; })();

const sent = [];
const ownerNotices = [];
let script = [];
const chats = {};
const fakeModel = async (system, content) => {
    const step = script.shift();
    if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
    return JSON.stringify(typeof step === 'function' ? step(content) : step);
};
agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { ownerNotices.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    model: fakeModel
});
const BRI = '573000001207@c.us';
owner._setDeps({
    say: async (sock, jid, text) => { sent.push({ jid, text }); },
    model: fakeModel,
    ownerJids: () => [BRI],
    aiEnabled: () => null,
    audit: () => {},
    history: () => []
});

async function turn(jid, text, session = {}) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = chats[jid].filter((m) => m.fromMe).length;
    await agent.processMessage(null, jid, text, session, {});
    return chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
}
async function bri(text) {
    const before = sent.length;
    await owner.processMessage(null, BRI, text, {}, {});
    return sent.slice(before).map((m) => m.text).join('\n');
}

(async () => {
    console.log(`\n🎄 Días que Bri cierra del todo (IA simulada). Prueba con ${agent.dateLabel(D)}, ${agent.dateLabel(D2)} y el festivo ${agent.dateLabel(F)}\n`);

    console.log('1) Módulo genérico (para cualquier agente de citas)');
    check(diasCerrados.cardClosures({ cierres: { activo: false, fechas: [D] } }).size === 0, 'con "activo": false no cierra nada');
    check(diasCerrados.cardClosures({}).size === 0, 'sin bloque "cierres" tampoco');
    const m = diasCerrados.cardClosures({ cierres: { activo: true, fechas: [{ fecha: D, motivo: 'Viaje' }, '2026-12-24', 'mal', { fecha: N, jornada_cerrada: 'noche' }] } });
    check(m.get(D).motivo === 'Viaje' && m.get('2026-12-24').motivo === 'Nochebuena' && m.size === 3, 'prendida: toma el motivo, pone uno amable si falta y salta fechas mal escritas');
    check(m.get(D).jornada === null && m.get(N).jornada === 'tarde', 'sin "jornada_cerrada" cierra todo el día; "noche" cuenta como tarde');
    check(diasCerrados.jornadaOf('09:00') === 'manana' && diasCerrados.jornadaOf('17:00') === 'tarde' && diasCerrados.jornadaOf('12:00') === 'tarde', 'antes de las 12 es mañana; de las 12 en adelante, tarde');
    check(diasCerrados.defaultReason('2026-12-31') === 'Fin de año' && diasCerrados.defaultReason('2027-01-01') === 'Año Nuevo', 'nombres: 31 dic = Fin de año, 1 ene = Año Nuevo');

    console.log('\n2) La ficha de Bri trae sus días; apagada no cierra nada');
    flow.refreshScheduleFromStore();
    const fechasBri = Object.fromEntries((fichaOriginal.cierres.fechas || []).map((x) => [x.fecha, x.jornada_cerrada]));
    check(fichaOriginal.cierres.activo === true && fechasBri['2026-12-24'] === 'tarde' && fechasBri['2026-12-31'] === 'tarde'
        && fechasBri['2026-12-25'] === 'manana' && fechasBri['2027-01-01'] === 'manana',
    'la ficha trae lo que dijo Bri: 24 y 31 solo mañana; 25 y 1 solo tarde');
    check(festivos.closedAt('2026-12-24', '18:00') === 'Nochebuena' && festivos.closedAt('2026-12-24', '06:00') === ''
        && festivos.closedAt('2026-12-25', '06:00') === 'Navidad' && festivos.closedAt('2026-12-25', '18:00') === ''
        && festivos.closedAt('2026-12-31', '17:00') === 'Fin de año' && festivos.closedAt('2027-01-01', '07:00') === 'Año Nuevo'
        && festivos.closedAt('2027-01-01', '17:00') === '', 'prendida, cada día cierra la parte que dijo Bri');
    writeFicha({ ...fichaOriginal.cierres, activo: false });
    check(festivos.closedAt('2026-12-24', '17:00') === '' && festivos.closedDay(D) === '', 'apagada: ningún día queda cerrado');
    check(flow.getOfferedSlots(D).length > 0, `apagada: el ${agent.dateLabel(D)} se ofrece normal`);

    console.log('\n3) Prendida: el día cerrado no se ofrece');
    writeFicha({ activo: true, fechas: [{ fecha: D, motivo: 'Nochebuena' }, { fecha: F, motivo: 'Navidad' }] });
    check(festivos.closedDay(D) === 'Nochebuena', 'el día queda cerrado con su motivo');
    check(flow.getOfferedSlots(D).length === 0, 'no ofrece cupos');
    check(flow.getOfferedSlots(N).length > 0, `otro día normal sí (${agent.dateLabel(N)})`);
    check(!C.nextClassDays(addDays(D, -1), 1).includes(D), 'no se ofrece como día de cortesía');
    const cal = agent.describeCalendar(new Date(`${addDays(D, -3)}T09:00:00`));
    check(cal.includes(`${agent.dateLabel(D)} = ${D} (CERRADO: Nochebuena, Bri no da clase)`), 'la IA lo ve CERRADO en el calendario');
    check(/4d\. DÍAS CERRADOS/.test(agent.buildPrompt(require('./v2/businessCard').load())), 'regla 4d en el prompt: nunca ofrecerlo ni decir que se abre');

    console.log('\n4) Una clienta pide clase ese día');
    store.upsertLocalClient('573001110301@c.us', 'Clienta Uno', '573001110301', 8);
    store.upsertLocalClient('573001110302@c.us', 'Clienta Dos', '573001110302', 8);
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: D, hora: '06:00' } }];
    let r = await turn('573001110301@c.us', `quiero clase el ${agent.dateLabel(D)} a las 6`);
    check(r.startsWith(`El *${agent.dateLabel(D)}* Bri no da clase (Nochebuena)`), `le dice que ese día Bri no da clase: "${r.split('\n')[0]}"`);
    check(/cupos más cercanos/.test(r) && /¿Cuál te queda mejor\?/.test(r), 'y le ofrece los cupos más cercanos, en positivo');
    check(!/no tenemos disponibilidad|lamentablemente|no se puede/i.test(r), 'sin frases negativas');
    check(store.getActiveBookingByJid('573001110301@c.us').length === 0, 'no la agenda');
    check(ownerNotices.length === 0, 'a Bri no le llega aviso (ella ya decidió no abrir)');

    console.log('\n5) Un festivo cerrado del todo no se abre por aforo');
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: F, hora: '06:00' } }];
    r = await turn('573001110301@c.us', 'y el festivo?');
    check(r.startsWith(`El *${agent.dateLabel(F)}* Bri no da clase (Navidad)`) && !/se completa el grupo/.test(r), 'no dice "se abre si se completa el grupo"');
    check(festivos.requesters(F).length === 0 && ownerNotices.length === 0, 'no la anota ni le avisa a Bri');

    console.log('\n6) Varias fechas: agenda la normal y del día cerrado le cuenta');
    const cupo = (content, fecha) => {
        const block = content.split('CUPOS LIBRES (fecha')[1] || '';
        const line = block.split('\n').map((l) => l.match(/^- (\d{4}-\d{2}-\d{2}) \([^)]+\): (.+)$/)).find((x) => x && x[1] === fecha);
        return line ? (line[2].match(/\d{2}:\d{2}/) || [])[0] : null;
    };
    script = [(content) => ({ accion: 'agendar', respuesta: '', citas: [{ fecha: D, hora: '06:00' }, { fecha: N, hora: cupo(content, N) || '06:00' }] })];
    r = await turn('573001110302@c.us', 'esos dos días');
    check(/¡Listo! ✅ Te agendé/.test(r) && r.includes(`El *${agent.dateLabel(D)} (Nochebuena)* Bri no da clase`), `agenda la normal y del cerrado le cuenta: "${r.replace(/\n/g, ' | ')}"`);
    check(store.getActiveBookingByJid('573001110302@c.us').length === 1, 'queda una sola clase, la del día normal');

    console.log('\n7) Bri cierra un día desde su chat y le dice quién ya tenía clase');
    const slot = flow.getOfferedSlots(D2)[0];
    await flow.commitBooking('573001110301@c.us', 'Clienta Uno', '573001110301', DAY_KEYS[dow(D2)], D2, slot, false);
    script = [(content) => {
        check(/DÍAS CERRADOS \(Bri no abre, ni por aforo\): /.test(content) && content.includes(`${briLabel(D)} = ${D} (Nochebuena)`), 'la asistente de Bri ve los días cerrados');
        return { accion: 'cerrar_dia', fechas: [D2], motivo: 'Fin de año' };
    }];
    let t = await bri(`el ${Number(D2.slice(8))} no abro`);
    check(/Listo ✅ Así quedan esos días/.test(t) && t.includes(`*${briLabel(D2)}* (Fin de año): sin clase todo el día`), 'le confirma qué días quedaron cerrados');
    check(/Ojo: ya tenían clase esos días/.test(t) && t.includes('Clienta Uno'), `le dice quién ya tenía clase: "${(t.split('\n').find((l) => /Clienta Uno/.test(l)) || '').trim()}"`);
    check(festivos.closedDay(D2) === 'Fin de año' && flow.getOfferedSlots(D2).length === 0, 'el día queda cerrado');
    check(store.getActiveBookingByJid('573001110301@c.us').length === 1, 'la clase que ya tenía no se borra sola (Bri decide)');

    console.log('\n8) La noche anterior no se pide confirmación de un día cerrado');
    const avisos = [];
    const res = await reminders.checkAndSendDayBeforeReminders(null, { sessions: {} }, {
        now: () => new Date(`${addDays(D2, -1)}T19:10:00`), minDelayMs: 0, maxDelayMs: 1,
        say: async (s, jid, text) => { avisos.push({ jid, text }); }
    });
    check(avisos.length === 0 && res.cerrado === 'Fin de año', 'no le pide confirmación a la clienta');

    console.log('\n9) Bri reabre; lo que dice Bri gana sobre la ficha');
    script = [{ accion: 'abrir_dia', fechas: [D2, D] }];
    t = await bri('al final sí abro esos días');
    check(festivos.closedDay(D2) === '' && festivos.closedDay(D) === '', 'los dos días quedan abiertos (también el de la ficha)');
    check(/abierto con el horario normal/.test(t) && flow.getOfferedSlots(D).length > 0, 'le confirma y el día vuelve a ofrecerse');
    script = [{ accion: 'cerrar_dia', fechas: [D] }];
    await bri('no, mejor cierro ese día');
    check(!!festivos.closedDay(D) && flow.getOfferedSlots(D).length === 0, 'y lo puede volver a cerrar');
    script = [{ accion: 'abrir_dia', fechas: [F] }];
    t = await bri('el festivo sí');
    check(/vuelve a ser festivo; la clase se abre si se completa el grupo/.test(t) && festivos.closedDay(F) === '' && festivos.closedHoliday(F) !== '', 'un festivo reabierto vuelve a funcionar por aforo');
    script = [{ accion: 'cerrar_dia', fechas: [F] }];
    await bri('cierro el festivo del todo');
    script = [{ accion: 'abrir_festivo', fecha: F }];
    t = await bri(`el ${Number(F.slice(8))} sí abro`);
    check(festivos.closedDay(F) === '' && flow.getOfferedSlots(F).length > 0, '"el X sí abro" en un festivo cerrado del todo lo abre de verdad');
    script = [{ accion: 'cerrar_festivo', fecha: N }];
    t = await bri(`el ${Number(N.slice(8))} no abro`);
    check(festivos.closedDay(N) !== '' && /Así quedan esos días/.test(t), 'si la IA lo manda como festivo pero el día es normal, igual lo cierra');

    console.log('\n10) La propuesta del sábado deja por fuera el día cerrado');
    const split = campaign.splitClosedDays([{ fecha: N2, start: '06:00' }, { fecha: D, start: '06:00' }, { fecha: D, start: '17:00' }]);
    check(split.plan.length === 1 && split.plan[0].fecha === N2, 'propone solo la clase del día que sí abre');
    check(split.cerradas.length === 1 && split.cerradas[0].fecha === D, 'y anota el día cerrado una sola vez');
    const msg = campaign.buildWeekMessage('Clienta Uno', [{ fecha: addDays(N, 7), start: '06:00' }], [{ fecha: D, motivo: 'Nochebuena' }]);
    check(msg.includes(`El *${agent.dateLabel(D)}* (Nochebuena) Bri no da clase 🎄`) && /Responde \*sí\* o \*no\*/.test(msg), `y se lo cuenta en una línea: "${msg.split('\n').slice(-2, -1)[0]}"`);

    console.log('\n11) Media jornada: Bri abre solo la mañana o solo la tarde');
    writeFicha({ activo: true, fechas: [{ fecha: P, motivo: 'Nochebuena', jornada_cerrada: 'tarde' }, { fecha: F2, motivo: 'Año Nuevo', jornada_cerrada: 'manana' }] });
    const horasP = flow.getOfferedSlots(P).map((x) => x.start);
    check(horasP.length > 0 && horasP.every((h) => h < '12:00'), `el ${agent.dateLabel(P)} solo ofrece la mañana (${horasP.join(', ')})`);
    check(festivos.closedDay(P) === '' && festivos.closedAt(P, '17:00') === 'Nochebuena' && festivos.closedAt(P, '06:00') === '', 'la tarde queda cerrada y la mañana abierta');
    const horasF2 = flow.getOfferedSlots(F2).map((x) => x.start);
    check(festivos.closedHoliday(F2) === '' && horasF2.length > 0 && horasF2.every((h) => h >= '12:00'),
        `el festivo ${agent.dateLabel(F2)} abre la tarde con horario normal, sin aforo (${horasF2.join(', ')})`);
    const cal2 = agent.describeCalendar(new Date(`${addDays(P, -3)}T09:00:00`));
    check(cal2.includes(`${P} (CERRADO EN LA TARDE: Nochebuena; en la mañana sí hay clase normal)`), 'la IA lo ve en el calendario');
    store.upsertLocalClient('573001110303@c.us', 'Clienta Tres', '573001110303', 8);
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: P, hora: '17:00' } }];
    r = await turn('573001110303@c.us', 'esa noche a las 5');
    check(r.startsWith(`El *${agent.dateLabel(P)}* en la tarde Bri no da clase (Nochebuena)`) && /Ese día hay clase en la mañana: \*/.test(r),
        `en la tarde le ofrece la mañana de ese mismo día: "${r}"`);
    check(store.getActiveBookingByJid('573001110303@c.us').length === 0, 'no la agenda en la tarde');
    script = [{ accion: 'agendar', respuesta: '', nombre: 'Clienta Tres', cita: { fecha: P, hora: horasP[0] } }];
    r = await turn('573001110303@c.us', 'entonces en la mañana');
    check(store.getActiveBookingByJid('573001110303@c.us').length === 1, `en la mañana sí la agenda: "${r.split('\n')[0]}"`);

    console.log('\n12) Bri cierra media jornada y solo le cuenta las clases de esa parte');
    const manana = flow.getOfferedSlots(P3).find((x) => x.start < '12:00');
    const tarde = flow.getOfferedSlots(P3).find((x) => x.start >= '12:00');
    await flow.commitBooking('573001110301@c.us', 'Clienta Uno', '573001110301', DAY_KEYS[dow(P3)], P3, manana, false);
    await flow.commitBooking('573001110302@c.us', 'Clienta Dos', '573001110302', DAY_KEYS[dow(P3)], P3, tarde, false);
    script = [{ accion: 'cerrar_dia', cierres: [{ fecha: P3, jornada: 'tarde' }] }];
    t = await bri(`el ${Number(P3.slice(8))} solo doy clase en la mañana`);
    check(t.includes(`*${briLabel(P3)}*`) && /sin clase en la tarde; en la mañana sí, con el horario normal/.test(t), 'le confirma qué parte queda cerrada');
    check(/Clienta Dos/.test(t) && !/Clienta Uno/.test(t), 'le cuenta solo quién tenía clase en la tarde');
    const avisos2 = [];
    await reminders.checkAndSendDayBeforeReminders(null, { sessions: {} }, {
        now: () => new Date(`${addDays(P3, -1)}T19:10:00`), minDelayMs: 0, maxDelayMs: 1,
        say: async (s, jid, text) => { avisos2.push({ jid, text }); }
    });
    check(avisos2.length === 1 && avisos2[0].jid === '573001110301@c.us', 'la noche anterior pide confirmación solo de la clase de la mañana');
    const split2 = campaign.splitClosedDays([{ fecha: P, start: '06:00' }, { fecha: P, start: '17:00' }]);
    check(split2.plan.length === 1 && split2.cerradas.length === 1 && split2.cerradas[0].jornada === 'tarde', 'la propuesta del sábado deja la mañana y saca la tarde');
    const msg2 = campaign.buildWeekMessage('Clienta Uno', split2.plan, split2.cerradas);
    check(msg2.includes(`El *${agent.dateLabel(P)}* en la tarde (Nochebuena) Bri no da clase`), 'y le cuenta que esa tarde no hay clase');

    agent._setDeps(null);
    owner._setDeps(null);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
