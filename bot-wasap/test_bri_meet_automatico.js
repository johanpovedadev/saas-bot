'use strict';
/**
 * Johan, 16 dic 2026: "que lo cree automático el bot; pueden varias a la misma hora".
 * Con el permiso de Google de la dueña (OAuth), el bot crea UNA sala de Meet por clase y se la manda a todas las que
 * reservaron esa hora. Google y el permiso son FALSOS: nunca se toca la cuenta real.
 * Uso: node test_bri_meet_automatico.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-meet-'));
process.env.PILATES_DB_PATH = path.join(tmp, 'pilates.db');
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.GOOGLE_CALENDAR_ID = 'duena@example.com';
process.env.GOOGLE_SERVICE_ACCOUNT_B64 = Buffer.from('{"client_email":"x"}').toString('base64');
process.env.GOOGLE_OAUTH_DATA_DIR = tmp;
process.env.GOOGLE_OAUTH_CLIENT_FILE = path.join(tmp, 'client.json');
process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://servidor.example/oauth/bri/callback';
delete process.env.PILATES_MEET_LINK;

let failures = 0;
let passed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); }
}

const events = new Map();
let seq = 0;
let meets = 0;
let canMeet = false; // como Google: la cuenta de servicio no puede; con el permiso de la dueña, sí
const conf = () => { if (!canMeet) { const e = new Error('Invalid conference type value.'); e.code = 400; throw e; } return `https://meet.google.com/sala-${++meets}`; };
const fake = {
    events: {
        list: async ({ timeMin }) => ({ data: { items: [...events.values()].filter((e) => e.start.dateTime.slice(0, 10) === timeMin.slice(0, 10)) } }),
        get: async ({ eventId }) => { const e = events.get(eventId); if (!e) { const err = new Error('no'); err.code = 404; throw err; } return { data: e }; },
        insert: async ({ requestBody, conferenceDataVersion }) => {
            const link = conferenceDataVersion ? conf() : '';
            const id = `ev${++seq}`;
            const ev = { ...requestBody, id, start: { dateTime: `${requestBody.start.dateTime}-05:00` } };
            delete ev.conferenceData;
            if (link) ev.hangoutLink = link;
            events.set(id, ev);
            return { data: ev };
        },
        patch: async ({ eventId, requestBody, conferenceDataVersion }) => {
            const ev = events.get(eventId);
            const body = { ...requestBody };
            if (body.conferenceData) { delete body.conferenceData; if (conferenceDataVersion) ev.hangoutLink = conf(); }
            Object.assign(ev, body);
            return { data: ev };
        },
        delete: async ({ eventId }) => { events.delete(eventId); return {}; }
    }
};

(async () => {
    const userAuth = require('./services/googleUserAuth');
    const calendarService = require('./services/calendarService');
    calendarService._setClient(fake);
    const store = require('./services/pilatesStore');
    const flow = require('./handlers/flows/pilates_clientas.flow')._internal;
    const links = require('./services/pilatesClassLinks');
    const slot = flow.SLOTS[0];
    const fecha = '2027-02-03';

    // 1) Sin permiso: el evento se crea sin Meet (como hoy)
    check(!calendarService.canCreateMeet(), '1) sin el permiso de la dueña, el bot no puede crear Meet');
    await flow.commitBooking('1@lid', 'Ana Ruiz', '1', 'miercoles', fecha, slot, false);
    const ses = store.getSessionsWithBookings(fecha, fecha)[0];
    check(!events.get(ses.calendar_event_id).hangoutLink, '1) el evento de la clase queda sin enlace (no falla)');

    // 2) Conectar: enlace con state de un solo uso
    fs.writeFileSync(process.env.GOOGLE_OAUTH_CLIENT_FILE, JSON.stringify({ installed: { client_id: 'cid.apps.googleusercontent.com', client_secret: 'secreto' } }));
    check(userAuth.canAuthorize(), '2) con el cliente OAuth y la dirección de regreso, se puede pedir el permiso');
    const url = new URL(userAuth.createAuthUrl());
    check(url.hostname === 'accounts.google.com' && url.searchParams.get('access_type') === 'offline' && /calendar\.events/.test(url.searchParams.get('scope')), '2) el enlace pide permiso permanente solo para eventos del calendario');
    check(!/secreto/.test(url.toString()), '2) el enlace no lleva el secreto del cliente');
    const state = url.searchParams.get('state');
    const bad = await userAuth.handleCallback({ code: 'x', state: 'otro' });
    check(!bad.ok && !userAuth.isConnected(), '2) un regreso con state falso no conecta nada');
    const { google } = require('googleapis');
    const orig = google.auth.OAuth2.prototype.getToken;
    google.auth.OAuth2.prototype.getToken = async function (code) { return { tokens: { access_token: 'a', refresh_token: `r-${code}`, expiry_date: Date.now() + 3600e3 } }; };
    const ok = await userAuth.handleCallback({ code: 'c1', state });
    check(ok.ok && userAuth.isConnected(), '2) con el state correcto queda conectado');
    const tokenMode = (fs.statSync(userAuth.tokenPath()).mode & 0o777).toString(8);
    check(tokenMode === '600', '2) el permiso se guarda solo legible por el bot (600)');
    const reuse = await userAuth.handleCallback({ code: 'c2', state });
    check(!reuse.ok, '2) el mismo enlace no sirve dos veces');
    const url2 = new URL(userAuth.createAuthUrl(Date.now()));
    const late = await userAuth.handleCallback({ code: 'c3', state: url2.searchParams.get('state') }, Date.now() + 31 * 60000);
    check(!late.ok, '2) un enlace de hace más de 30 min ya no sirve');
    google.auth.OAuth2.prototype.getToken = orig;
    canMeet = true;
    calendarService._setClient(fake);

    // 3) Ya conectado: una sala por clase, la misma para todas
    check(calendarService.canCreateMeet(), '3) con el permiso, el bot sí puede crear Meet');
    await flow.commitBooking('2@lid', 'Bea Mora', '2', 'miercoles', fecha, slot, false);
    const ev = events.get(ses.calendar_event_id);
    check(/meet\.google\.com\/sala-/.test(ev.hangoutLink || ''), '3) al reservar, la clase queda con su Meet en el calendario');
    await flow.commitBooking('3@lid', 'Cata Díaz', '3', 'miercoles', fecha, slot, true);
    check(meets === 1, '3) varias reservas a la misma hora = una sola sala (no una por persona)');

    const sent = [];
    const owner = [];
    const deps = { store, calendar: calendarService, say: async (s, jid, text) => sent.push({ jid, text }), timeLabel: () => '6:00 a. m.', wait: async () => {}, now: () => new Date(`${fecha}T${slot.start}:00`).getTime() - 10 * 60000 };
    await links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    check(sent.length === 3 && sent.every((x) => x.text.includes(ev.hangoutLink)), '3) 10 min antes, las 3 reciben el MISMO enlace de su clase');
    check(owner.length === 0, '3) a Bri no le llega ningún aviso de "falta enlace"');

    // 4) Clase creada antes del permiso: el enlace se crea al momento de mandarlo
    const f2 = '2027-02-04';
    canMeet = false;
    const saved = fs.readFileSync(userAuth.tokenPath());
    fs.unlinkSync(userAuth.tokenPath());
    calendarService._setClient(fake);
    await flow.commitBooking('4@lid', 'Dani Paz', '4', 'jueves', f2, slot, false);
    const ses2 = store.getSessionsWithBookings(f2, f2)[0];
    check(!events.get(ses2.calendar_event_id).hangoutLink, '4) (clase reservada antes de conectar: sin Meet)');
    fs.writeFileSync(userAuth.tokenPath(), saved);
    canMeet = true;
    deps.now = () => new Date(`${f2}T${slot.start}:00`).getTime() - 10 * 60000;
    await links.checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => owner.push(t) });
    check(sent.some((x) => x.jid === '4@lid' && /sala-2/.test(x.text)) && owner.length === 0, '4) al llegar la hora, el bot crea la sala y le manda el enlace');

    console.log(`\n${passed} pasaron, ${failures} fallaron`);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
