'use strict';

/**
 * Integración con Google Calendar para agendar citas (Bri Pilates).
 *
 * Punto de conexión aislado a propósito: mientras no haya credenciales
 * configuradas (GOOGLE_CALENDAR_ID + GOOGLE_APPLICATION_CREDENTIALS o
 * GOOGLE_SERVICE_ACCOUNT_B64), las reservas se guardan igual en
 * pilatesStore.js (nunca se pierden) y esta función simplemente no las
 * sincroniza. Cuando se validen las credenciales, solo hay que confirmar
 * que la cuenta de servicio tenga permiso de "hacer cambios en eventos"
 * sobre el calendario de Bri Pilates — el resto ya está listo.
 */

const { logger } = require('../utils/logger');

function isConfigured() {
    return !!(process.env.GOOGLE_CALENDAR_ID &&
        (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_B64 || process.env.GOOGLE_SERVICE_ACCOUNT));
}

let calendarClient = null;
let calendarClientMode = null; // 'user' (OAuth de la dueña) | 'service' (cuenta de servicio) | 'fake' (pruebas)
let calendarClientStamp = null; // marca del permiso con que se armó el cliente 'user'
let clientFactory = null; // solo pruebas: { user: () => cliente, service: () => cliente }

function userAuth() {
    return require('./googleUserAuth');
}

// --- 29 dic 2026 (Bri): el permiso de Google de la dueña puede vencer -----------------------------------------------
// Qué pasaba: el bot guardó el permiso de Bri (OAuth). Con la app de Google en modo "Prueba", ese permiso vence a los
// 7 días. Desde ahí TODA llamada al calendario fallaba ("invalid_grant"): el bot no veía los eventos, no encontraba el
// Meet y a la clienta le decía "Bri te manda el enlace". Nadie se enteraba de por qué.
// Ahora: si Google dice que el permiso ya no sirve, (1) el bot sigue con la cuenta de servicio (lee el calendario y los
// Meet que Bri puso; solo no puede crear salas nuevas), (2) avisa a Johan por Jarvis UNA vez con los pasos, y (3) apenas
// la dueña vuelve a conectar, el bot usa el permiso nuevo sin reiniciarse.
// En fácil: si la llave prestada ya no abre, el bot usa su llave de siempre y avisa que hay que pedir otra.
// Técnico: detección de credencial revocada (invalid_grant) + respaldo (fallback) a la cuenta de servicio + alerta
// deduplicada por permiso. Truco: "llave vencida: usa la de repuesto y avisa al dueño de la casa".

const AUTH_ERROR_RE = /invalid_grant|expired or revoked|unauthorized_client|invalid_client|deleted_client|invalid credentials|invalid_rapt/i;

/** El error es de permiso vencido o revocado (no de un evento que no existe ni de una caída de Google). */
function isAuthError(err) {
    if (!err) return false;
    const data = err.response && err.response.data;
    const code = data && (data.error && (data.error.status || data.error)) || '';
    if (typeof code === 'string' && AUTH_ERROR_RE.test(code)) return true;
    if (err.code === 401 || err.status === 401 || (err.response && err.response.status === 401)) return true;
    return AUTH_ERROR_RE.test(String(err.message || ''));
}

let brokenStamp = null; // marca del permiso que Google rechazó (null = ninguno)
let brokenNotifiedStamp = null;
let notifier = null; // solo pruebas


function authBrokenMessage(reason) {
    const label = process.env.OWNER_TELEGRAM_LABEL || process.env.BUSINESS_KEY || 'bot';
    return `🔑 ${label}: venció el permiso de Google de la dueña (Calendar y Meet).\n`
        + `Google dijo: ${String(reason || 'permiso rechazado').slice(0, 120)}\n`
        + 'El bot sigue con la cuenta de servicio: lee el calendario y los Meet que ella puso, pero no crea salas nuevas.\n'
        + 'Para arreglarlo (guía: bot-wasap/docs/PERMISO_GOOGLE_DUENA.md):\n'
        + '1) Google Cloud: la app de OAuth en "En producción" (si sigue en "Prueba", vence cada 7 días).\n'
        + `2) En Oracle, dentro del contenedor de este bot: BUSINESS_KEY=${process.env.BUSINESS_KEY || '<negocio>'} node scripts/conectar_google.js (comando exacto en la guía)\n`
        + '3) Mándale a la dueña el ENLACE: lo abre en su celular con su Gmail y acepta (vence en 30 min).';
}

async function sendAuthAlert(text) {
    if (notifier) return notifier(text);
    const { avisar } = require('./carteroCliente');
    const directo = (t) => require('./dailyReview').sendTelegram(t);
    return (await avisar({ agente: process.env.BUSINESS_KEY || 'bot', prioridad: 'urgente', texto: text, clave: `google-permiso-${process.env.BUSINESS_KEY || ''}` }, { fallback: directo })).ok;
}

/** Google rechazó el permiso de la dueña: no se vuelve a usar hasta que ella lo renueve, y se avisa una vez. */
function markUserAuthBroken(err) {
    let stamp = '';
    try { stamp = userAuth().tokenStamp(); } catch (_) { stamp = 'desconocido'; }
    brokenStamp = stamp || 'desconocido';
    calendarClient = null;
    calendarClientMode = null;
    logger.error(`calendarService: Google rechazó el permiso de la dueña (${err && err.message}); sigo con la cuenta de servicio`);
    if (brokenNotifiedStamp === brokenStamp) return;
    brokenNotifiedStamp = brokenStamp;
    Promise.resolve()
        .then(() => sendAuthAlert(authBrokenMessage(err && err.message)))
        .catch((e) => logger.warn(`calendarService: no pude avisar del permiso vencido: ${e.message}`));
}

/** El permiso de la dueña está guardado y Google no lo ha rechazado (o ella ya lo renovó). */
function userAuthUsable() {
    let connected = false;
    try { connected = userAuth().isConnected(); } catch (_) { connected = false; }
    if (!connected) return false;
    if (brokenStamp === null) return true;
    let stamp = '';
    try { stamp = userAuth().tokenStamp(); } catch (_) { stamp = ''; }
    if (stamp && stamp !== brokenStamp) {
        logger.info('calendarService: la dueña renovó su permiso de Google; lo vuelvo a usar');
        brokenStamp = null;
        return true;
    }
    return false;
}

/** El bot puede crear enlaces de Meet: solo con el permiso de la dueña (OAuth) vigente, no con la cuenta de servicio. */
function canCreateMeet() {
    return userAuthUsable();
}

function getClient() {
    if (calendarClientMode === 'fake' && calendarClient) return calendarClient;
    // 16 dic 2026: si la dueña ya conectó su Google, se usa su permiso (puede crear Meet). Se revisa en cada llamada
    // para que, apenas autorice, el bot lo use sin reiniciar.
    // 29 dic 2026: si ella vuelve a autorizar, la marca del permiso cambia y el cliente se arma de nuevo (antes se quedaba
    // con el permiso viejo hasta reiniciar el bot).
    const mode = userAuthUsable() ? 'user' : 'service';
    let stamp = null;
    if (mode === 'user') { try { stamp = userAuth().tokenStamp(); } catch (_) { stamp = null; } }
    if (calendarClient && calendarClientMode === mode && (mode !== 'user' || calendarClientStamp === stamp)) return calendarClient;
    calendarClientMode = mode;
    calendarClientStamp = stamp;
    if (clientFactory) {
        calendarClient = clientFactory[mode]();
        return calendarClient;
    }
    const { google } = require('googleapis');
    if (mode === 'user') {
        calendarClient = google.calendar({ version: 'v3', auth: userAuth().getAuthClient() });
        return calendarClient;
    }
    const path = require('path');
    const fs = require('fs');
    const os = require('os');

    let keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!keyFile) {
        const b64 = process.env.GOOGLE_SERVICE_ACCOUNT_B64 || process.env.GOOGLE_SERVICE_ACCOUNT;
        const data = Buffer.from(b64, 'base64').toString('utf8').startsWith('{')
            ? Buffer.from(b64, 'base64')
            : Buffer.from(b64, 'utf8');
        const tmp = path.join(os.tmpdir(), `pilates_sa_${Date.now()}.json`);
        fs.writeFileSync(tmp, data);
        keyFile = tmp;
    }

    const auth = new google.auth.GoogleAuth({
        keyFile,
        scopes: ['https://www.googleapis.com/auth/calendar']
    });
    calendarClient = google.calendar({ version: 'v3', auth });
    return calendarClient;
}

/**
 * Corre `fn(cliente)` con el calendario. Si iba con el permiso de la dueña y Google lo rechaza (vencido o revocado), lo
 * marca, avisa y lo vuelve a intentar UNA vez con la cuenta de servicio. Cualquier otro error sigue igual que antes.
 */
async function withCalendar(fn) {
    const calendar = getClient();
    const mode = calendarClientMode;
    try {
        return await fn(calendar);
    } catch (err) {
        if (mode !== 'user' || !isAuthError(err)) throw err;
        markUserAuthBroken(err);
        return fn(getClient());
    }
}

/** Estado del permiso, para pruebas y diagnóstico (sin secretos). */
function authStatus() {
    return { mode: calendarClientMode, userUsable: userAuthUsable(), broken: brokenStamp !== null };
}

/**
 * Crea el evento en Google Calendar para una reserva ya guardada localmente
 * (pilatesStore o bookingStore, según el negocio). Devuelve
 * { synced: boolean, eventId?: string }. Nunca lanza — si algo falla, solo
 * lo loguea (la reserva local ya quedó a salvo antes de llamar esta función).
 *
 * `summary`/`description` son genéricos a propósito (issue: generalizar más
 * allá de Bri Pilates) — si no se pasan, cae al texto original de Pilates
 * para no romper a los llamadores existentes (pilates.flow.js,
 * pilates_clientas.flow.js).
 */
async function bookAppointment({ name, phone, dateISO, startTime, endTime, notes, summary, description, withMeet = false }) {
    if (!isConfigured()) {
        logger.warn('calendarService: GOOGLE_CALENDAR_ID/credenciales no configuradas todavia — reserva solo local, sin sincronizar');
        return { synced: false };
    }
    try {
        return await withCalendar(async (calendar) => {
        const event = {
            summary: summary || `Clase Pilates — ${name || 'Cliente'}`,
            description: description || `${notes || 'Reserva agendada por WhatsApp/Telegram.'}\nTeléfono: ${phone || 'N/A'}`,
            start: { dateTime: `${dateISO}T${startTime}:00`, timeZone: 'America/Bogota' },
            end: { dateTime: `${dateISO}T${endTime}:00`, timeZone: 'America/Bogota' },
            // Marca de "este evento lo creó el bot": así nunca se borra ni se le cambia el título a un evento que creó Bri.
            extendedProperties: { private: { lionBot: '1' } }
        };
        let res;
        if (withMeet) {
            // 16 dic 2026: la clase es por Meet; se intenta crear el evento ya con su enlace. Si Google no deja (cuenta
            // de servicio sin permiso de conferencias), se crea igual sin enlace y el aviso de antes de clase le pide el
            // enlace a Bri.
            try {
                res = await calendar.events.insert({
                    calendarId: process.env.GOOGLE_CALENDAR_ID,
                    conferenceDataVersion: 1,
                    requestBody: { ...event, conferenceData: { createRequest: { requestId: `lion-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }
                });
            } catch (e) {
                logger.warn(`calendarService: no se pudo crear el Meet automático (${e.message}); creo el evento sin enlace`);
            }
        }
        if (!res) res = await calendar.events.insert({ calendarId: process.env.GOOGLE_CALENDAR_ID, requestBody: event });
        logger.info(`calendarService: evento creado ${res.data.id}`);
        return { synced: true, eventId: res.data.id, meetLink: meetLinkOf(res.data) };
        });
    } catch (err) {
        logger.error(`calendarService: error creando evento: ${err.message}`);
        return { synced: false, error: err.message };
    }
}

/**
 * Chequeo de sanity secundario (ej. Bri bloqueo algo manualmente en su
 * Calendar personal) — NUNCA la fuente de cupos, esa vive en pilatesStore.
 * Devuelve los intervalos ocupados del dia (00:00-23:59 America/Bogota).
 */
async function getFreeBusy(dateISO) {
    if (!isConfigured()) return [];
    try {
        const res = await withCalendar((calendar) => calendar.freebusy.query({
            requestBody: {
                timeMin: `${dateISO}T00:00:00-05:00`,
                timeMax: `${dateISO}T23:59:59-05:00`,
                timeZone: 'America/Bogota',
                items: [{ id: process.env.GOOGLE_CALENDAR_ID }]
            }
        }));
        const cal = res.data.calendars && res.data.calendars[process.env.GOOGLE_CALENDAR_ID];
        return (cal && cal.busy) || [];
    } catch (err) {
        logger.error(`calendarService: error consultando freebusy: ${err.message}`);
        return [];
    }
}

/**
 * Actualiza el titulo del evento (ej. para reflejar "(4/6)" o "LLENO").
 * Nunca lanza — si falla, solo se pierde el detalle visual para Bri, la
 * reserva local ya quedo a salvo antes de llamar esta funcion.
 */
async function updateEventTitle(eventId, summary) {
    if (!isConfigured() || !eventId) return { synced: false };
    try {
        await withCalendar((calendar) => calendar.events.patch({
            calendarId: process.env.GOOGLE_CALENDAR_ID,
            eventId,
            requestBody: { summary }
        }));
        return { synced: true };
    } catch (err) {
        logger.error(`calendarService: error actualizando titulo del evento ${eventId}: ${err.message}`);
        return { synced: false, error: err.message };
    }
}

/**
 * Borra el evento de Calendar — se llama solo cuando el booked_count de una
 * sesion llega a 0 (la ultima persona se fue o se reagendo a otro horario).
 */
async function deleteEvent(eventId) {
    if (!isConfigured() || !eventId) return { synced: false };
    try {
        await withCalendar((calendar) => calendar.events.delete({
            calendarId: process.env.GOOGLE_CALENDAR_ID,
            eventId
        }));
        return { synced: true };
    } catch (err) {
        // Si ya no existia (ej. Bri lo borro a mano), no es un error real.
        if (err.code === 410 || err.code === 404) return { synced: true };
        logger.error(`calendarService: error borrando evento ${eventId}: ${err.message}`);
        return { synced: false, error: err.message };
    }
}


// --- 16 dic 2026 (Bri): leer su calendario, usar SU evento de cada clase y mandar el enlace de Meet ---------------------

const ROSTER_MARK = '── Reservas por WhatsApp (bot) ──';

/** Enlace para entrar a la clase: el Meet del evento, o un enlace de Meet/Zoom escrito en la descripción o el lugar. */
function meetLinkOf(ev) {
    if (!ev) return '';
    if (ev.hangoutLink) return ev.hangoutLink;
    const eps = (ev.conferenceData && ev.conferenceData.entryPoints) || [];
    const video = eps.find((e) => e.entryPointType === 'video' && e.uri);
    if (video) return video.uri;
    const m = `${ev.location || ''} ${ev.description || ''}`.match(/https?:\/\/(?:meet\.google\.com\/[a-z0-9-]+|[a-z0-9.-]*zoom\.us\/[^\s<"]+)/i);
    return m ? m[0] : '';
}

/** "HH:MM" en hora de Bogotá (UTC-5, sin horario de verano) de un evento con hora; null si es de día completo. */
function startHM(ev) {
    const dt = ev && ev.start && ev.start.dateTime;
    if (!dt) return null;
    const d = new Date(new Date(dt).getTime() - 5 * 3600e3);
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

function isOurs(ev) {
    return !!(ev && ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.lionBot === '1');
}

async function listDayEvents(dateISO) {
    if (!isConfigured()) return [];
    try {
        const res = await withCalendar((calendar) => calendar.events.list({
            calendarId: process.env.GOOGLE_CALENDAR_ID,
            timeMin: `${dateISO}T00:00:00-05:00`,
            timeMax: `${dateISO}T23:59:59-05:00`,
            singleEvents: true,
            orderBy: 'startTime'
        }));
        return ((res.data && res.data.items) || []).filter((e) => e.status !== 'cancelled');
    } catch (err) {
        logger.error(`calendarService: error leyendo eventos del ${dateISO}: ${err.message}`);
        return [];
    }
}

/** Eventos con hora que empiezan a ±15 min de `startTime` ese día. */
async function eventsAt(dateISO, startTime) {
    const [h, m] = String(startTime).split(':').map(Number);
    const target = h * 60 + m;
    return (await listDayEvents(dateISO)).filter((e) => {
        const hm = startHM(e);
        if (!hm) return false;
        const [eh, em] = hm.split(':').map(Number);
        return Math.abs(eh * 60 + em - target) <= 15;
    });
}

/** El evento que el BOT creó para esa clase (para no duplicarlo). Los eventos de Bri nunca se tocan. */
async function findClassEvent(dateISO, startTime) {
    return (await eventsAt(dateISO, startTime)).find(isOurs) || null;
}

function norm(t) {
    return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Enlace de Meet para una clienta en esa clase. Bri crea en su calendario un evento por persona con su Meet
 * (16 dic 2026: el título es el nombre de la persona), así que primero se busca el evento con el nombre de la clienta; si no, cualquier
 * evento de esa hora con enlace (clase grupal).
 */
async function findMeetLink(dateISO, startTime, name = '', otherNames = []) {
    const near = (await eventsAt(dateISO, startTime)).filter((e) => meetLinkOf(e));
    if (!near.length) return '';
    const firstOf = (n) => { const f = norm(n).split(/\s+/)[0]; return f && f.length >= 3 ? f : ''; };
    const who = (e) => norm(`${e.summary || ''} ${(e.attendees || []).map((x) => x.displayName || x.email).join(' ')}`);
    const first = firstOf(name);
    const mine = first ? near.find((e) => who(e).includes(first)) : null;
    if (mine) return meetLinkOf(mine);
    // Los eventos con el nombre de OTRA clienta son personales: su enlace no es para ella.
    const others = otherNames.map(firstOf).filter((f) => f && f !== first);
    const group = near.filter((e) => !others.some((o) => who(e).includes(o)));
    if (!group.length) return '';
    // Sin evento con su nombre: solo se usa un enlace si todos los de esa hora son el MISMO (clase grupal). Si cada
    // persona tiene su propio Meet, no se adivina: mejor que Bri lo mande a que le llegue el enlace de otra persona.
    const distintos = [...new Set(group.map(meetLinkOf))];
    return distintos.length === 1 ? distintos[0] : '';
}

/**
 * 22 dic 2026 (Patricia, Bri Pilates): Bri a veces agenda a mano en su calendario (un evento por persona, con su Meet) y
 * esa clase no está en la base del bot. Antes de decirle a una clienta "no hay cupo" se mira aquí si esa hora ya es suya.
 * Devuelve el evento de BRI (no uno del bot) a ±15 min de esa hora que tenga su nombre, o null.
 * En fácil: antes de decir "está lleno", mirar la agenda de papel de Bri por si ella ya la anotó.
 */
async function findClientEvent(dateISO, startTime, name = '') {
    const first = (norm(name).split(/\s+/)[0] || '').replace(/[^a-z0-9]/g, '');
    if (first.length < 3) return null;
    const who = (e) => norm(`${e.summary || ''} ${e.description || ''} ${(e.attendees || []).map((x) => x.displayName || x.email).join(' ')}`);
    const re = new RegExp(`(^|[^a-z0-9])${first}([^a-z0-9]|$)`);
    return (await eventsAt(dateISO, startTime)).find((e) => !isOurs(e) && re.test(who(e))) || null;
}

async function getEvent(eventId) {
    if (!isConfigured() || !eventId) return null;
    try {
        const res = await withCalendar((calendar) => calendar.events.get({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId }));
        return res.data && res.data.status !== 'cancelled' ? res.data : null;
    } catch (err) {
        if (err.code !== 404 && err.code !== 410) logger.error(`calendarService: error leyendo evento ${eventId}: ${err.message}`);
        return null;
    }
}

/**
 * Escribe en la descripción del evento quiénes reservaron por WhatsApp (sin tocar lo que Bri escribió arriba). Si el
 * evento lo creó el bot, también pone el conteo en el título.
 */
async function syncRoster(eventId, { lines = [], title = '' } = {}) {
    const ev = await getEvent(eventId);
    if (!ev) return { synced: false, missing: true };
    const own = String(ev.description || '').split(ROSTER_MARK)[0].trimEnd();
    const block = lines.length ? `${ROSTER_MARK}\n${lines.join('\n')}` : '';
    const description = [own, block].filter(Boolean).join('\n\n');
    const body = { description };
    if (isOurs(ev) && title) body.summary = title;
    try {
        await withCalendar((calendar) => calendar.events.patch({ calendarId: process.env.GOOGLE_CALENDAR_ID, eventId, requestBody: body }));
        return { synced: true };
    } catch (err) {
        logger.error(`calendarService: error escribiendo reservas en el evento ${eventId}: ${err.message}`);
        return { synced: false, error: err.message };
    }
}

/** Si el evento lo creó el bot y ya nadie viene, se borra; si es de Bri, nunca se borra (solo se limpia la lista). */
async function releaseEvent(eventId) {
    const ev = await getEvent(eventId);
    if (!ev) return { synced: true };
    if (isOurs(ev)) return deleteEvent(eventId);
    return syncRoster(eventId, { lines: [] });
}

/**
 * Le pone enlace de Meet a un evento que no lo tiene (solo con el permiso de la dueña). Devuelve el enlace o ''.
 * Una sola sala por clase: todas las que reservan esa hora entran por el mismo enlace.
 */
async function ensureMeet(eventId) {
    const ev = await getEvent(eventId);
    if (!ev) return '';
    const have = meetLinkOf(ev);
    if (have || !canCreateMeet()) return have;
    try {
        const res = await withCalendar((calendar) => calendar.events.patch({
            calendarId: process.env.GOOGLE_CALENDAR_ID,
            eventId,
            conferenceDataVersion: 1,
            requestBody: { conferenceData: { createRequest: { requestId: `lion-${eventId}-${Date.now()}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }
        }));
        const link = meetLinkOf(res.data);
        if (link) logger.info(`calendarService: Meet creado para el evento ${eventId}`);
        return link;
    } catch (err) {
        logger.warn(`calendarService: no se pudo crear el Meet del evento ${eventId}: ${err.message}`);
        return '';
    }
}

/** Solo pruebas: cliente de Google falso. */
function _setClient(c) { calendarClient = c; calendarClientMode = c ? 'fake' : null; }

/** Solo pruebas: clientes falsos por modo (permiso de la dueña / cuenta de servicio) y aviso falso. */
function _setClientFactory(f, notify = null) {
    clientFactory = f; notifier = notify; calendarClient = null; calendarClientMode = null; calendarClientStamp = null;
    brokenStamp = null; brokenNotifiedStamp = null;
}

module.exports = {
    isConfigured, bookAppointment, getFreeBusy, updateEventTitle, deleteEvent,
    meetLinkOf, startHM, isOurs, listDayEvents, eventsAt, findClassEvent, findClientEvent, findMeetLink, ensureMeet, canCreateMeet, getEvent, syncRoster, releaseEvent, ROSTER_MARK, _setClient,
    withCalendar, isAuthError, authStatus, _setClientFactory
};
