'use strict';

/**
 * Parte del día de Jarvis (20 dic 2026): "Bri Pilates (agente): 0 chats en 24 h" aunque el bot sí atendía.
 * IA SIMULADA y archivos en una carpeta temporal: no gasta tokens ni toca data/ real. Correr: node test_parte_chats_reales.js
 *
 * Qué se prueba:
 *  1. La lista de chats (/leads) sobrevive a un reinicio: un proceso anota, se apaga, otro la recupera.
 *  2. En el cuaderno solo van fechas y nivel de interés, nunca el texto del cliente; lo viejo se borra solo.
 *  3. El agente de Bri anota el mensaje de la clienta ANTES de responder (antes nunca lo anotaba): el chat cuenta en el
 *     parte, Lion Platform ve lo que escribió y la IA ve sus mensajes anteriores sin repetir el de ahora.
 *  4. La recepcionista v2 hace lo mismo.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parte-chats-'));

let passed = 0;
let failed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log(`  ✅ ${msg}`); } else { failed++; console.log(`  ❌ ${msg}`); }
}

console.log('\n☀️ Parte del día: chats reales\n');

// --- 1 y 2. El cuaderno de leads en disco ---------------------------------------------------------------------------------
const cuaderno = path.join(tmp, 'lion_leads_prueba.json');
const modulo = JSON.stringify(path.join(__dirname, 'lion-leads-readonly'));
const correr = (codigo) => execFileSync(process.execPath, ['-e', codigo], {
    env: { ...process.env, LION_LEADS_STORE_PATH: cuaderno }, encoding: 'utf8'
});

correr(`const l = require(${modulo}); l.enablePersistence();
l.recordInboundMessage('573001112233@c.us', 'Hola, quiero agendar una clase mañana a las 7');
l.recordOutboundMessage('573001112233@c.us', 'msg-1');`);
let guardado = {};
try { guardado = JSON.parse(fs.readFileSync(cuaderno, 'utf8')); } catch (_) {}
check(Array.isArray(guardado.leads) && guardado.leads.length === 1, 'al apagarse el bot, la lista de chats queda guardada');
check(!/agendar|clase|mañana/.test(fs.readFileSync(cuaderno, 'utf8')), 'el cuaderno NO guarda el texto del cliente (ADR-014)');

const tras = JSON.parse(correr(`const l = require(${modulo}); const n = l.enablePersistence();
console.log(JSON.stringify({ n, leads: l.getAllLeads() }));`).trim().split('\n').pop());
const lead = tras.leads[0] || {};
check(tras.n === 1 && lead.phone === '573001112233@c.us' && !!lead.lastActivityAt && !!lead.lastOutboundMessageAt,
    'después de reiniciar, el bot recupera el chat con sus fechas (el parte ya no sale en 0)');

fs.writeFileSync(cuaderno, JSON.stringify({ version: 1, leads: [
    { phone: 'viejo@c.us', lastActivityAt: '2020-01-01T00:00:00.000Z' },
    { phone: 'nuevo@c.us', lastActivityAt: new Date().toISOString() }
] }));
const purgado = JSON.parse(correr(`const l = require(${modulo}); l.enablePersistence();
console.log(JSON.stringify(l.getAllLeads().map((x) => x.phone)));`).trim().split('\n').pop());
check(purgado.length === 1 && purgado[0] === 'nuevo@c.us', 'los chats sin movimiento en más de 35 días se borran solos');

const leads = require('./lion-leads-readonly');
const ruta = leads.defaultStorePath({ BUSINESS_KEY: 'pilates_clientas', LION_STATUS_PORT: '8098' }, '/x');
const rutaEscucha = leads.defaultStorePath({ LION_READONLY_STATUS_PORT: '8099' }, '/x');
check(ruta === path.join('/x', 'data', 'lion_leads_pilates_clientas_8098.json') && rutaEscucha !== ruta,
    'cada bot tiene su propio cuaderno (negocio + puerto): dos bots nunca escriben el mismo archivo');

// --- 3. El agente de Bri anota lo que escribe la clienta ---------------------------------------------------------------
async function probarAgente(nombre, agente, extra = {}) {
    leads._resetForTests();
    const chat = require('./lion-chat-readonly');
    const jid = nombre === 'bri' ? '573005550001@c.us' : '573005550002@c.us';
    const orden = [];
    const prompts = [];
    agente._setDeps({
        say: async (sock, to, text) => { orden.push('respuesta'); chat.recordMessage(to, true, text); },
        notifyOwner: async () => 1,
        markWaiting: () => {},
        recordUnanswered: () => {},
        memory: { recordTurn: () => {}, describeCustomer: () => '' },
        audit: () => [],
        model: async (system, content) => { prompts.push(content); throw new Error('IA simulada caída'); },
        logIncoming: (to, text, session) => {
            orden.push('anotado');
            require('./handlers/modules/message.handler').logIncomingMessage(to, text, session);
        },
        ...extra
    });
    chat.recordMessage(jid, false, 'Hola, ¿tienen clase el lunes?');
    chat.recordMessage(jid, true, 'Hola, sí. ¿A qué hora te sirve?');
    const session = { phase: 'MENU' };
    await agente.processMessage(null, jid, 'A las 7 de la mañana', session, {});
    const lead = leads.getAllLeads().find((l) => l.phone === jid) || {};
    const historial = chat.getRecentMessages(jid) || [];
    const prompt = prompts[0] || '';
    return {
        anotadoAntes: orden[0] === 'anotado',
        cuenta: !!lead.lastActivityAt,
        lionLoVe: historial.some((m) => !m.fromMe && m.text === 'A las 7 de la mañana'),
        iaVeAnterior: prompt.includes('¿tienen clase el lunes?'),
        sinRepetir: prompt.split('A las 7 de la mañana').length <= 2,
        prompts: prompts.length
    };
}

(async () => {
    process.env.BUSINESS_KEY = 'pilates_clientas';
    const fichaTmp = path.join(tmp, 'pilates_clientas.json');
    fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), fichaTmp);
    fs.writeFileSync(path.join(tmp, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['prueba'], enlaces: {} }));
    process.env.FICHA_PATH = fichaTmp;
    process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');

    const bri = await probarAgente('bri', require('./handlers/flows/pilates.agent'));
    check(bri.anotadoAntes, 'Bri: el mensaje de la clienta se anota ANTES de que el bot responda');
    check(bri.cuenta, 'Bri: el chat queda con actividad (el parte lo cuenta en "chats en 24 h")');
    check(bri.lionLoVe, 'Bri: Lion Platform ve lo que escribió la clienta, no solo lo que respondió el bot');
    check(bri.prompts > 0 && bri.iaVeAnterior && bri.sinRepetir, 'Bri: la IA ve los mensajes anteriores de la clienta y el de ahora una sola vez');

    process.env.BUSINESS_KEY = 'prueba_recepcionista';
    const rec = await probarAgente('recepcionista', require('./v2/recepcionista.agent'), {
        card: () => require('./v2/businessCard').load('pilates_clientas', fichaTmp)
    });
    check(rec.anotadoAntes && rec.cuenta && rec.lionLoVe, 'Recepcionista v2: también anota el mensaje del cliente antes de responder');

    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
