'use strict';
/**
 * Bri, 16 dic 2026: "el robot agenda y me manda el reporte, pero en el calendario no aparece, y no les está enviando
 * el link para entrar a la clase".
 *
 * Prueba con un Google Calendar FALSO (nunca toca el de verdad):
 *  1) si Bri ya tiene el evento de la clase (con su Meet), la reserva se anota en SU evento sin cambiarle el título;
 *  2) si no hay evento, el bot crea uno con Meet y le pone el conteo;
 *  3) cancelar no borra nunca el evento de Bri (solo limpia la lista); el del bot sí se borra cuando queda vacío;
 *  4) ~10 min antes, cada clienta recibe el enlace de Meet; si la clase no tiene enlace, se avisa a Bri una vez;
 *  5) las reservas viejas sin evento se ponen al día.
 * Uso: node test_bri_calendario_y_link.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-cal-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.GOOGLE_CALENDAR_ID = 'bri@example.com';
process.env.GOOGLE_SERVICE_ACCOUNT_B64 = Buffer.from('{"client_email":"x"}').toString('base64');

let failures = 0;
let passed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); }
}

// --- Calendar falso -------------------------------------------------------------------------------------------------
const events = new Map();
let seq = 0;
const fake = {
    events: {
        list: async ({ timeMin }) => ({ data: { items: [...events.values()].filter((e) => e.start.dateTime.slice(0, 10) === timeMin.slice(0, 10)) } }),
        get: async ({ eventId }) => { const e = events.get(eventId); if (!e) { const err = new Error('no'); err.code = 404; throw err; } return { data: e }; },
        insert: async ({ requestBody, conferenceDataVersion }) => {
            const id = `bot${++seq}`;
            const ev = { ...requestBody, id, start: { dateTime: `${requestBody.start.dateTime}-05:00` } };
            if (conferenceDataVersion) ev.hangoutLink = `https://meet.google.com/bot-${seq}`;
            delete ev.conferenceData;
            events.set(id, ev);
            return { data: ev };
        },
        patch: async ({ eventId, requestBody }) => { Object.assign(events.get(eventId), requestBody); return { data: events.get(eventId) }; },
        delete: async ({ eventId }) => { events.delete(eventId); return {}; }
    }
};

(async () => {
    const calendarService = require('./services/calendarService');
    calendarService._setClient(fake);
    const store = require('./services/pilatesStore');
    const flow = require('./handlers/flows/pilates_clientas.flow')._internal;
    const slot6 = flow.SLOTS.find((s) => s.start === '06:00') || flow.SLOTS[0];
    const slot7 = flow.SLOTS.find((s) => s.start !== slot6.start);

    // Fecha futura fija (miércoles) para que las sesiones existan.
    const fecha = '2027-01-13';
    events.set('bri1', {
        id: 'bri1', status: 'confirmed', summary: 'Pilates mañana (Bri)', description: 'Traer mat',
        start: { dateTime: `${fecha}T${slot6.start}:00-05:00` }, hangoutLink: 'https://meet.google.com/abc-defg-hij'
    });

    // 1) Evento de Bri ya existe
    const r1 = await flow.commitBooking('111@lid', 'Andrea Gómez', '111', 'miercoles', fecha, slot6, false);
    const r2 = await flow.commitBooking('222@lid', 'Martha', '222', 'miercoles', fecha, slot6, true);
    const bri = events.get('bri1');
    check(r1.ok && r2.ok, '1) las dos reservas quedan guardadas');
    check(/Andrea Gómez/.test(bri.description) && /Martha 🎁 cortesía/.test(bri.description), '1) el evento de Bri lista quién viene, y marca la cortesía');
    check(/^Traer mat/.test(bri.description), '1) lo que Bri escribió en su evento se conserva');
    check(bri.summary === 'Pilates mañana (Bri)', '1) al evento de Bri no se le cambia el título');
    check(events.size === 1, '1) no se crea un evento duplicado');
    const ses6 = store.getSessionsWithBookings(fecha, fecha).find((s) => s.start_time === slot6.start);
    check(ses6.calendar_event_id === 'bri1', '1) la clase queda enlazada al evento de Bri');
    check(store.getBookingsForSession(ses6.id).every((b) => b.calendar_synced === 1), '1) las reservas quedan marcadas como sincronizadas');

    // 2) Sin evento: el bot crea uno con Meet
    await flow.commitBooking('333@lid', 'Ivonne', '333', 'miercoles', fecha, slot7, false);
    const own = [...events.values()].find((e) => e.id !== 'bri1');
    check(!!own && own.extendedProperties.private.lionBot === '1', '2) sin evento de Bri, el bot crea uno marcado como suyo');
    check(!!own && /meet\.google\.com/.test(own.hangoutLink), '2) el evento del bot trae enlace de Meet');
    check(!!own && /\(1\/\d+\)/.test(own.summary) && /Ivonne/.test(own.description), '2) el título lleva el conteo y la descripción quién viene');

    // 3) Cancelar
    const andrea = store.getBookingsForSession(ses6.id).find((b) => b.name === 'Andrea Gómez');
    store.cancelBooking(andrea.id);
    await flow.releaseBooking(andrea);
    check(!/Andrea/.test(events.get('bri1').description) && /Martha/.test(events.get('bri1').description), '3) al cancelar se quita de la lista del evento de Bri');
    const martha = store.getBookingsForSession(ses6.id)[0];
    store.cancelBooking(martha.id);
    await flow.releaseBooking(martha);
    check(events.has('bri1') && !/Reservas por WhatsApp/.test(events.get('bri1').description), '3) el evento de Bri nunca se borra; solo se limpia la lista');
    const ses7 = store.getSessionsWithBookings(fecha, fecha).find((s) => s.start_time === slot7.start);
    const ivonne = store.getBookingsForSession(ses7.id)[0];
    store.cancelBooking(ivonne.id);
    await flow.releaseBooking(ivonne);
    check(!events.has(own.id), '3) el evento que creó el bot se borra cuando ya nadie viene');

    // 4) Enlace antes de clase
    const links = require('./services/pilatesClassLinks');
    await flow.commitBooking('444@lid', 'Lijia Pérez', '444', 'miercoles', fecha, slot6, false);
    const sent = [];
    const owner = [];
    const classTime = new Date(`${fecha}T${slot6.start}:00`).getTime();
    const deps = {
        store, calendar: calendarService,
        say: async (sock, jid, text) => { sent.push({ jid, text }); },
        timeLabel: () => '6:00 a. m.', wait: async () => {}, now: () => classTime - 10 * 60000
    };
    await links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    check(sent.length === 1 && sent[0].jid === '444@lid' && /meet\.google\.com\/abc-defg-hij/.test(sent[0].text) && /Lijia/.test(sent[0].text), '4) 10 min antes la clienta recibe el enlace de Meet de la clase de Bri');
    check(!/Pérez/.test(sent[0].text), '4) el saludo usa solo el primer nombre');
    await links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    check(sent.length === 1, '4) el enlace no se manda dos veces');

    delete events.get('bri1').hangoutLink;
    await flow.commitBooking('555@lid', 'Patricia', '555', 'jueves', '2027-01-14', slot6, false);
    events.set('bri2', { id: 'bri2', status: 'confirmed', summary: 'Clase', start: { dateTime: `2027-01-14T${slot6.start}:00-05:00` } });
    const ses14 = store.getSessionsWithBookings('2027-01-14', '2027-01-14')[0];
    for (const e of [...events.values()]) if (e.id !== 'bri1' && e.id !== 'bri2' && e.start.dateTime.startsWith('2027-01-14')) { delete e.hangoutLink; }
    deps.now = () => new Date(`2027-01-14T${slot6.start}:00`).getTime() - 8 * 60000;
    await links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    check(sent.length === 1 && owner.length === 1 && /Patricia/.test(owner[0]) && /no tiene enlace/.test(owner[0]), '4) si la clase no tiene enlace, no se manda nada a la clienta y se le avisa a Bri quién viene');
    check(ses14 && !/undefined/.test(owner[0]), '4) el aviso a Bri es legible');

    // 5) Reservas viejas sin evento
    const s = store.findOrCreateSession('viernes', '2027-01-15', slot7.start, slot7.end);
    store.incrementSessionCount(s.id);
    store.saveBooking({ id: 'old1', jid: '666@lid', name: 'Yenifer', phone: '666', day: 'Viernes', timeLabel: slot7.label, status: 'confirmada', sessionId: s.id });
    const n = await flow.syncPendingSessionsToCalendar(new Date('2027-01-10T12:00:00Z'));
    const ev15 = [...events.values()].find((e) => e.start.dateTime.startsWith('2027-01-15'));
    check(n >= 1 && ev15 && /Yenifer/.test(ev15.description), '5) una reserva que se hizo antes de conectar el calendario aparece en el calendario');

    console.log(`\n${passed} pasaron, ${failures} fallaron`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
