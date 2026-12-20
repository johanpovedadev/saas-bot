'use strict';

/**
 * Pruebas: el agente de Bri entiende las fechas (20 dic 2026) — IA SIMULADA, base temporal.
 * Nunca gasta tokens ni toca data/pilates.db. Correr: node test_bri_fechas_pasadas.js
 *
 * Qué pasó: una persona escribió "Agendar clase para viernes 19 de dic a las 6 am". El 19 de dic de 2026 es SÁBADO y
 * ya había pasado. La IA no tenía un calendario para leer la fecha, lo tomó como "no sé" y a Bri le llegó el aviso
 * "Esta pregunta te la dejo a ti". Ahora:
 *  - La IA recibe el CALENDARIO (día de la semana de cada fecha, qué ya pasó) y la regla 4b: pedir una clase nunca es
 *    "no_sabe"; si el día y el número no coinciden, pregunta cuál; si ya pasó, lo dice y ofrece el más cercano.
 *  - Si la IA trae una cita, el programa la resuelve con la agenda real (aunque la IA haya dicho "no_sabe").
 *  - Si la fecha ya pasó (Johan: "son errores del humano"), el programa le dice con cariño que cree que se refiere al
 *    próximo día con ese nombre y le ofrece sus cupos, sin molestar a Bri. Solo si insiste en la fecha pasada, pasa a Bri.
 *  - Lo demás sigue igual (agendar en un cupo real, preguntas fuera de la ficha van a Bri).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-fechas-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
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

const PHASE = require('./utils/phases');
const store = require('./services/pilatesStore');
const agent = require('./handlers/flows/pilates.agent');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

const chats = {};
const owner = [];
const unanswered = [];
let script = [];
const prompts = [];
const systems = [];

agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
    markWaiting: () => {},
    recordUnanswered: (jid, text) => { unanswered.push(text); },
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [],
    model: async (system, content) => {
        systems.push(system);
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

function cuposDe(content) {
    const block = content.split('CUPOS LIBRES (fecha')[1] || '';
    const out = [];
    for (const line of block.split('\n')) {
        const m = line.match(/^- (\d{4}-\d{2}-\d{2}) \(([^)]+)\): (.+)$/);
        if (m) out.push({ fecha: m[1], etiqueta: m[2], horas: (m[3].match(/\d{2}:\d{2}/g) || []) });
    }
    return out;
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

(async () => {
    console.log('\n📅 Bri: el agente entiende las fechas (IA simulada)\n');

    console.log('1) El calendario que ve la IA (domingo 20 dic 2026)');
    const cal = agent.describeCalendar(new Date(2026, 11, 20, 9, 30));
    check(cal.includes('sábado 19 dic = 2026-12-19 (ayer, ya pasó)'), 'el 19 de dic sale como sábado y que ya pasó');
    check(cal.includes('viernes 18 dic = 2026-12-18 (ya pasó)'), 'el viernes fue el 18 y ya pasó');
    check(cal.includes('domingo 20 dic = 2026-12-20 (HOY)') && cal.includes('lunes 21 dic = 2026-12-21 (mañana)'), 'marca hoy y mañana');
    check(cal.includes('viernes 25 dic = 2026-12-25'), 'y los días que vienen');

    console.log('\n2) La regla que recibe la IA');
    const sys = agent.buildPrompt(require('./v2/businessCard').load());
    check(/4b\. FECHAS/.test(sys) && /CALENDARIO/.test(sys), 'regla 4b: leer las fechas con el calendario');
    check(/NUNCA es "no_sabe"/.test(sys), 'pedir una clase nunca es "no_sabe"');
    check(/no coinciden/.test(sys) && /ya pasó/.test(sys), 'si el día y el número no coinciden pregunta; si ya pasó lo dice');

    // Clienta con paquete (a ella sí la atiende la IA).
    const clienta = '573001110099@c.us';
    store.upsertLocalClient(clienta, 'Paola Díaz', '573001110099', 8);
    const s = {};
    const hoy = new Date();
    // El último día de clase que ya pasó (lunes a viernes), igual que el "viernes 19" de la persona real.
    let pasado = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 1);
    while (![1, 2, 3, 4, 5].includes(pasado.getDay())) pasado = new Date(pasado.getFullYear(), pasado.getMonth(), pasado.getDate() - 1);
    const fechaPasada = iso(pasado);
    const etiquetaPasada = agent.dateLabel(fechaPasada);

    console.log(`\n3) Pide una clase de un día que ya pasó (${etiquetaPasada} a las 6 a. m.) y la IA dice "no_sabe"`);
    let visto = '';
    script = [(content) => { visto = content; return { accion: 'no_sabe', respuesta: 'Déjame confirmarlo con Bri 🙏', cita: { fecha: fechaPasada, hora: '06:00' } }; }];
    owner.length = 0;
    let r = await turn(clienta, `Agendar clase para ${etiquetaPasada} a las 6 am`, s);
    check(/CALENDARIO \(día de la semana/.test(visto) && visto.includes(`${etiquetaPasada} = ${fechaPasada}`), 'la IA recibió el calendario con ese día');
    check(r.reply.includes(`*${etiquetaPasada}* ya pasó`), `le dice con cariño que ese día ya pasó: "${r.reply.split('\n')[0]}"`);
    const cupos = cuposDe(visto);
    const mismoDia = cupos.find((c) => new Date(`${c.fecha}T12:00:00`).getDay() === pasado.getDay() && c.horas.includes('06:00'));
    if (mismoDia) check(r.reply.includes(`Creo que te refieres a este *${mismoDia.etiqueta}*: tengo cupo a las *6:00 a. m.*, ¿te lo aparto?`), `le dice que cree que es el próximo (${mismoDia.etiqueta}) y le ofrece la misma hora`);
    else check(/Creo que te refieres a este|cupos más cercanos/.test(r.reply), 'le ofrece el próximo día con ese nombre o los más cercanos');
    check(owner.length === 0 && unanswered.length === 0, 'a Bri no le llega "Esta pregunta te la dejo a ti"');
    check(s.phase !== PHASE.WAITING_HUMAN, 'el chat sigue con la asistente (no queda esperando a Bri)');
    check(store.getActiveBookingByJid(clienta).length === 0, 'no agenda nada en un día que ya pasó');

    console.log('\n4) Si insiste en la fecha que ya pasó, ahí sí pasa a Bri');
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: fechaPasada, hora: '06:00' } }];
    r = await turn(clienta, `no, para el ${etiquetaPasada} a las 6`, s);
    check(/le paso tu mensaje a \*Bri\*/i.test(r.reply) && s.phase === PHASE.WAITING_HUMAN, 'le dice que le pasa el mensaje a Bri');
    check(owner.some((t) => /Insiste en una clase de un día que ya pasó/.test(t)), 'Bri sabe por qué le llega');
    check(unanswered.length === 0, 'no queda como "pregunta sin respuesta"');

    console.log('\n4b) Otra persona: la IA dice "agendar" con la fecha pasada (primera vez, sin Bri)');
    const otra = '573001110098@c.us';
    store.upsertLocalClient(otra, 'Luisa Mora', '573001110098', 8);
    const s2 = {};
    owner.length = 0;
    script = [{ accion: 'agendar', respuesta: '', cita: { fecha: fechaPasada, hora: '06:00' } }];
    r = await turn(otra, `para el ${etiquetaPasada} a las 6`, s2);
    check(r.reply.includes('ya pasó') && owner.length === 0, 'responde que ya pasó y ofrece el próximo, sin pasar a Bri');

    console.log('\n5) Día y número que no coinciden ("viernes 19", que fue sábado): la IA ofrece el próximo viernes');
    script = [{ accion: 'responder', respuesta: 'El *sábado 19* ya pasó 😊 Este *viernes 25* es festivo (Navidad), ¿te aparto el *lunes 21* a las *6:00 a. m.*?' }];
    r = await turn(otra, 'Agendar clase para viernes 19 de dic a las 6 am', s2);
    check(/sábado 19/.test(r.reply) && /viernes 25/.test(r.reply) && /lunes 21/.test(r.reply), `la respuesta llega tal cual (las fechas del calendario cuentan como datos reales): "${r.reply}"`);
    check(owner.length === 0 && unanswered.length === 0, 'sin aviso a Bri');

    console.log('\n6) Lo de siempre sigue igual');
    const futuro = cuposDe(prompts[prompts.length - 1]).find((c) => c.horas.includes('07:00'));
    script = [{ accion: 'no_sabe', respuesta: 'Déjame ver', cita: { fecha: futuro.fecha, hora: '07:00' } }];
    r = await turn(otra, `quiero el ${futuro.etiqueta} a las 7`, s2);
    check(store.getActiveBookingByJid(otra).length === 1, `un cupo real se agenda aunque la IA haya dicho "no_sabe" (${futuro.etiqueta} 7:00)`);
    check(/Luisa/.test(r.reply) && !s2.fechaPasada, 'y le confirma (lo de la fecha pasada queda atrás)');
    script = [{ accion: 'no_sabe', respuesta: 'Déjame confirmarlo con Bri y ya te cuento 🙏', pregunta_sin_respuesta: '¿tienen parqueadero?' }];
    r = await turn(otra, '¿tienen parqueadero?', s2);
    check(unanswered.length === 1 && owner.some((t) => /Esta pregunta te la dejo a ti/.test(t)), 'una pregunta que no está en la ficha sí le llega a Bri');

    agent._setDeps(null);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
