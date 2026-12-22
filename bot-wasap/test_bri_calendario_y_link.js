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
            // Igual que el Google real (prueba del 16 dic 2026): la cuenta de servicio no puede crear Meet.
            if (conferenceDataVersion) { const err = new Error('Invalid conference type value.'); err.code = 400; throw err; }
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

    const fecha = '2027-01-13';
    // Como Bri trabaja hoy: un evento POR PERSONA con su Meet ("Laura", "Valentina").
    events.set('briA', { id: 'briA', status: 'confirmed', summary: 'Ana', description: 'Traer mat', start: { dateTime: `${fecha}T${slot6.start}:00-05:00` }, hangoutLink: 'https://meet.google.com/aaa-ana' });

    // 1) Reserva -> evento del bot por clase, sin tocar el de Bri
    const r1 = await flow.commitBooking('111@lid', 'Ana Gómez', '111', 'miercoles', fecha, slot6, false);
    const r2 = await flow.commitBooking('222@lid', 'Laura', '222', 'miercoles', fecha, slot6, true);
    const own6 = [...events.values()].find((e) => e.id !== 'briA');
    check(r1.ok && r2.ok, '1) las dos reservas quedan guardadas');
    check(!!own6 && own6.extendedProperties.private.lionBot === '1', '1) la clase aparece en el calendario (evento del bot)');
    check(events.size === 2, '1) un solo evento por clase, aunque reserven dos');
    check(!!own6 && /\(2\/\d+\)/.test(own6.summary) && /Ana Gómez/.test(own6.description) && /Laura 🎁 cortesía/.test(own6.description), '1) el evento dice cuántas van, quiénes y marca la cortesía');
    check(events.get('briA').summary === 'Ana' && events.get('briA').description === 'Traer mat', '1) el evento que creó Bri no se toca');
    const ses6 = store.getSessionsWithBookings(fecha, fecha).find((s) => s.start_time === slot6.start);
    check(ses6.calendar_event_id === own6.id, '1) la clase queda enlazada a su evento');
    check(store.getBookingsForSession(ses6.id).every((b) => b.calendar_synced === 1), '1) las reservas quedan marcadas como sincronizadas');

    // 2) Sin permiso de Meet: el evento se crea igual
    await flow.commitBooking('333@lid', 'Sofía', '333', 'miercoles', fecha, slot7, false);
    const own7 = [...events.values()].find((e) => e.id !== 'briA' && e.id !== own6.id);
    check(!!own7 && /Sofía/.test(own7.description), '2) si Google no deja crear el Meet, el evento se crea igual sin enlace');

    // 3) Cancelar
    const ana = store.getBookingsForSession(ses6.id).find((b) => b.name === 'Ana Gómez');
    store.cancelBooking(ana.id);
    await flow.releaseBooking(ana);
    check(!/Ana/.test(events.get(own6.id).description) && /\(1\/\d+\)/.test(events.get(own6.id).summary), '3) al cancelar se quita de la lista y baja el conteo');
    const ses7 = store.getSessionsWithBookings(fecha, fecha).find((s) => s.start_time === slot7.start);
    const ivonne = store.getBookingsForSession(ses7.id)[0];
    store.cancelBooking(ivonne.id);
    await flow.releaseBooking(ivonne);
    check(!events.has(own7.id) && events.has('briA'), '3) el evento del bot se borra cuando ya nadie viene; el de Bri nunca');

    // 4) Enlace antes de clase
    const links = require('./services/pilatesClassLinks');
    await flow.commitBooking('111@lid', 'Ana Gómez', '111', 'miercoles', fecha, slot6, false);
    const sent = [];
    const owner = [];
    const classTime = new Date(`${fecha}T${slot6.start}:00`).getTime();
    const deps = {
        store, calendar: calendarService,
        say: async (sock, jid, text) => { sent.push({ jid, text }); },
        timeLabel: () => '6:00 a. m.', wait: async () => {}, now: () => classTime - 10 * 60000
    };
    const run = () => links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    await run();
    const toA = sent.find((x) => x.jid === '111@lid');
    check(!!toA && /meet\.google\.com\/aaa-ana/.test(toA.text) && /Ana/.test(toA.text) && !/Gómez/.test(toA.text), '4) Ana recibe el Meet de SU evento, saludada por su primer nombre');
    const toL = sent.find((x) => x.jid === '222@lid');
    check(!!toL && !/meet\.google\.com/.test(toL.text), '4) a Laura NO le llega el enlace de otra persona');
    // 22 dic 2026 (Martha): sin enlace ya no se queda esperando sin saber: se le dice que Bri se lo manda.
    check(!!toL && /Bri\* te manda el enlace/.test(toL.text), '4) a Laura se le dice que Bri le manda el enlace');
    check(owner.length === 1 && /Laura/.test(owner[0]) && !/Ana/.test(owner[0]), '4) a Bri le avisan solo quién quedó sin enlace');
    await run();
    check(sent.length === 2 && owner.length === 1, '4) nada se manda dos veces');

    // 4b) Clase grupal: todos los eventos de esa hora con el mismo Meet -> le sirve a todas
    const f2 = '2027-01-14';
    events.set('g1', { id: 'g1', status: 'confirmed', summary: 'Clase grupal', start: { dateTime: `${f2}T${slot6.start}:00-05:00` }, hangoutLink: 'https://meet.google.com/grupo-123' });
    await flow.commitBooking('555@lid', 'Paula', '555', 'jueves', f2, slot6, false);
    deps.now = () => new Date(`${f2}T${slot6.start}:00`).getTime() - 8 * 60000;
    await run();
    check(sent.some((x) => x.jid === '555@lid' && /grupo-123/.test(x.text)), '4b) con un solo Meet a esa hora (clase grupal), le llega a la clienta');

    // 4c) Enlace fijo de Bri como respaldo
    const f3 = '2027-01-15';
    process.env.PILATES_MEET_LINK = 'https://meet.google.com/fijo-bri';
    await flow.commitBooking('777@lid', 'Camila', '777', 'viernes', f3, slot6, false);
    deps.now = () => new Date(`${f3}T${slot6.start}:00`).getTime() - 10 * 60000;
    await run();
    check(sent.some((x) => x.jid === '777@lid' && /fijo-bri/.test(x.text)), '4c) sin evento con Meet, usa el enlace fijo de Bri si está configurado');
    delete process.env.PILATES_MEET_LINK;

    // 5) Reservas viejas sin evento
    const s = store.findOrCreateSession('lunes', '2027-01-18', slot7.start, slot7.end);
    store.incrementSessionCount(s.id);
    store.saveBooking({ id: 'old1', jid: '666@lid', name: 'Valentina', phone: '666', day: 'Lunes', timeLabel: slot7.label, status: 'confirmada', sessionId: s.id });
    const n = await flow.syncPendingSessionsToCalendar(new Date('2027-01-16T12:00:00Z'));
    const ev18 = [...events.values()].find((e) => e.start.dateTime.startsWith('2027-01-18'));
    check(n >= 1 && ev18 && /Valentina/.test(ev18.description), '5) una reserva hecha antes de conectar el calendario aparece en el calendario');
    const again = await flow.syncPendingSessionsToCalendar(new Date('2027-01-16T12:00:00Z'));
    check(again === 0, '5) no se duplica al volver a revisar');

    console.log(`\n${passed} pasaron, ${failures} fallaron`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
