'use strict';

/**
 * Pruebas: festivos de Colombia en el bot de Bri (20 dic 2026) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_bri_festivos.js
 *
 * Johan: "tenemos que enseñarles los festivos de Colombia… normalmente Bri no trabaja ese día; si hay varias personas,
 * habilita ese día". Qué se prueba:
 *  - Los festivos se calculan sin internet (Ley Emiliani + Pascua): los 18 de 2026 y los de 2027, iguales al oficial.
 *  - En un festivo no hay cupos ni se ofrece de cortesía, salvo que Bri lo abra. PILATES_FESTIVOS=0 lo apaga.
 *  - Si alguien pide clase un festivo, se le dice con cariño, se le ofrece otro día y a Bri le llega el aviso con
 *    cuántas personas (y quiénes) lo han pedido. El chat sigue con la asistente.
 *  - Bri abre o cierra un festivo desde su chat ("el 25 sí abro").
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-festivos-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.MUTED_STORE_PATH = path.join(tmp, 'muted_chats.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
// Sin los cierres de temporada de la ficha real (23 dic 2026): esta prueba no es de días cerrados (eso lo prueba
// test_bri_dias_cerrados.js) y no debe cambiar según la fecha en que se corra.
fs.writeFileSync(path.join(tmp, 'pilates_clientas.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), 'utf8')), cierres: undefined }));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Bre-B (llave de prueba): @PRUEBA123'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.PILATES_OWNER_AGENT;
delete process.env.PILATES_FESTIVOS;

const festivosCo = require('./services/festivosColombia');
const festivos = require('./services/pilatesFestivos');
const store = require('./services/pilatesStore');
const flow = require('./handlers/flows/pilates_clientas.flow')._internal;
const C = require('./handlers/flows/pilates.closedFlows');
const agent = require('./handlers/flows/pilates.agent');
const owner = require('./handlers/flows/pilates.owner.agent');
const PHASE = require('./utils/phases');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };

// El próximo festivo que cae lunes, miércoles o viernes (días con clase de mañana), a partir de mañana.
function nextClassHoliday() {
    let f = addDays(iso(new Date()), 1);
    for (let i = 0; i < 800; i++, f = addDays(f, 1)) {
        if (festivosCo.isHoliday(f) && [1, 3, 5].includes(new Date(`${f}T12:00:00`).getDay())) return f;
    }
    return null;
}

const sent = [];
const ownerNotices = [];
let script = [];
const prompts = [];
const chats = {};

agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { ownerNotices.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    model: async (system, content) => {
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        return JSON.stringify(typeof step === 'function' ? step(content) : step);
    }
});
const BRI = '573000001207@c.us';
owner._setDeps({
    say: async (sock, jid, text) => { sent.push({ jid, text }); },
    model: async (system, content) => {
        prompts.push(content);
        const step = script.shift();
        if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
        return JSON.stringify(typeof step === 'function' ? step(content) : step);
    },
    ownerJids: () => [BRI],
    aiEnabled: () => null,
    audit: () => {},
    history: () => []
});

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = chats[jid].filter((m) => m.fromMe).length;
    const handled = await agent.processMessage(null, jid, text, session, {});
    return { handled, reply: chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n') };
}
async function bri(text) {
    const before = sent.length;
    await owner.processMessage(null, BRI, text, {}, {});
    return sent.slice(before).map((m) => m.text).join('\n');
}

(async () => {
    console.log('\n🇨🇴 Festivos de Colombia en el bot de Bri (IA simulada)\n');

    console.log('1) Se calculan sin internet');
    const oficial2026 = ['2026-01-01', '2026-01-12', '2026-03-23', '2026-04-02', '2026-04-03', '2026-05-01', '2026-05-18', '2026-06-08',
        '2026-06-15', '2026-06-29', '2026-07-20', '2026-08-07', '2026-08-17', '2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25'];
    const calc2026 = [...festivosCo.holidaysOfYear(2026).keys()].sort();
    check(JSON.stringify(calc2026) === JSON.stringify(oficial2026), `los 18 festivos de 2026 son los oficiales`);
    const oficial2027 = ['2027-01-01', '2027-01-11', '2027-03-22', '2027-03-25', '2027-03-26', '2027-05-01', '2027-05-10', '2027-05-31',
        '2027-06-07', '2027-07-05', '2027-07-20', '2027-08-07', '2027-08-16', '2027-10-18', '2027-11-01', '2027-11-15', '2027-12-08', '2027-12-25'];
    check(JSON.stringify([...festivosCo.holidaysOfYear(2027).keys()].sort()) === JSON.stringify(oficial2027), 'y los de 2027 (Reyes el lunes 11, Día de la Raza el lunes 18 oct)');
    check(festivosCo.holidayName('2026-12-25') === 'Navidad' && festivosCo.holidayName('2026-12-21') === '', 'el 25 dic es Navidad; el 21 es día normal');

    const F = nextClassHoliday();
    const etiqueta = agent.dateLabel(F);
    const nombre = festivosCo.holidayName(F);
    console.log(`\n2) En festivo no hay cupos, salvo que Bri lo abra (prueba con ${etiqueta}, ${nombre})`);
    flow.refreshScheduleFromStore();
    check(flow.getOfferedSlots(F).length === 0, 'el festivo no ofrece cupos');
    const normal = (() => { let f = addDays(F, 7); while (festivosCo.isHoliday(f)) f = addDays(f, 7); return f; })();
    check(flow.getOfferedSlots(normal).length > 0, `el mismo día de la semana siguiente sí (${agent.dateLabel(normal)})`);
    process.env.PILATES_FESTIVOS = '0';
    check(flow.getOfferedSlots(F).length > 0, 'con PILATES_FESTIVOS=0 vuelve a ser día normal');
    delete process.env.PILATES_FESTIVOS;
    const antes = addDays(F, -1);
    check(!C.nextClassDays(antes, 1).includes(F), 'no se ofrece como día de cortesía');

    console.log('\n3) La IA lo ve en el calendario y tiene la regla');
    const cal = agent.describeCalendar(new Date('2026-12-20T09:00:00'));
    check(cal.includes('viernes 25 dic = 2026-12-25 (FESTIVO: Navidad, normalmente no hay clase)'), 'el calendario marca el 25 dic como festivo');
    check(/4c\. FESTIVOS/.test(agent.buildPrompt(require('./v2/businessCard').load())), 'regla 4c: nunca ofrecerlo como día normal');

    console.log('\n4) Una clienta pide clase el festivo');
    store.upsertLocalClient('573001110201@c.us', 'Clienta Uno', '573001110201', 8);
    store.upsertLocalClient('573001110202@c.us', 'Clienta Dos', '573001110202', 8);
    const sA = {};
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: F, hora: '06:00' } }];
    let r = await turn('573001110201@c.us', `quiero clase el ${etiqueta} a las 6`, sA);
    check(r.reply.includes(`El *${etiqueta}* es festivo (${nombre})`) && /la clase se abre si se completa el grupo/.test(r.reply) && /ya te anoté/.test(r.reply), `le dice con cariño que es festivo y se abre por aforo: "${r.reply.split('\n')[0]}"`);
    check(store.getActiveBookingByJid('573001110201@c.us').length === 0, 'no la agenda en el festivo');
    check(sA.phase !== PHASE.WAITING_HUMAN, 'el chat sigue con la asistente');
    check(ownerNotices.some((t) => /Piden clase en festivo/.test(t) && /Van \*1 de 6\* para completar el grupo: Clienta Uno/.test(t)), 'a Bri le llega el aviso: 1 de 6 (aforo)');
    check(ownerNotices.some((t) => new RegExp(`"el ${Number(F.slice(8))} sí abro"`).test(t)), 'y cómo abrirlo desde su chat');
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: F, hora: '06:00' } }];
    await turn('573001110201@c.us', 'porfa ese día', sA);
    check(festivos.requesters(F).length === 1, 'si la misma persona insiste, no se cuenta dos veces');
    ownerNotices.length = 0;
    // Un cupo real de la lista que ve la IA (a las 6 a. m.), para la fecha normal.
    const cupo = (content) => {
        const block = content.split('CUPOS LIBRES (fecha')[1] || '';
        const m = block.split('\n').map((l) => l.match(/^- (\d{4}-\d{2}-\d{2}) \([^)]+\): (.+)$/)).find((x) => x && x[2].includes('06:00'));
        return m ? m[1] : null;
    };
    script = [(content) => ({ accion: 'agendar', respuesta: '', citas: [{ fecha: F, hora: '06:00' }, { fecha: cupo(content), hora: '06:00' }] })];
    r = await turn('573001110202@c.us', 'el festivo y la otra semana a las 6', {});
    check(ownerNotices.some((t) => /Van \*2 de 6\* para completar el grupo: Clienta Uno, Clienta Dos/.test(t)), 'con la segunda persona, Bri ve que van 2 de 6 y quiénes');
    check(r.reply.includes('es festivo') && store.getActiveBookingByJid('573001110202@c.us').length === 1, 'en varias fechas agenda la normal y del festivo le pregunta a Bri');

    console.log('\n5) Bri lo abre o lo cierra desde su chat');
    script = [(content) => {
        check(content.includes(`${F} (${nombre}, cerrado, lo pidieron: Clienta Uno, Clienta Dos)`), 'la asistente de Bri ve el festivo y quién lo pidió');
        return { accion: 'abrir_festivo', fecha: F };
    }];
    let t = await bri(`el ${Number(F.slice(8))} sí abro`);
    check(/Abrí el/.test(t) && /Ya les avisé a las que se anotaron: Clienta Uno, Clienta Dos/.test(t), `le confirma a Bri y les avisa a las anotadas: "${t.split('\n').slice(-2).join(' | ')}"`);
    check(/Buenas noticias, Clienta! 🎉 Se completó el grupo/.test(t), 'a las anotadas les llega que se abrió la clase');
    check(flow.getOfferedSlots(F).length > 0 && festivos.closedHoliday(F) === '', 'el festivo ya ofrece cupos');
    script = [{ accion: 'cerrar_festivo', fecha: F }];
    t = await bri('mejor no abro ese festivo');
    check(/queda cerrado/.test(t) && flow.getOfferedSlots(F).length === 0, 'y lo puede volver a cerrar');
    script = [{ accion: 'abrir_festivo', fecha: normal }];
    t = await bri('abre ese día');
    check(/no es festivo/.test(t), 'si el día no es festivo, se lo dice');

    agent._setDeps(null);
    owner._setDeps(null);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
