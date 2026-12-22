'use strict';
/**
 * Casos reales, 22 dic 2026 (Bri Pilates, sin datos de las clientas reales: nombres y números de prueba).
 *
 * Patricia: ya tenía su clase de hoy a las 6:00 p. m. y escribió "¿Se podría hoy a las 6pm?". El bot le dijo que no
 * había disponibilidad y se la pasó a Bri, en vez de decirle que ya la tenía (audio de Bri a Johan).
 * Johan: "así la agende ella a mano, debe validar el calendario de las citas de esos horarios".
 *
 * Martha: el bot no le mandó el enlace de la clase; ella se quedó esperando sin saber.
 *
 * Qué prueba:
 *  1) Si la clase está en la base del bot (mismo número), el bot ya la reconocía: así que la de Patricia NO estaba ahí.
 *  2) Clase puesta A MANO por Bri en su calendario (evento con el nombre), el cupo sale ocupado: el bot le confirma que
 *     ya la tiene, sin decir "no hay disponibilidad" ni molestar a Bri.
 *  3) Igual si el cupo sale libre: no le agenda una clase repetida.
 *  4) Un evento con el nombre de OTRA persona a esa hora no cuenta como suyo (sigue pasando a Bri, como antes).
 *  5) Si el calendario falla, el bot sigue como antes (pasa a Bri).
 *  6) Sin enlace de Meet, la clienta recibe "en un momento Bri te manda el enlace" (no se queda esperando sin saber).
 *
 * IA SIMULADA, Google Calendar FALSO y base temporal: nunca gasta tokens ni toca nada real.
 * Uso: node test_bri_clase_a_mano.js
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-a-mano-'));
process.env.PILATES_DB_PATH = path.join(dir, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
fs.copyFileSync(path.join(__dirname, 'config', 'fichas', 'pilates_clientas.json'), path.join(dir, 'pilates_clientas.json'));
fs.writeFileSync(path.join(dir, 'pilates_clientas.privado.json'), JSON.stringify({ pagos: ['Prueba'], enlaces: { formulario_inscripcion: 'https://forms.gle/PRUEBA' } }));
process.env.FICHA_PATH = path.join(dir, 'pilates_clientas.json');
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
process.env.GOOGLE_CALENDAR_ID = 'bri@example.com';
process.env.GOOGLE_SERVICE_ACCOUNT_B64 = Buffer.from('{"client_email":"x"}').toString('base64');
delete process.env.PILATES_MEET_LINK;

let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

// Calendario falso de Bri: lo que ella anota a mano (un evento por persona).
const events = new Map();
let calendarDown = false;
const fakeCalendar = {
    events: {
        list: async ({ timeMin }) => {
            if (calendarDown) throw new Error('Google no responde');
            return { data: { items: [...events.values()].filter((e) => e.start.dateTime.slice(0, 10) === timeMin.slice(0, 10)) } };
        },
        get: async ({ eventId }) => { const e = events.get(eventId); if (!e) { const err = new Error('no'); err.code = 404; throw err; } return { data: e }; },
        insert: async ({ requestBody }) => { const id = `bot${events.size + 1}`; const ev = { ...requestBody, id, start: { dateTime: `${requestBody.start.dateTime}-05:00` } }; events.set(id, ev); return { data: ev }; },
        patch: async ({ eventId, requestBody }) => { Object.assign(events.get(eventId), requestBody); return { data: events.get(eventId) }; },
        delete: async ({ eventId }) => { events.delete(eventId); return {}; }
    }
};
const briEvent = (id, summary, dateISO, hhmm) => events.set(id, { id, summary, start: { dateTime: `${dateISO}T${hhmm}:00-05:00` }, hangoutLink: `https://meet.google.com/${id}` });

(async () => {
    const PHASE = require('./utils/phases');
    const calendarService = require('./services/calendarService');
    calendarService._setClient(fakeCalendar);
    const store = require('./services/pilatesStore');
    const { cargar } = require('./scripts/cargar_clientas');
    const agent = require('./handlers/flows/pilates.agent');

    const DIA = '2027-01-12'; // martes
    const ahora = new Date(`${DIA}T08:50:00`);
    const PATRICIA = '61400000091@c.us';
    const ANA = '61400000092@c.us';
    cargar([
        { jid: PATRICIA, nombre: 'Patricia Prueba', telefono: '61400000091', clases: 8 },
        { jid: ANA, nombre: 'Ana Prueba', telefono: '61400000092', clases: 8 }
    ]);

    const chats = {}; const owner = []; let script = [];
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
        offeredSlots: (iso) => libres(iso),
        isWithinCutoff: (when) => (new Date(when) - ahora) < 2 * 60 * 60 * 1000,
        model: async () => { const s = script.shift(); if (!s) throw new Error('sin respuesta simulada'); return JSON.stringify(s); }
    });
    const turn = async (jid, text, session) => {
        (chats[jid] = chats[jid] || []).push({ fromMe: false, text });
        const before = chats[jid].filter((m) => m.fromMe).length;
        await agent.processMessage(null, jid, text, session, {});
        return chats[jid].filter((m) => m.fromMe).slice(before).map((m) => m.text).join('\n');
    };
    const pide6pm = () => { script = [{ accion: 'agendar', respuesta: 'Claro', cita: { fecha: DIA, hora: '18:00' } }]; };

    console.log('\n1) Clase guardada en la base del bot con su mismo número: ya la reconocía');
    const ses = store.findOrCreateSession('martes', DIA, '18:00', '19:00');
    store.incrementSessionCount(ses.id);
    store.saveBooking({ id: 'pat-base', jid: PATRICIA, name: 'Patricia Prueba', day: 'Martes', timeLabel: '6:00 p. m.', sessionId: ses.id, status: 'confirmada' });
    pide6pm(); owner.length = 0;
    let r = await turn(PATRICIA, 'Se podría hoy a las 6pm?', {});
    check(/sigue en pie/.test(r) && owner.length === 0, `le dice que su clase sigue en pie: "${r}"`);
    store.cancelBooking('pat-base');
    const sigue = store.getActiveBookingByJid(PATRICIA).length;
    check(sigue === 0, 'para lo que sigue, su clase ya no está en la base (como en el caso real)');

    console.log('\n2) Bri la agendó A MANO en su calendario y el cupo sale ocupado');
    briEvent('bri-pat', 'Pilates Patricia', DIA, '18:00');
    pide6pm(); owner.length = 0; const s2 = {};
    r = await turn(PATRICIA, 'Se podría hoy a las 6pm?', s2);
    check(/Ya tienes tu clase de hoy a las \*6:00 p\. m\.\*/.test(r), `le confirma que ya la tiene: "${r}"`);
    check(!/disponib/i.test(r), 'no le dice que no hay disponibilidad');
    check(owner.length === 0 && s2.phase !== PHASE.WAITING_HUMAN, 'no molesta a Bri ni deja el chat esperando');

    console.log('\n3) Igual si el cupo sale libre: no le agenda una clase repetida');
    libres = (iso) => (iso === DIA ? [{ start: '18:00', end: '19:00', label: '6:00 pm', free: 3 }] : []);
    pide6pm(); owner.length = 0;
    r = await turn(PATRICIA, 'me agendas hoy a las 6?', {});
    check(/Ya tienes tu clase/.test(r) && store.getActiveBookingByJid(PATRICIA).length === 0, `no crea otra: "${r}"`);
    libres = () => [];

    console.log('\n4) El evento de OTRA persona a esa hora no cuenta como suyo');
    pide6pm(); owner.length = 0;
    r = await turn(ANA, 'Se podría hoy a las 6pm?', {});
    check(!/Ya tienes tu clase/.test(r) && owner.some((t) => /fuera del horario o sin cupo/.test(t)), 'a Ana (sin clase a esa hora) se le pasa a Bri como antes');

    console.log('\n5) Si el calendario falla, sigue como antes');
    calendarDown = true; pide6pm(); owner.length = 0;
    r = await turn(PATRICIA, 'hoy a las 6pm?', {});
    check(owner.some((t) => /fuera del horario o sin cupo/.test(t)), 'pasa a Bri sin romperse');
    calendarDown = false;

    console.log('\n6) Sin enlace de Meet, la clienta sabe que Bri se lo manda');
    const links = require('./services/pilatesClassLinks');
    const ses8 = store.findOrCreateSession('martes', DIA, '08:00', '09:00');
    store.incrementSessionCount(ses8.id);
    store.saveBooking({ id: 'martha-8', jid: '61400000093@c.us', name: 'Martha Prueba', day: 'Martes', timeLabel: '8:00 a. m.', sessionId: ses8.id, status: 'confirmada' });
    const sent = []; const avisos = [];
    await links.checkAndSendLinks(null, {}, {
        notifyOwner: async (t) => avisos.push(t),
        deps: { store, calendar: calendarService, say: async (s, jid, text) => sent.push({ jid, text }), timeLabel: () => '8:00 a. m.', wait: async () => {}, now: () => new Date(`${DIA}T07:50:00`).getTime() }
    });
    const aMartha = sent.find((x) => x.jid === '61400000093@c.us');
    check(!!aMartha && /Bri\* te manda el enlace/.test(aMartha.text) && /Martha/.test(aMartha.text), `Martha recibe el aviso: "${aMartha && aMartha.text}"`);
    check(avisos.length === 1 && /Martha/.test(avisos[0]), 'a Bri le llega el aviso de que esa clase no tiene enlace');

    agent._setDeps(null);
    calendarService._setClient(null);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
