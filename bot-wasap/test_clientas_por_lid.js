'use strict';
// Clientas que WhatsApp identifica por código interno (@lid) y personas que ya conocen a Bri (15 dic 2026).
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-'));
process.env.PILATES_DB_PATH = path.join(dir, 'pilates.db');
let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

(async () => {
    const roster = require('./services/pilatesRoster');
    const { cargar } = require('./scripts/cargar_clientas');
    console.log('Roster por @lid');
    const res = cargar([
        { jid: '11112222333444@lid', nombre: 'Andrea', clases: 12 },
        { telefono: '3001112222', nombre: 'Por número', clases: 8 }
    ]);
    check(res.every(r => r.ok), 'carga una clienta por @lid y otra por teléfono');
    const a = await roster.getClientCredit('11112222333444@lid');
    check(a && a.nombre === 'Andrea' && a.allotment === 12, 'la reconoce cuando escribe con su @lid');
    check((await roster.getClientCredit('573001112222@c.us')).allotment === 8, 'la de teléfono se sigue reconociendo como siempre');
    check((await roster.getClientCredit('99990000111@lid')) === null, 'un @lid que no está no es clienta');
    const regs = await roster.getActiveRegulars();
    check(regs.some(r => r.jid === '11112222333444@lid'), 'entra a la campaña del sábado con su @lid');
    check(cargar([{ jid: 'basura', nombre: 'x', clases: 1 }])[0].ok === false, 'rechaza un jid inválido');

    console.log('Paquete con clases ya tomadas (Andrea 11 de 12)');
    cargar([{ jid: '22223333444555@lid', nombre: 'Andrea P', clases: 12, ya_tomadas: 11 }]);
    const p = await roster.getClientCredit('22223333444555@lid');
    check(p.allotment === 12 && p.usedThisMonth === 11 && p.remaining === 1, `le queda 1 (salió: ${p.remaining})`);
    const store = require('./services/pilatesStore');
    const ses = store.findOrCreateSession('miercoles', '2026-12-16', '17:00', '18:00');
    store.saveBooking({ id: 'b-andrea-1', jid: '22223333444555@lid', name: 'Andrea P', day: 'Miércoles', timeLabel: '5:00 p. m.', sessionId: ses && ses.id, status: 'confirmada' });
    const p2 = await roster.getClientCredit('22223333444555@lid');
    check(p2.remaining === 0, `al agendar una más por el bot, le quedan 0 (salió: ${p2.remaining})`);

    console.log('Persona que ya conoce a Bri');
    const kc = require('./services/knownContact');
    const NOW = Date.parse('2026-12-15T17:00:00Z');
    const page = (tsSec) => ({ pupPage: { evaluate: async (fn, id) => { global.window = { require: () => ({ Chat: { get: () => ({ msgs: { getModelsArray: () => tsSec.map(t => ({ t })) } }) } }) }; return fn(id); } } });
    check(await kc.isKnownContact('a@lid', { client: page([NOW / 1000 - 40 * 86400, NOW / 1000]), now: NOW }) === true, 'chat con mensajes de hace 40 días: ya la conoce');
    check(await kc.isKnownContact('b@lid', { client: page([NOW / 1000 - 3600]), now: NOW }) === false, 'chat que empezó hace una hora: es nueva');
    check(await kc.isKnownContact('c@lid', { client: null, now: NOW }) === false, 'sin página de WhatsApp: se porta como antes (nueva)');

    console.log('El agente no le ofrece cortesía a una conocida');
    const agent = require('./handlers/flows/pilates.agent');
    const d = { credit: async () => null, knownContact: async () => true, now: () => new Date(NOW),
        store: { getBookingsByJid: () => [], hasUsedCortesia: () => false, getActiveBookingByJid: () => null } };
    let prof;
    try { prof = await agent.profileOf(d, 'z@lid', {}); } catch (e) { prof = { tipo: 'error:' + e.message }; }
    check(prof.tipo === 'conocida', `perfil "conocida" (salió: ${prof.tipo})`);
    const txt = agent.describeProfile({ ...prof, proximas: [] });
    check(/NUNCA le ofrezcas clase de cortesía/.test(txt), 'la instrucción a la IA prohíbe ofrecerle cortesía');
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})();
