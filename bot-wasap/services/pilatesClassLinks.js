'use strict';

/**
 * Enlace de la clase por WhatsApp (Bri, 16 dic 2026: "necesito que el robot les envíe el link de acceso cuando tienen
 * clase").
 *
 * Unos 10 minutos antes de cada clase con reservas, el bot busca en el Google Calendar de Bri el evento de esa clase,
 * saca el enlace de Meet y se lo manda a cada clienta que reservó. Si la clase no tiene enlace en el calendario, le
 * avisa a Bri una sola vez para que lo mande ella (nadie se queda esperando sin saber).
 *
 * En fácil: es el portero que, un ratito antes de la clase, le pasa la llave a cada una de las que reservaron.
 * Técnico: tarea programada (scheduler) con ventana de tiempo + marca de "ya enviado" (idempotencia) para no repetir.
 */

const { logger } = require('../utils/logger');

const VARIANTS = [
    (n, h, l) => `¡Hola${n ? ` ${n}` : ''}! 🧘‍♀️ Tu clase de las *${h}* empieza en unos minutos. Entra aquí 👉 ${l}\nTen a mano tu mat y agua 💧`,
    (n, h, l) => `${n ? `${n}, ya` : 'Ya'} casi empieza tu clase de las *${h}* ✨ Este es el enlace para entrar: ${l}\n¡Nos vemos!`,
    (n, h, l) => `¡Lista${n ? ` ${n}` : ''}! 💪 Tu clase de las *${h}* arranca pronto. Entra por aquí: ${l}`
];

function firstName(name) {
    return String(name || '').trim().split(/\s+/)[0] || '';
}

function buildLinkMessage(name, hora, link, pick = Math.random) {
    return VARIANTS[Math.floor(pick() * VARIANTS.length) % VARIANTS.length](firstName(name), hora, link);
}

/** Sin enlace en el calendario: que la clienta sepa que Bri se lo manda (no se queda esperando sin saber). */
function buildNoLinkMessage(name, hora) {
    const n = firstName(name);
    return `¡Hola${n ? ` ${n}` : ''}! 🧘‍♀️ Tu clase de las *${hora}* empieza en unos minutos. En un momento *Bri* te manda el enlace para entrar 🙏`;
}

function realDeps() {
    return {
        store: require('./pilatesStore'),
        calendar: require('./calendarService'),
        say: (...a) => require('./bot_core').say(...a),
        timeLabel: (start) => require('./pilatesReminders').labelForStartTime(start),
        wait: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => Date.now()
    };
}

/**
 * Revisa las clases que empiezan entre `min` y `max` minutos desde ahora y manda el enlace.
 * `notifyOwner(text)` avisa a Bri cuando la clase no tiene enlace en su calendario.
 */
async function checkAndSendLinks(sock, ctx, { notifyOwner = async () => {}, min = 4, max = 12, deps = null } = {}) {
    const d = deps || realDeps();
    const sessions = d.store.getSessionsNeedingLink(min, max, d.now());
    let sent = 0;
    for (const session of sessions) {
        const bookings = d.store.getBookingsForSession(session.id);
        d.store.markSessionLinkSent(session.id); // primero se marca: aunque algo falle, nunca se manda dos veces
        if (!bookings.length) continue;
        const hora = d.timeLabel(session.start_time);
        // El enlace de cada clienta: su evento en el calendario de Bri, si no el de la clase (el del bot, si Bri le puso
        // Meet), y si no el enlace fijo de Bri (PILATES_MEET_LINK) si lo tiene.
        // 16 dic 2026 (Johan): una clase = una sala de Meet para todas las que vienen a esa hora, creada por el bot. Si
        // el bot aún no puede crear Meet, se usa el de Bri (su evento por persona, o uno solo de esa hora) o su enlace fijo.
        const classLink = session.calendar_event_id ? await d.calendar.ensureMeet(session.calendar_event_id) : '';
        const links = [];
        for (const b of bookings) {
            // 22 dic 2026: una clase que Bri puso a mano (copiada de su calendario) va con el Meet de SU evento.
            let propio = '';
            if (String(b.id).startsWith('cal_') && b.calendar_event_id && d.calendar.getEvent) {
                try { propio = d.calendar.meetLinkOf(await d.calendar.getEvent(b.calendar_event_id)) || ''; } catch (_) { propio = ''; }
            }
            links.push(propio || classLink
                || (await d.calendar.findMeetLink(session.date_iso, session.start_time, b.name, bookings.map((x) => x.name)))
                || process.env.PILATES_MEET_LINK || '');
        }
        const sinEnlace = bookings.filter((_, i) => !links[i]);
        if (sinEnlace.length) {
            const quien = sinEnlace.map((b) => `• ${b.name || 'Sin nombre'}`).join('\n');
            try {
                await notifyOwner(`⚠️ La clase de hoy a las *${hora}* no tiene enlace de Meet en tu calendario para:\n${quien}\nYa le dije que se lo mandas en un momento; envíaselo tú, por favor 🙏`);
            } catch (e) { logger.error(`pilatesClassLinks: no pude avisar a Bri: ${e.message}`); }
            logger.warn(`pilatesClassLinks: ${sinEnlace.length} clienta(s) de la sesion ${session.id} sin enlace de Meet; se le avisó a Bri`);
        }
        for (const [i, b] of bookings.entries()) {
            const link = links[i];
            try {
                if (sent > 0) await d.wait(2000 + Math.floor(Math.random() * 4000)); // espaciado corto: no se ve como ráfaga
                // 22 dic 2026 (Martha): sin enlace, la clienta no recibía nada y se quedaba esperando sin saber. Ahora se
                // le dice que Bri se lo manda (a Bri ya se le avisó arriba).
                await d.say(sock, b.jid, link ? buildLinkMessage(b.name, hora, link) : buildNoLinkMessage(b.name, hora), ctx);
                sent++;
            } catch (e) {
                logger.error(`pilatesClassLinks: error mandando el enlace a ${b.jid}: ${e.message}`);
            }
        }
        logger.info(`pilatesClassLinks: enlace de la clase ${session.date_iso} ${session.start_time} enviado a ${links.filter(Boolean).length}/${bookings.length} clienta(s)`);
    }
    return { sessions: sessions.length, sent };
}

function startClassLinks(sock, ctx, notifyOwner) {
    const tick = () => checkAndSendLinks(sock, ctx, { notifyOwner }).catch((e) => logger.error(`pilatesClassLinks: ${e.message}`));
    setInterval(tick, 60 * 1000);
    logger.info('pilatesClassLinks: envío del enlace de Meet activo (revisa cada minuto, ~10 min antes de cada clase)');
}

module.exports = { checkAndSendLinks, startClassLinks, buildLinkMessage, buildNoLinkMessage };
