'use strict';

/**
 * Pruebas: las clientas de Bri sí pueden confirmar su clase de mañana (21 dic 2026) — IA SIMULADA, base temporal,
 * nombres de mentira. No toca data/ ni le escribe a nadie real. Correr: node test_bri_confirmaciones.js
 *
 * Johan: "los alumnos de Bri Pilates no están confirmando las clases… ¿será que está muy robótico, estresante?".
 * Lo que se encontró en el código:
 *  1. La pregunta de la noche quedaba SOLO en la memoria del chat al que se le mandó. Si la clienta contesta desde su
 *     otro identificador de WhatsApp (@lid en vez de su número, como Andrea el 18 dic) o el bot se reinicia antes de
 *     que conteste (cada actualización lo reinicia), su "sí" llegaba sin contexto y no quedaba como confirmación.
 *  2. Cualquier respuesta que no fuera sí/no (una pregunta, un comentario) recibía de vuelta "¿Me confirmas con un sí…?",
 *     en vez de contestarle: eso sí se siente robótico.
 *  3. El mensaje era formal ("Paso para confirmar tu asistencia… Envíame un sí… o un no…").
 * Qué se prueba ahora:
 *  - Mensaje más cálido y corto, con el estudio, la hora y "con un sí o un 👍 basta"; felicita en clases redondas.
 *  - La pregunta se reconstruye desde la base (clase de mañana avisada y sin confirmar): sirve desde cualquier
 *    identificador y después de un reinicio.
 *  - Respuestas libres ("ahí estaré") las entiende la IA; si pregunta otra cosa, se le contesta y la confirmación
 *    sigue abierta.
 *  - Sin aviso de la noche, un "sí" no se toma como confirmación.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-confirmaciones-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(tmp, 'pilates_clientas.json'));
fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Prueba'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(tmp, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;

const store = require('./services/pilatesStore');
const reminders = require('./services/pilatesDayBeforeReminders');
const { cargar } = require('./scripts/cargar_clientas');
const agent = require('./handlers/flows/pilates.agent');

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

const CLASE = '2030-01-08';                       // martes
let ahora = new Date('2030-01-07T19:15:00');      // la noche anterior
const chats = {};
const owner = [];
let script = [];
let aiCalls = 0;
agent._setDeps({
    say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
    history: (jid) => (chats[jid] || []).slice(0, -1),
    notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
    markWaiting: () => {}, recordUnanswered: () => {},
    memory: { recordTurn: () => {}, describeCustomer: () => '' },
    audit: () => [], knownContact: async () => false,
    now: () => new Date(ahora),
    offeredSlots: () => [{ start: '07:00', end: '08:00', label: '7:00 am', free: 4 }],
    isWithinCutoff: (when) => (new Date(when) - ahora) < 2 * 3600e3,
    model: async () => { aiCalls++; const s = script.shift(); if (!s) throw new Error('sin respuesta simulada'); return JSON.stringify(s); }
});

async function turn(jid, text, session) {
    (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
    const before = chats[jid].filter((m) => m.fromMe).length;
    await agent.processMessage(null, jid, text, session, {});
    return chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
}

function reserva(id, jid, nombre, fecha, hora) {
    const s = store.findOrCreateSession('martes', fecha, hora, `${String(Number(hora.slice(0, 2)) + 1).padStart(2, '0')}:00`);
    store.incrementSessionCount(s.id);
    store.saveBooking({ id, jid, name: nombre, day: 'Martes', timeLabel: hora, sessionId: s.id, status: 'confirmada' });
    return s;
}
const confirmada = (id) => store.getBookingById(id).attendance_confirmed === 1;

(async () => {
    console.log('\n✅ Confirmar la clase de mañana (IA simulada)\n');
    // Clienta Uno: escribe desde su código interno (@lid); su clase quedó guardada con su NÚMERO.
    const LID = '90000000000501@lid';
    const NUM = '573009990501@c.us';
    cargar([{ jid: LID, nombre: 'Clienta Uno', telefono: '573009990501', clases: 12, ya_tomadas: 2 }]);
    reserva('c_uno', NUM, 'Clienta Uno', CLASE, '06:00');
    // Clienta Dos: va por su clase número 10 (9 ya tomadas).
    const DOS = '573009990502@c.us';
    store.upsertLocalClient(DOS, 'Clienta Dos', '573009990502', 12);
    for (let i = 0; i < 9; i++) reserva(`d_${i}`, DOS, 'Clienta Dos', `2029-12-${String(10 + i).padStart(2, '0')}`, '07:00');
    reserva('c_dos', DOS, 'Clienta Dos', CLASE, '07:00');
    // Clienta Tres: escribe "ahí estaré" después de un reinicio.
    const TRES = '573009990503@c.us';
    store.upsertLocalClient(TRES, 'Clienta Tres', '573009990503', 8);
    reserva('c_tres', TRES, 'Clienta Tres', CLASE, '07:00');

    console.log('1) El mensaje de la noche');
    const ctx = { sessions: {} };
    const avisos = [];
    await reminders.checkAndSendDayBeforeReminders(null, ctx, { now: () => new Date(ahora), minDelayMs: 0, maxDelayMs: 1, say: async (s, jid, text) => { avisos.push({ jid, text }); } });
    const a1 = (avisos.find((a) => a.jid === NUM) || {}).text || '';
    console.log(a1.split('\n').map((l) => `      ${l}`).join('\n'));
    check(/Clienta/.test(a1) && /Bri Pilates/.test(a1) && /\*6:00 a\. m\.\*/.test(a1), 'con su nombre, el estudio y la hora');
    check(/Escríbeme un \*sí\* o un 👍 y listo/.test(a1) && /la movemos/.test(a1), 'confirmar es fácil: un sí o un 👍; si no puede, se mueve');
    check(!/Paso para confirmar|Envíame/.test(a1), 'sin frases de formulario');
    const a2 = (avisos.find((a) => a.jid === DOS) || {}).text || '';
    check(/clase número 10/.test(a2), `felicita en las clases redondas: "${(a2.match(/[^\n]*número 10[^\n]*/) || [''])[0]}"`);
    check(!/número/.test(a1), 'en las demás no (no se vuelve repetitivo)');

    console.log('\n2) Contesta desde su otro identificador (@lid)');
    let r = await turn(LID, 'Sí', {});
    check(/Te espero mañana/.test(r) && confirmada('c_uno'), `queda confirmada: "${r}"`);

    console.log('\n3) El bot se reinició antes de que contestara');
    const sTres = {}; // sesión nueva, sin la pregunta en memoria
    script = [{ accion: 'responder', respuesta: '¡Genial!', si_no: 'si' }];
    r = await turn(TRES, 'ahí estaré 🙌', sTres);
    check(confirmada('c_tres') && /Te espero mañana/.test(r), `"ahí estaré" lo entiende la IA como sí: "${r}"`);

    console.log('\n4) Pregunta otra cosa antes de confirmar');
    script = [{ accion: 'responder', respuesta: 'La clase es por Meet; el enlace te llega unos minutos antes 😊' }];
    r = await turn(DOS, '¿la clase es por meet?', {});
    check(/por Meet/.test(r) && !/Me confirmas/.test(r), `le contesta su pregunta, sin repetirle la de confirmar: "${r}"`);
    check(!confirmada('c_dos'), 'la confirmación sigue abierta');
    r = await turn(DOS, 'si señora', {});
    check(confirmada('c_dos') && /Te espero mañana/.test(r), 'y luego confirma');

    console.log('\n5) Sin aviso de la noche, un "sí" no es confirmación');
    const CUATRO = '573009990504@c.us';
    store.upsertLocalClient(CUATRO, 'Clienta Cuatro', '573009990504', 8);
    reserva('c_cuatro', CUATRO, 'Clienta Cuatro', '2030-01-10', '07:00'); // el jueves: aún no se le avisa
    script = [{ accion: 'responder', respuesta: '¡Hola! ¿En qué te ayudo? 😊' }];
    r = await turn(CUATRO, 'si', {});
    check(!confirmada('c_cuatro'), 'no la marca como confirmada');

    console.log('\n6) Después de la clase ya no pregunta');
    ahora = new Date('2030-01-08T09:00:00');
    const CINCO = '573009990505@c.us';
    script = [{ accion: 'responder', respuesta: 'Con gusto 😊' }];
    r = await turn(NUM, 'gracias', {});
    check(!/Me confirmas/.test(r), 'la pregunta vence a la hora de la clase');

    agent._setDeps(null);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* limpieza */ }
    console.log(`\n${failed ? '❌' : '✅'} ${passed} pasaron, ${failed} fallaron\n`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
