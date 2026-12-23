'use strict';

/**
 * Pruebas: cuando se acaba el paquete de una clienta (20 dic 2026) — IA SIMULADA, base temporal, nombres de mentira.
 * Nunca gasta tokens, no toca data/ ni le escribe a nadie real. Correr: node test_bri_renovacion_paquete.js
 *
 * Johan: "que le llegue mensaje a ella… enséñame cómo hacemos para el tema del cobro… para que le enseñe directamente al
 * bot… toda esta información la podemos utilizar para el siguiente bot". Qué se prueba:
 *  - La última clase del paquete: "Llevas 4 de 4 clases de tu paquete" (antes decía "este mes") y "completas tu paquete";
 *    a Bri le llega el aviso con las 4 preguntas para enseñar la renovación.
 *  - Sin enseñanza aún: si pide otra, pasa a Bri como antes, con las preguntas.
 *  - Bri contesta en su chat y su asistente lo guarda (ensenar_renovacion).
 *  - Con enseñanza: la asistente le dice a la clienta cómo renovar con las palabras de Bri y le pide el comprobante; a
 *    Bri le llega "quiere renovar"; no agenda y no confirma ningún pago.
 *  - Bri: "X pagó, renuévale 4 clases" (renovar_paquete): el conteo vuelve a empezar y a la clienta le llega el aviso.
 *  - Clienta de cupo por mes: sigue diciendo "este mes" y no entra a renovación.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-renovacion-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.MUTED_STORE_PATH = path.join(tmp, 'muted_chats.json');
process.env.BUSINESS_KEY = 'pilates_clientas';
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Bre-B (llave de prueba): @PRUEBA123'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.PILATES_OWNER_AGENT;
delete process.env.RENEWAL_STORE_PATH;

const store = require('./services/pilatesStore');
const renewal = require('./services/renewalPolicy');
const roster = require('./services/pilatesRoster');
const { cargar } = require('./scripts/cargar_clientas');
const agent = require('./handlers/flows/pilates.agent');
const owner = require('./handlers/flows/pilates.owner.agent');
const PHASE = require('./utils/phases');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

const chats = {};
const notices = [];   // avisos a Bri desde el chat de clientas
const toBri = [];     // lo que le contesta su asistente
const toClients = []; // lo que la asistente de Bri le manda a una clienta
let script = [];
const prompts = [];
const model = async (system, content) => {
    prompts.push(content);
    const step = script.shift();
    if (!step) throw new Error('la IA simulada no tenía respuesta preparada');
    return JSON.stringify(typeof step === 'function' ? step(content) : step);
};
const BRI = '573000001207@c.us';
agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { notices.push(text); return 1; },
    markWaiting: () => {}, recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [], knownContact: async () => false,
    model
});
owner._setDeps({
    say: async (sock, jid, text) => { (jid === BRI ? toBri : toClients).push({ jid, text }); },
    model, ownerJids: () => [BRI], aiEnabled: () => null, audit: () => {}, history: () => []
});

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = chats[jid].filter((m) => m.fromMe).length;
    await agent.processMessage(null, jid, text, session, {});
    return chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
}
async function bri(text) {
    const before = toBri.length;
    await owner.processMessage(null, BRI, text, {}, {});
    return toBri.slice(before).map((m) => m.text).join('\n');
}
function cupos(content) {
    const block = content.split('CUPOS LIBRES (fecha')[1] || '';
    return block.split('\n').map((l) => l.match(/^- (\d{4}-\d{2}-\d{2}) \([^)]+\): (.+)$/)).filter(Boolean).map((m) => ({ fecha: m[1], horas: m[2].match(/\d{2}:\d{2}/g) || [] }));
}
// La IA simulada agenda el primer cupo libre que ve (a la hora que tenga), saltando días ya usados.
const usados = new Set();
const agendaPrimerCupo = (content) => {
    const c = cupos(content).find((x) => !usados.has(x.fecha) && x.horas.length);
    usados.add(c.fecha);
    return { accion: 'agendar', respuesta: 'Va', cita: { fecha: c.fecha, hora: c.horas[0] } };
};

(async () => {
    console.log('\n🔁 Paquete que se acaba: Bri enseña cómo renueva y el bot lo repite (IA simulada)\n');
    const UNO = '573009990001@c.us';
    const DOS = '573009990002@c.us';
    const MES = '573009990003@c.us';
    cargar([
        { jid: UNO, nombre: 'Clienta Uno', telefono: '573009990001', clases: 4, ya_tomadas: 3 },
        { jid: DOS, nombre: 'Clienta Dos', telefono: '573009990002', clases: 4, ya_tomadas: 4 }
    ]);
    store.upsertLocalClient(MES, 'Clienta Mes', '573009990003', 8); // cupo por mes (sin paquete)

    console.log('1) Última clase del paquete');
    const s1 = {};
    script = [agendaPrimerCupo];
    let r = await turn(UNO, 'quiero una clase', s1);
    check(/Llevas \*4 de 4\* clases de tu paquete/.test(r) && !/este mes/.test(r), `dice "de tu paquete", no "este mes": "${(r.match(/Llevas[^\n]*/) || [''])[0]}"`);
    check(/Con esta completas tu paquete/.test(r), 'le cuenta que con esta completa su paquete');
    check(notices.some((t) => /Clienta Uno completó su paquete\* de 4 clases/.test(t) && /cuéntame aquí cómo renuevas/.test(t) && /¿Cuánto vale renovar/.test(t)), 'a Bri le llega el aviso con las preguntas para enseñar la renovación');
    check(renewal.wasAsked(), 'queda anotado que ya se le preguntó');

    console.log('\n2) Sin enseñanza todavía: pide otra clase');
    const s2 = {};
    notices.length = 0;
    script = [agendaPrimerCupo];
    r = await turn(DOS, 'me agendas otra?', s2);
    check(/Ya tomaste tus \*4 clases\* de tu paquete/.test(r) && /renovarlo/.test(r), `le dice que Bri le confirma la renovación: "${r.split('\n')[0]}"`);
    check(s2.phase === PHASE.WAITING_HUMAN && notices.some((t) => /Ya usó sus 4 clases del paquete/.test(t) && /cómo renuevas/.test(t)), 'pasa a Bri, con las preguntas');
    check(store.getActiveBookingByJid(DOS).length === 0, 'no agenda por encima del paquete');

    console.log('\n3) Bri le enseña a su asistente');
    const ENSE = 'Renovar tus 4 clases vale $200.000. Me pagas por Bre-B a la llave @PRUEBA123 antes de tu próxima clase.';
    script = [(content) => {
        check(/CÓMO RENUEVAS UN PAQUETE: aún no me lo has enseñado; te pregunté/.test(content), 'su asistente sabe que le preguntó y espera su respuesta');
        return { accion: 'ensenar_renovacion', texto: ENSE };
    }];
    let t = await bri('Vale 200 mil las 4, me pagan por Bre-B antes de la clase');
    check(/Aprendí cómo renuevas/.test(t) && t.includes(ENSE), `le confirma lo que aprendió: "${t.split('\n')[0]}"`);
    check(renewal.text() === ENSE && !renewal.wasAsked(), 'queda guardado con sus palabras');

    console.log('\n4) Con enseñanza: otra clienta sin paquete pide clase');
    const s3 = {};
    notices.length = 0;
    script = [(content) => {
        check(content.includes('CÓMO RENOVAR EL PAQUETE (palabras de Bri') && content.includes(ENSE), 'la IA también lo ve, por si pregunta cómo renovar');
        return agendaPrimerCupo(content);
    }];
    r = await turn(DOS, 'quiero otra clase porfa', s3);
    check(r.includes(ENSE) && /mándame la foto del comprobante y \*Bri\* te confirma/.test(r), 'le dice cómo renovar con las palabras de Bri y le pide el comprobante');
    check(!/confirm[eé] tu pago|pago confirmado/i.test(r), 'el bot no confirma ningún pago');
    check(notices.some((t) => /Clienta Dos quiere renovar su paquete\* de 4 clases/.test(t) && /"Clienta pagó, renuévale 4 clases"/.test(t)), 'a Bri le llega "quiere renovar" y cómo renovarla');
    check(s3.phase !== PHASE.WAITING_HUMAN && store.getActiveBookingByJid(DOS).length === 0, 'el chat sigue con la asistente y no agenda');

    console.log('\n5) Bri confirma el pago y renueva');
    script = [{ accion: 'renovar_paquete', clienta: 'Clienta Dos', clases: 4 }];
    t = await bri('Clienta Dos pagó, renuévale 4 clases');
    check(/Renové a Clienta Dos: 4 clases desde hoy\. Ya le avisé\./.test(t), `a Bri: "${t}"`);
    check(toClients.some((m) => m.jid === DOS && /renovó tu paquete: tienes \*4 clases\* nuevas/.test(m.text)), 'a la clienta le llega el aviso');
    const credit = await roster.getClientCredit(DOS);
    check(credit && credit.remaining === 4 && credit.paquete, `el conteo vuelve a empezar: le quedan ${credit && credit.remaining}`);
    script = [agendaPrimerCupo];
    r = await turn(DOS, 'listo, agéndame', {});
    check(/Llevas \*1 de 4\* clases de tu paquete/.test(r) && store.getActiveBookingByJid(DOS).length === 1, 'ya puede agendar: 1 de 4');

    console.log('\n6) Clienta de cupo por mes: igual que antes');
    script = [agendaPrimerCupo];
    r = await turn(MES, 'una clase porfa', {});
    check(/Llevas \*1 de 8\* clases este mes/.test(r) && !/paquete/.test(r), 'sigue diciendo "este mes"');

    console.log('\n7) Sin datos sensibles');
    const todo = JSON.stringify(notices);
    check(!/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(todo), 'ningún aviso trae números de cuenta o tarjeta');

    agent._setDeps(null);
    owner._setDeps(null);
    renewal._reset();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best-effort */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
