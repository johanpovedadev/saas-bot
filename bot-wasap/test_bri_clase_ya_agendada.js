'use strict';
/**
 * Caso real, 18 dic 2026 (chat de Andrea con Bri Pilates). Andrea tenía su clase de las 6:00 p. m. y a las 5:47 p. m.
 * escribió "Ahora a las 6 sigue estando bien?". El bot le contestó "En este momento no tenemos disponibilidad en ese
 * horario… te conecto con la persona encargada" y un minuto después le mandó el recordatorio de ESA misma clase.
 *
 * Causa: (1) el bot revisaba los cupos libres ANTES de mirar si la clase ya era suya, y su propio cupo nunca sale como
 * libre (lo ocupa ella y faltaban menos de 2 h); (2) solo buscaba sus clases con el código con el que escribió (@lid),
 * y la clase podía estar guardada con su número (@c.us).
 *
 * IA SIMULADA y base temporal: nunca gasta tokens ni toca la base real. Uso: node test_bri_clase_ya_agendada.js
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-ya-agendada-'));
process.env.PILATES_DB_PATH = path.join(dir, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(dir, 'pilates_clientas.json'));
fs.writeFileSync(path.join(dir, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Prueba'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(dir, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
delete process.env.GOOGLE_CALENDAR_ID;

let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

(async () => {
    const PHASE = require('./utils/phases');
    const store = require('./services/pilatesStore');
    const { cargar } = require('./scripts/cargar_clientas');
    const agent = require('./handlers/flows/pilates.agent');

    const LID = '90000000000077@lid';
    const NUM = '61400000077@c.us';
    const DIA = '2027-01-08'; // viernes
    let ahora = new Date(`${DIA}T17:47:00`);

    // Andrea: paquete de 12, 11 ya tomadas; su clase de hoy 6:00 p. m. quedó guardada con su NÚMERO.
    cargar([{ jid: LID, nombre: 'Andrea', telefono: '61400000077', clases: 12, ya_tomadas: 11 }]);
    const ses = store.findOrCreateSession('viernes', DIA, '18:00', '19:00');
    store.incrementSessionCount(ses.id);
    store.saveBooking({ id: 'andrea-6pm', jid: NUM, name: 'Andrea', day: 'Viernes', timeLabel: '6:00 p. m.', sessionId: ses.id, status: 'confirmada' });

    const chats = {}; const owner = []; let script = []; const prompts = [];
    let libres = () => [];
    agent._setDeps({
        say: async (sock, jid, text) => { (chats[jid] = chats[jid] || []).push({ fromMe: true, text }); },
        history: (jid) => (chats[jid] || []).slice(0, -1),
        notifyOwner: async (sock, ctx, text) => { owner.push(text); return 1; },
        markWaiting: () => {}, recordUnanswered: () => {},
        memory: { recordTurn: () => {}, describeCustomer: () => '' },
        audit: () => [],
        knownContact: async () => false,
        now: () => new Date(ahora),
        // Como en vivo a las 5:47 p. m.: la clase de las 6 ya no sale como cupo libre (faltan menos de 2 h).
        offeredSlots: (iso) => libres(iso),
        isWithinCutoff: (when) => (new Date(when) - ahora) < 2 * 60 * 60 * 1000,
        model: async (system, content) => { prompts.push({ system, content }); const s = script.shift(); if (!s) throw new Error('sin respuesta simulada'); return JSON.stringify(s); }
    });

    async function turn(jid, text, session) {
        (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
        const before = chats[jid].filter((m) => m.fromMe).length;
        await agent.processMessage(null, jid, text, session, {});
        return chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
    }

    console.log('\n1) Lo que la IA ve: la clase de Andrea aunque escriba con su código interno');
    const s1 = {};
    script = [{ accion: 'agendar', respuesta: 'Claro', cita: { fecha: DIA, hora: '18:00' } }];
    owner.length = 0;
    let r = await turn(LID, 'Hola Brigitte. Era muy tarde para mí. Ahora a las 6 sigue estando bien?', s1);
    const visto = prompts[prompts.length - 1].content;
    check(/SUS PRÓXIMAS CLASES: \[id andrea-6pm\]/.test(visto), 'la IA recibe su clase de las 6 p. m. (guardada con su número) aunque escriba por @lid');
    check(/PAQUETE: 12 clases/.test(visto) && !/PAQUETE DEL MES/.test(visto), 'a una clienta de paquete no se le habla de "mes"');
    check(/5b\. .*sigue en pie/.test(prompts[prompts.length - 1].system), 'el prompt le enseña que preguntar por su propia clase no es pedir cupo');

    console.log('\n2) "¿A las 6 sigue estando bien?": se le confirma, no se le niega');
    check(/Sí! Tu clase de hoy a las \*6:00 p\. m\.\* sigue en pie/.test(r), `responde que su clase sigue en pie: "${r}"`);
    check(!/no tenemos disponibilidad/.test(r), 'ya no dice "no tenemos disponibilidad en ese horario"');
    check(owner.length === 0 && s1.phase !== PHASE.WAITING_HUMAN, 'no molesta a Bri ni deja el chat esperando a una persona');
    check(store.getActiveBookingByJid(NUM).length === 1 && store.getActiveBookingByJid(LID).length === 0, 'no crea una clase repetida');

    console.log('\n3) Si la IA entiende "las 6" como 6:00 a. m., igual es su clase de las 6 p. m.');
    const s2 = {};
    script = [{ accion: 'agendar', respuesta: 'Claro', cita: { fecha: DIA, hora: '06:00' } }];
    r = await turn(LID, 'a las 6 sigue?', s2);
    check(/sigue en pie/.test(r) && owner.length === 0, `la reconoce: "${r}"`);

    console.log('\n4) Si la IA lo toma como "mover" a la misma hora, también se le confirma');
    const s3 = {};
    script = [{ accion: 'reagendar', respuesta: 'Claro', reserva_id: 'andrea-6pm', cita: { fecha: DIA, hora: '18:00' } }];
    r = await turn(LID, 'quedamos a las 6 cierto?', s3);
    check(/sigue en pie/.test(r) && owner.length === 0, `confirma sin pasar a Bri: "${r}"`);

    console.log('\n5) Otro horario el mismo día: le recuerda la que tiene y no dice "sin cupo"');
    const s4 = {};
    script = [{ accion: 'agendar', respuesta: 'Claro', cita: { fecha: DIA, hora: '19:00' } }];
    r = await turn(LID, 'y a las 7?', s4);
    check(/Ya tienes clase el \*viernes 8 ene\* a las \*6:00 p\. m\.\*/.test(r) && owner.length === 0, `le ofrece moverla: "${r}"`);

    console.log('\n6) Paquete agotado y pide OTRO día: pasa a Bri y habla de "paquete", no de "mes"');
    ahora = new Date('2027-01-08T08:00:00');
    const s5 = {};
    // 20 dic 2026: era el lunes 11 ene 2027, que es festivo (Reyes Magos) y ahora no tiene clase; se usa el miércoles 13.
    script = [{ accion: 'agendar', respuesta: 'Claro', cita: { fecha: '2027-01-13', hora: '07:00' } }];
    libres = (iso) => (iso === '2027-01-13' ? [{ start: '07:00', end: '08:00', label: '7:00 am', free: 4 }] : []);
    owner.length = 0;
    r = await turn(LID, 'me agendas el miércoles a las 7?', s5);
    check(/Ya tomaste tus \*12 clases\* de tu paquete/.test(r) && !/de este mes/.test(r), `habla de su paquete: "${r.split('\n')[0]}"`);
    check(owner.some((t) => /del paquete/.test(t)) && s5.phase === PHASE.WAITING_HUMAN, 'a Bri le llega la solicitud de la clase extra');
    check(store.getActiveBookingByJid(LID).length === 0 && store.getActiveBookingByJid(NUM).length === 1, 'no agenda por encima del paquete');

    agent._setDeps(null);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
