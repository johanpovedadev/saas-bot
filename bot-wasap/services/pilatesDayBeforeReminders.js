'use strict';

/**
 * Confirmación de la NOCHE ANTERIOR a la clase de Bri Pilates: entre 7:00 y 7:30 p. m. (hora al azar cada día) cada clienta agendada para mañana recibe
 * "Mañana te espero en Bri Pilates a las 6:00 a. m. ¿Me confirmas? Escríbeme un sí o un 👍 y listo" (desde el 21 dic 2026), y responde. Lo que responda lo atiende el
 * agente (handlers/flows/pilates.closedFlows.js): "sí" confirma; "no" pregunta el motivo y reprograma o pasa a Bri.
 * Separado del recordatorio de 30-45 min antes (pilatesReminders.js, apagado por defecto).
 */

const { say } = require('./bot_core');
const { logger } = require('../utils/logger');
const pilatesStore = require('./pilatesStore');
const sessionService = require('./sessionService');
const { sendStaggered, pickRandom } = require('./humanBroadcast');
const daily = require('./randomDailyTime');
const CONFIRM_FROM = process.env.PILATES_CONFIRM_FROM || '19:00';
const CONFIRM_TO = process.env.PILATES_CONFIRM_TO || '19:30';
const CHECK_EVERY_MS = 60 * 1000;

// Bri, 3 dic 2026: en la noche (entre 7:00 y 7:30 p. m.), con el nombre del estudio y respuesta cerrada sí/no. Unas pocas variantes del saludo
// para que no salga el mismo texto idéntico a todas (WhatsApp marca como spam los envíos masivos iguales).
const BUSINESS_NAME = 'Bri Pilates – Movimiento Consciente';
const GREETINGS = [
    (n) => `Buenas noches${n ? `, ${n}` : ''} 🌙`,
    (n) => `Hola${n ? ` ${n}` : ''}, buenas noches 🌙`,
    (n) => `Buenas noches${n ? ` ${n}` : ''} ✨`
];

/** "06:00" -> "6:00 a. m." (igual que el agente). */
function timeLabelOf(start) {
    const [hh, mm] = String(start).split(':').map(Number);
    if (Number.isNaN(hh)) return String(start);
    return `${(hh % 12) || 12}:${String(mm || 0).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}

function localIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Clases redondas que se celebran (21 dic 2026, Johan: "felicitarlos porque llevan tantas clases"). Solo en estas, para
// que no se vuelva repetitivo.
const MILESTONES = new Set([5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 150, 200]);

/**
 * 21 dic 2026 (Johan: "¿será que está muy robótico, estresante?"): antes decía "Paso para confirmar tu asistencia…
 * Envíame un sí para confirmar o un no para reprogramar la clase". Ahora es corto y cálido, confirmar cuesta una palabra
 * o un 👍 escrito (una reacción al mensaje no le llega al bot), y en las clases redondas la felicita. `numero` = qué clase es para ella (la de mañana incluida).
 */
function buildDayBeforeMessage(nombre, timeLabel, numero = 0) {
    const first = String(nombre || '').trim().split(/\s+/)[0] || '';
    const hito = MILESTONES.has(numero) ? `\n🎉 Mañana es tu clase número ${numero}, ¡qué constancia!` : '';
    return `${pickRandom(GREETINGS)(first)}\nMañana te espero en *${BUSINESS_NAME}* a las *${timeLabel}* 🧘‍♀️${hito}\n` +
        '¿Me confirmas? Escríbeme un *sí* o un 👍 y listo. Si no puedes, dime y la movemos 😊';
}

/** Qué clase es la de mañana para ella: sus reservas activas hasta mañana (con todos sus identificadores). */
async function classNumber(booking, tomorrowIso) {
    let jids = [booking.jid];
    try { jids = (await require('./pilatesRoster').clientJids(booking.jid)) || jids; } catch (_) { /* con su jid */ }
    const seen = new Set();
    let n = 0;
    for (const j of jids) {
        for (const b of pilatesStore.getBookingsByJid(j) || []) {
            if (seen.has(b.id) || !['pendiente', 'confirmada'].includes(b.status)) continue;
            seen.add(b.id);
            const s = b.session_id ? pilatesStore.getSessionById(b.session_id) : null;
            if (s && s.date_iso <= tomorrowIso) n++;
        }
    }
    return n;
}

/**
 * Busca las sesiones de MAÑANA con reservas que aun no recibieron el aviso y le pide a cada clienta que confirme,
 * en orden aleatorio y espaciado (nunca todo de una: mismo mecanismo de la campaña de sábados). Deja en su chat la
 * pregunta abierta (userSession.briAgent.confirmar) para que el agente entienda el "sí" o el "no" que responda.
 * `opts` permite overridear el rango de espera, el envío y el reloj (pruebas).
 */
async function checkAndSendDayBeforeReminders(sock, ctx, opts = {}) {
    const now = opts.now ? opts.now() : new Date();
    const send = opts.say || say;
    const tomorrowIso = localIso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12));
    const sessions = pilatesStore.getSessionsForDate(tomorrowIso);
    if (sessions.length === 0) return { sessions: 0, sent: 0 };
    // 23 dic 2026: si Bri cierra mañana (fiestas), o esa jornada, no se pide confirmación de una clase que no va a
    // haber. Quien tenía clase ahí se lo dijo el asistente a Bri cuando cerró (pilates.owner.agent.js#accionCerrarDia).
    const festivos = require('./pilatesFestivos');
    const cerrado = festivos.closedDay(tomorrowIso);
    if (cerrado) {
        logger.info(`pilatesDayBeforeReminders: mañana (${tomorrowIso}) Bri cierra (${cerrado}); no se piden confirmaciones`);
        return { sessions: sessions.length, sent: 0, cerrado };
    }

    let totalSent = 0;
    for (const session of sessions) {
        if (festivos.closedAt(tomorrowIso, session.start_time)) {
            logger.info(`pilatesDayBeforeReminders: ${tomorrowIso} ${session.start_time} está en la jornada que Bri cierra; sin confirmación`);
            continue;
        }
        const bookings = pilatesStore.getBookingsForSession(session.id);
        // Marcar ANTES de enviar: la ventana dura una hora y sendStaggered puede tardar más que el intervalo de
        // chequeo; así el siguiente chequeo no repite el aviso.
        pilatesStore.markSessionDayBeforeReminded(session.id);
        if (bookings.length === 0) continue;
        const timeLabel = timeLabelOf(session.start_time);
        const result = await sendStaggered(bookings, async (booking) => {
            const jid = booking.jid;
            if (ctx.sessions && !ctx.sessions[jid]) sessionService.resetChat(jid, ctx);
            const us = ctx.sessions && ctx.sessions[jid];
            if (us) {
                us.briAgent = us.briAgent || {};
                us.briAgent.confirmar = { step: 'si_no', bookingId: booking.id, fecha: tomorrowIso, hora: session.start_time, nombre: booking.name || '' };
            }
            let numero = 0;
            try { numero = await classNumber(booking, tomorrowIso); } catch (_) { numero = 0; }
            await send(sock, jid, buildDayBeforeMessage(booking.name, timeLabel, numero), ctx);
        }, opts);
        totalSent += result.sent;
        logger.info(`pilatesDayBeforeReminders: confirmación pedida a ${result.sent}/${bookings.length} clientas de la sesion ${session.id} (${session.day} ${timeLabel})`);
    }
    return { sessions: sessions.length, sent: totalSent };
}

/**
 * Entre 7:00 y 7:30 p. m., a una hora distinta cada día (PILATES_CONFIRM_FROM / PILATES_CONFIRM_TO). Revisa cada
 * minuto; sale una vez al día y el dedup por sesión en pilatesStore evita repetir el aviso.
 */
function startDayBeforeReminders(sock, ctx) {
    // Cada día a una hora distinta dentro de la franja (Johan, 5 dic 2026: "entre 7 y 7 y media").
    setInterval(() => {
        if (!daily.isDue(ctx, 'pilates-confirmacion', new Date(), CONFIRM_FROM, CONFIRM_TO)) return;
        checkAndSendDayBeforeReminders(sock, ctx).catch(e => logger.error(`pilatesDayBeforeReminders: error corriendo el chequeo: ${e.message}`));
    }, CHECK_EVERY_MS);
    logger.info(`pilatesDayBeforeReminders: confirmación cada día a una hora al azar entre ${CONFIRM_FROM} y ${CONFIRM_TO}`);
}

module.exports = { checkAndSendDayBeforeReminders, startDayBeforeReminders, buildDayBeforeMessage, timeLabelOf, classNumber };
