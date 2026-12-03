'use strict';

/**
 * Confirmación de la NOCHE ANTERIOR a la clase de Bri Pilates: a las 7 p. m. cada clienta agendada para mañana recibe
 * "Paso para confirmar tu asistencia de mañana a las 6:00 a. m.", y responde sí o no. Lo que responda lo atiende el
 * agente (handlers/flows/pilates.closedFlows.js): "sí" confirma; "no" pregunta el motivo y reprograma o pasa a Bri.
 * Separado del recordatorio de 30-45 min antes (pilatesReminders.js, apagado por defecto).
 */

const { say } = require('./bot_core');
const { logger } = require('../utils/logger');
const pilatesStore = require('./pilatesStore');
const sessionService = require('./sessionService');
const { sendStaggered, pickRandom } = require('./humanBroadcast');
const CONFIRM_HOUR = Number(process.env.PILATES_CONFIRM_HOUR || 19);

// Bri, 3 dic 2026: a las 7 p. m., con el nombre del estudio y respuesta cerrada sí/no. Unas pocas variantes del saludo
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

function buildDayBeforeMessage(nombre, timeLabel) {
    const first = String(nombre || '').trim().split(/\s+/)[0] || '';
    return `${pickRandom(GREETINGS)(first)}\n*${BUSINESS_NAME}*. Paso para confirmar tu asistencia de mañana a las *${timeLabel}*.\n` +
        'Envíame un *sí* para confirmar o un *no* para reprogramar la clase.';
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

    let totalSent = 0;
    for (const session of sessions) {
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
            await send(sock, jid, buildDayBeforeMessage(booking.name, timeLabel), ctx);
        }, opts);
        totalSent += result.sent;
        logger.info(`pilatesDayBeforeReminders: confirmación pedida a ${result.sent}/${bookings.length} clientas de la sesion ${session.id} (${session.day} ${timeLabel})`);
    }
    return { sessions: sessions.length, sent: totalSent };
}

/**
 * A las 7 p. m. (Bri, 3 dic 2026; PILATES_CONFIRM_HOUR lo cambia): revisa cada 20 minutos si la hora actual cae en
 * esa hora; el dedup por sesion en pilatesStore evita repetir el aviso en el siguiente chequeo.
 */
function startDayBeforeReminders(sock, ctx) {
    const CHECK_INTERVAL_MS = 20 * 60 * 1000;
    setInterval(() => {
        if (new Date().getHours() !== CONFIRM_HOUR) return;
        checkAndSendDayBeforeReminders(sock, ctx).catch(e => logger.error(`pilatesDayBeforeReminders: error corriendo el chequeo: ${e.message}`));
    }, CHECK_INTERVAL_MS);
    logger.info(`pilatesDayBeforeReminders: scheduler iniciado (a las ${CONFIRM_HOUR}:00, revisa cada 20 min)`);
}

module.exports = { checkAndSendDayBeforeReminders, startDayBeforeReminders, buildDayBeforeMessage, timeLabelOf };
