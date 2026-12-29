'use strict';
/**
 * Johan, 29 dic 2026: "El boot de Bri no está sacando el link" (el de Meet) y "la idea sería dejarlo pero por mucho
 * tiempo". Causa probable: el permiso de Google de Bri (OAuth) venció. Con la app de Google en modo "Prueba" vence a los
 * 7 días y desde ahí TODA llamada al calendario fallaba: el bot no veía eventos ni Meet, y nadie se enteraba.
 *
 * Esta prueba fija que, si Google rechaza el permiso de la dueña:
 *  1) el bot lo nota (invalid_grant) y sigue con la cuenta de servicio: lee el calendario y encuentra el Meet de Bri;
 *  2) avisa a Johan por Jarvis UNA sola vez (no en cada minuto), con los pasos para renovarlo;
 *  3) mientras el permiso esté roto, no intenta crear salas nuevas (no hay error en bucle);
 *  4) apenas la dueña vuelve a conectar (permiso nuevo), el bot lo usa SIN reiniciarse;
 *  5) un error que no es de permiso (Google caído, evento que no existe) no cambia de cuenta ni avisa;
 *  6) el enlace de la clase le llega a la clienta aunque el permiso esté vencido.
 * Google, Telegram y la IA son FALSOS: no se toca ninguna cuenta real ni se gastan tokens.
 * Uso: node test_bri_permiso_google.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bri-permiso-'));
process.env.NODE_ENV = 'test';
process.env.BUSINESS_KEY = 'pilates_clientas';
process.env.OWNER_TELEGRAM_LABEL = 'Bri Pilates';
process.env.GOOGLE_CALENDAR_ID = 'duena@example.com';
process.env.GOOGLE_SERVICE_ACCOUNT_B64 = Buffer.from('{"client_email":"x"}').toString('base64');
process.env.GOOGLE_OAUTH_DATA_DIR = tmp;
process.env.GOOGLE_OAUTH_CLIENT_FILE = path.join(tmp, 'client.json');
process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://servidor.example/oauth/bri/callback';
process.env.LOG_FILE_PATH = path.join(tmp, 'test.log');
delete process.env.PILATES_MEET_LINK;

let failures = 0;
let passed = 0;
function check(cond, msg) {
    if (cond) { passed++; console.log('✅', msg); } else { failures++; console.log('❌', msg); }
}

const HOY = '2026-12-29';
// El calendario de Bri: un evento por clienta, con su Meet (como lo hace ella).
const eventos = [
    { id: 'briA', status: 'confirmed', summary: 'Pilates Patricia', start: { dateTime: `${HOY}T18:00:00-05:00` }, hangoutLink: 'https://meet.google.com/pat-ric-ia' }
];

// Google falso. `user` = con el permiso de la dueña; `service` = cuenta de servicio del bot.
let userBroken = false;
let googleDown = false;
const calls = { user: 0, service: 0, meetCreados: 0 };
function makeClient(kind) {
    const guard = () => {
        calls[kind]++;
        if (googleDown) { const e = new Error('Backend Error'); e.code = 503; throw e; }
        if (kind === 'user' && userBroken) {
            const e = new Error('invalid_grant');
            e.response = { status: 400, data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
            throw e;
        }
    };
    return {
        events: {
            list: async () => { guard(); return { data: { items: eventos } }; },
            get: async ({ eventId }) => {
                guard();
                const ev = eventos.find((e) => e.id === eventId);
                if (!ev) { const e = new Error('Not Found'); e.code = 404; throw e; }
                return { data: ev };
            },
            patch: async ({ eventId, conferenceDataVersion }) => {
                guard();
                const ev = eventos.find((e) => e.id === eventId);
                if (conferenceDataVersion) {
                    if (kind !== 'user') { const e = new Error('Invalid conference type value.'); e.code = 400; throw e; }
                    calls.meetCreados++;
                    ev.hangoutLink = `https://meet.google.com/bot-${calls.meetCreados}`;
                }
                return { data: ev };
            },
            insert: async () => { guard(); return { data: { id: 'nuevo' } }; },
            delete: async () => { guard(); return {}; }
        },
        freebusy: { query: async () => { guard(); return { data: { calendars: {} } }; } }
    };
}

function conectarDuena(cuando) {
    fs.writeFileSync(process.env.GOOGLE_OAUTH_CLIENT_FILE, JSON.stringify({ web: { client_id: 'cid', client_secret: 'csecret' } }));
    fs.writeFileSync(path.join(tmp, 'google_oauth_pilates_clientas.json'), JSON.stringify({ refresh_token: `rt-${cuando}`, connected_at: cuando }));
}

(async () => {
    const cal = require('./services/calendarService');
    const avisos = [];
    cal._setClientFactory({ user: () => makeClient('user'), service: () => makeClient('service') }, async (t) => { avisos.push(t); return true; });
    const flush = () => new Promise((r) => setImmediate(r));

    console.log('\n0) Con el permiso de la dueña vigente, se usa su permiso');
    conectarDuena('2026-12-20T10:00:00.000Z');
    check(cal.canCreateMeet(), 'el bot puede crear Meet con el permiso de la dueña');
    check((await cal.listDayEvents(HOY)).length === 1 && calls.user === 1 && calls.service === 0, 'lee el calendario con el permiso de la dueña');

    console.log('\n1) Google rechaza el permiso (vencido): sigue con la cuenta de servicio');
    userBroken = true;
    const evs = await cal.listDayEvents(HOY);
    await flush();
    check(evs.length === 1, 'aun así lee el evento de Bri (no devuelve la lista vacía)');
    check(calls.service >= 1, 'lo leyó con la cuenta de servicio');
    check(!cal.canCreateMeet(), 'ya no intenta crear Meet con un permiso que Google rechazó');
    check(cal.authStatus().broken === true && cal.authStatus().mode === 'service', 'queda marcado como permiso roto');
    const link = await cal.findMeetLink(HOY, '18:00', 'Patricia Gómez', ['Patricia Gómez']);
    check(link === 'https://meet.google.com/pat-ric-ia', 'encuentra el Meet de SU evento con la cuenta de servicio');

    console.log('\n2) Avisa a Johan una sola vez, con los pasos');
    check(avisos.length === 1, `un solo aviso (fueron ${avisos.length})`);
    const aviso = avisos[0] || '';
    check(/Bri Pilates/.test(aviso) && /venció el permiso de Google/.test(aviso), 'el aviso dice de quién es y qué pasó');
    check(/En producción/.test(aviso) && /conectar_google\.js/.test(aviso) && /PERMISO_GOOGLE_DUENA\.md/.test(aviso), 'trae los pasos: producción, enlace nuevo y guía');
    check(!/rt-|csecret/.test(aviso), 'el aviso no lleva el permiso ni la clave');
    const userAntes = calls.user;
    for (let i = 0; i < 5; i++) await cal.listDayEvents(HOY);
    await flush();
    check(avisos.length === 1, 'cinco minutos después, sigue siendo un solo aviso');
    check(calls.user === userAntes, 'no vuelve a probar el permiso roto en cada llamada (no hay error en bucle)');

    console.log('\n3) Con el permiso roto, la sala de Meet no se intenta crear');
    eventos.push({ id: 'bot1', status: 'confirmed', summary: 'Clase pilates (1/6)', start: { dateTime: `${HOY}T19:00:00-05:00` }, extendedProperties: { private: { lionBot: '1' } } });
    check(await cal.ensureMeet('bot1') === '' && calls.meetCreados === 0, 'ensureMeet devuelve vacío sin llamar a Google para crear');

    console.log('\n4) La dueña vuelve a conectar: se usa el permiso nuevo sin reiniciar');
    userBroken = false;
    conectarDuena('2026-12-29T19:00:00.000Z');
    check(cal.canCreateMeet(), 'el bot ve el permiso nuevo');
    const userAntes2 = calls.user;
    await cal.listDayEvents(HOY);
    check(calls.user === userAntes2 + 1, 'vuelve a leer con el permiso de la dueña');
    check(/meet\.google\.com\/bot-1/.test(await cal.ensureMeet('bot1')), 'y ya puede crear la sala de Meet de la clase del bot');
    check(cal.authStatus().broken === false, 'el permiso deja de estar marcado como roto');

    console.log('\n4b) Si el permiso nuevo también vence, avisa otra vez (es otro permiso)');
    userBroken = true;
    await cal.listDayEvents(HOY);
    await flush();
    check(avisos.length === 2, `un aviso nuevo para el permiso nuevo (van ${avisos.length})`);

    console.log('\n5) Un error que no es de permiso no cambia de cuenta ni avisa');
    userBroken = false;
    conectarDuena('2026-12-29T20:00:00.000Z');
    googleDown = true;
    const caido = await cal.listDayEvents(HOY);
    await flush();
    check(caido.length === 0, 'con Google caído, devuelve vacío como antes');
    check(cal.authStatus().broken === false && avisos.length === 2, 'no marca el permiso como roto ni avisa');
    googleDown = false;
    check(!cal.isAuthError(Object.assign(new Error('Not Found'), { code: 404 })), 'un 404 (evento borrado) no es error de permiso');
    check(cal.isAuthError(Object.assign(new Error('Request had invalid authentication credentials.'), { code: 401 })), 'un 401 sí es error de permiso');

    console.log('\n6) El enlace de la clase le llega a la clienta aunque el permiso esté vencido');
    userBroken = true;
    const { checkAndSendLinks } = require('./services/pilatesClassLinks');
    const enviados = [];
    const avisosBri = [];
    const session = { id: 's18', date_iso: HOY, start_time: '18:00', calendar_event_id: null };
    const deps = {
        store: {
            getSessionsNeedingLink: () => [session],
            getBookingsForSession: () => [{ id: 'b1', jid: '573000000001@c.us', name: 'Patricia Gómez' }],
            markSessionLinkSent: () => {}
        },
        calendar: cal,
        say: async (sock, jid, text) => { enviados.push({ jid, text }); },
        timeLabel: () => '6:00 p. m.',
        wait: async () => {},
        now: () => Date.now()
    };
    await checkAndSendLinks(null, {}, { deps, notifyOwner: async (t) => { avisosBri.push(t); } });
    check(enviados.length === 1 && /meet\.google\.com\/pat-ric-ia/.test(enviados[0].text), 'Patricia recibe el Meet de su clase');
    check(avisosBri.length === 0, 'a Bri no le llega "tu clase no tiene enlace" por un problema del permiso');

    cal._setClientFactory(null);
    console.log(`\n${passed} OK, ${failures} fallas`);
    process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
