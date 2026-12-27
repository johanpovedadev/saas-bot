'use strict';
/**
 * Clases que Bri pone A MANO en su Google Calendar (Johan, 22 dic 2026): "aunque ella los agende manualmente, aparezcan…
 * esta es Marta, tiene la mensualidad, hace las validaciones y le envía el link. Siempre a los que estén en el horario".
 * También revisa el horario nuevo (L-V 5 a 9 a. m. y 5 y 6 p. m.; sábado 7 a 9 a. m. y 5 y 6 p. m.; 6 por clase).
 *
 *  1) Horario nuevo: se aplica una vez en la base y Bri lo puede seguir cambiando.
 *  2) Un evento de Bri con el nombre de una clienta entra a la base: cuenta en el cupo y en su paquete.
 *  3) No se duplica al volver a revisar, ni si el bot ya tenía esa clase.
 *  4) Le llega la confirmación de la noche anterior, como a cualquier clienta.
 *  5) Le llega el enlace de Meet de SU evento unos minutos antes.
 *  6) Si Bri borra el evento, la reserva copiada se quita y el cupo se libera.
 *  7) Eventos que no son clases (sin Meet ni "pilates"/"clase") o con un nombre que no es de la lista, no entran.
 *  8) Nombre repetido entre clientas: no adivina y le avisa a Bri una sola vez.
 *  9) Paquete agotado u otra clase ese día: se anota igual y Bri recibe la nota.
 * 10) Al poner la base al día con el calendario, no se crea un evento del bot encima del de Bri.
 *
 * Google Calendar FALSO, IA no se usa, base temporal: nunca toca nada real. Uso: node test_bri_calendario_a_mano.js
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-cal-mano-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.NODE_ENV = 'test';
process.env.LION_TEST = '1';
process.env.GOOGLE_CALENDAR_ID = 'bri@example.com';
process.env.GOOGLE_SERVICE_ACCOUNT_B64 = Buffer.from('{"client_email":"x"}').toString('base64');
delete process.env.PILATES_MEET_LINK;

let passed = 0, failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`  ✅ ${name}`); } else { failed++; console.log(`  ❌ ${name}`); } };

const events = new Map();
let inserts = 0;
const fake = {
    events: {
        list: async ({ timeMin }) => ({ data: { items: [...events.values()].filter((e) => e.start.dateTime.slice(0, 10) === timeMin.slice(0, 10)) } }),
        get: async ({ eventId }) => { const e = events.get(eventId); if (!e) { const err = new Error('no'); err.code = 404; throw err; } return { data: e }; },
        insert: async ({ requestBody }) => { inserts++; const id = `bot${inserts}`; const ev = { ...requestBody, id, start: { dateTime: `${requestBody.start.dateTime}-05:00` } }; events.set(id, ev); return { data: ev }; },
        patch: async ({ eventId, requestBody }) => { Object.assign(events.get(eventId), requestBody); return { data: events.get(eventId) }; },
        delete: async ({ eventId }) => { events.delete(eventId); return {}; }
    }
};
const briEvent = (id, summary, iso, hhmm, meet = true) => events.set(id, {
    id, summary, start: { dateTime: `${iso}T${hhmm}:00-05:00` },
    ...(meet ? { hangoutLink: `https://meet.google.com/${id}` } : {})
});

(async () => {
    const cal = require('./services/calendarService');
    cal._setClient(fake);
    const store = require('./services/pilatesStore');
    const roster = require('./services/pilatesRoster');
    const imp = require('./services/pilatesCalendarImport');
    const flow = require('./handlers/flows/pilates_clientas.flow')._internal;

    console.log('\n1) Horario nuevo de Bri');
    flow.refreshScheduleFromStore();
    const horas = store.getScheduleSlots().map((s) => `${s.start_time}:${s.dows}`);
    check(horas.join(' ') === '05:00:1,2,3,4,5 06:00:1,2,3,4,5 07:00:1,2,3,4,5,6 08:00:1,2,3,4,5,6 09:00:1,2,3,4,5,6 17:00:1,2,3,4,5,6 18:00:1,2,3,4,5,6',
        `L-V 5 a 9 a. m. y 5 y 6 p. m.; sábado 7 a 9 a. m. y 5 y 6 p. m. (${horas.join(' ')})`);
    check(store.getScheduleDays().map((d) => d.day_key).join() === 'lunes,martes,miercoles,jueves,viernes,sabado', 'días: lunes a sábado');
    check(store.getScheduleSlots().every((s) => s.capacity === 6), 'cupo de 6 por clase');
    const MARTES = '2027-01-12'; const SABADO = '2027-01-16';
    check(flow.getOfferedSlots(SABADO).map((s) => s.start).join() === '07:00,08:00,09:00,17:00,18:00', 'el sábado se ofrecen 7, 8, 9 a. m. y 5, 6 p. m.');
    check(flow.getOfferedSlots(MARTES).map((s) => s.start).join() === '05:00,06:00,07:00,08:00,09:00,17:00,18:00', 'un martes se ofrecen las 7 horas');
    store.removeScheduleSlot('05:00');
    store.recordEvent('otro', {});
    require('./services/pilatesStore'); // la marca evita que el horario se vuelva a pisar
    check(store.getScheduleSlots().length === 6, 'si Bri cambia el horario después, se respeta (no se vuelve a aplicar)');
    store.upsertScheduleSlot('05:00', '06:00', 6, '1,2,3,4,5');

    store.upsertLocalClient('573101000051@c.us', 'Martha Prueba', '3101000051', 8);
    store.upsertLocalClient('573101000052@c.us', 'Ana Uno', '3101000052', 4);
    store.upsertLocalClient('573101000053@c.us', 'Ana Dos', '3101000053', 4);
    const MARTHA = roster.phoneToJid('3101000051');
    const avisos = [];
    const deps = (now) => ({
        calendar: cal, store, roster, flow: () => flow,
        notifyOwner: async (t) => avisos.push(t), now: () => new Date(now)
    });
    const avisados = new Set();

    console.log('\n2) Bri anota a mano "Pilates Martha" el martes a las 8 a. m.');
    briEvent('bri-martha', 'Pilates Martha', MARTES, '08:00');
    let r = await imp.syncDay(MARTES, deps(`${MARTES}T06:00:00`), avisados);
    let activas = store.getActiveBookingByJid(MARTHA);
    check(r.importadas.length === 1 && activas.length === 1 && activas[0].id.startsWith('cal_'), `entra a la base (${r.importadas.join(', ')})`);
    check(store.getSessionAvailability(MARTES)['08:00'].booked_count === 1, 'cuenta en el cupo de las 8 a. m.');
    // 26 dic 2026: la clase cuenta en el cupo del mes en que se toma (el de MARTES), no en el mes en que se anotó.
    const credit = await roster.getClientCredit(MARTHA, MARTES.slice(0, 7));
    check(credit && credit.usedThisMonth >= 1, `cuenta en su paquete (${credit && credit.usedThisMonth} de ${credit && credit.allotment})`);

    console.log('\n3) No se duplica');
    r = await imp.syncDay(MARTES, deps(`${MARTES}T06:10:00`), avisados);
    check(r.importadas.length === 0 && store.getActiveBookingByJid(MARTHA).length === 1, 'al volver a revisar no copia otra vez');

    console.log('\n4) Confirmación de la noche anterior, como a cualquier clienta');
    const reminders = require('./services/pilatesDayBeforeReminders');
    const noche = [];
    await reminders.checkAndSendDayBeforeReminders(null, { sessions: {} }, {
        now: () => new Date('2027-01-11T19:10:00'),
        say: async (sk, jid, text) => noche.push({ jid, text }), wait: async () => {}, minDelayMs: 0, maxDelayMs: 0
    });
    check(noche.some((m) => m.jid === MARTHA && /8:00 a\. m\./.test(m.text) && /confirmas/i.test(m.text)), `le llega la confirmación: "${(noche.find((m) => m.jid === MARTHA) || {}).text || ''}"`);

    console.log('\n5) Enlace de Meet de SU evento, unos minutos antes');
    const links = require('./services/pilatesClassLinks');
    const sent = [];
    await links.checkAndSendLinks(null, {}, { deps: {
        store, calendar: cal, say: async (sk, jid, text) => sent.push({ jid, text }), wait: async () => {},
        timeLabel: () => '8:00 a. m.', now: () => new Date(`${MARTES}T07:50:00`).getTime()
    } });
    check(sent.some((m) => m.jid === MARTHA && /meet\.google\.com\/bri-martha/.test(m.text)), 'Martha recibe el Meet del evento de Bri');

    console.log('\n6) Bri borra el evento: la reserva copiada se quita');
    briEvent('bri-martha-2', 'Pilates Martha', MARTES, '17:00');
    events.delete('bri-martha');
    r = await imp.syncDay(MARTES, deps(`${MARTES}T08:30:00`), avisados);
    check(r.importadas.length === 1, 'la nueva hora (5 p. m.) entra');
    const sesion8 = store.getSessionAvailability(MARTES)['08:00'];
    check(store.getActiveBookingByJid(MARTHA).some((b) => b.id === `cal_bri-martha_${MARTES}`), 'la de las 8 a. m. ya empezó: no se toca aunque Bri borre el evento');
    events.delete('bri-martha-2');
    r = await imp.syncDay(MARTES, deps(`${MARTES}T09:00:00`), avisados);
    check(r.quitadas.length === 1 && store.getSessionAvailability(MARTES)['17:00'].booked_count === 0, `la de las 5 p. m. se quita y el cupo se libera (${r.quitadas.join(', ')})`);
    check(sesion8 && sesion8.booked_count === 1, 'la clase que ya empezó queda como estaba');

    console.log('\n7) Lo que no es clase o no es de la lista, no entra');
    const JUEVES = '2027-01-14';
    briEvent('cumple', 'Cumpleaños de Martha', JUEVES, '19:00', false);
    briEvent('otra', 'Pilates Rosa', JUEVES, '07:00');
    r = await imp.syncDay(JUEVES, deps(`${JUEVES}T05:00:00`), avisados);
    check(r.importadas.length === 0, 'un cumpleaños sin Meet ni "clase" y una persona que no está en la lista no entran');

    console.log('\n8) Nombre repetido: no adivina y avisa a Bri una vez');
    avisos.length = 0;
    briEvent('ana', 'Clase Ana', JUEVES, '17:00');
    r = await imp.syncDay(JUEVES, deps(`${JUEVES}T05:00:00`), avisados);
    await imp.syncDay(JUEVES, deps(`${JUEVES}T05:10:00`), avisados);
    check(r.importadas.length === 0 && avisos.length === 1 && /varias clientas con ese nombre/.test(avisos[0]), 'pide el nombre completo, una sola vez');
    events.set('ana', { ...events.get('ana'), summary: 'Clase Ana Dos' });
    r = await imp.syncDay(JUEVES, deps(`${JUEVES}T05:20:00`), avisados);
    check(r.importadas.length === 1 && /Ana Dos/.test(r.importadas[0]), 'con el nombre completo, entra la correcta');

    console.log('\n9) Validaciones: otra clase ese día en el bot');
    const VIERNES = '2027-01-15';
    const s6 = store.findOrCreateSession('viernes', VIERNES, '18:00', '19:00');
    store.incrementSessionCount(s6.id);
    store.saveBooking({ id: 'martha-bot-6pm', jid: MARTHA, name: 'Martha Prueba', day: 'viernes', timeLabel: '6:00 pm', sessionId: s6.id, status: 'confirmada' });
    avisos.length = 0;
    briEvent('bri-martha-vie', 'Pilates Martha', VIERNES, '08:00');
    r = await imp.syncDay(VIERNES, deps(`${VIERNES}T05:00:00`), avisados);
    check(r.importadas.length === 1 && avisos.some((t) => /también tiene clase ese día a las 6:00 p\. m\./.test(t) && /pásale a Martha la clase de las 6:00 p\. m\. para las 8:00 a\. m\./.test(t)), `se anota y Bri recibe la nota: "${avisos[0] || ''}"`);

    console.log('\n10) No se crea un evento del bot encima del de Bri');
    const antes = inserts;
    await flow.syncPendingSessionsToCalendar(new Date(`${MARTES}T06:00:00`));
    const sesionSoloCopiada = store.getSessionAvailability(JUEVES)['17:00'];
    check(sesionSoloCopiada && !sesionSoloCopiada.calendar_event_id && inserts - antes <= 1, 'las clases que solo tienen reservas copiadas no reciben evento del bot');

    cal._setClient(null);
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} pasaron, ${failed} fallaron`);
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
