'use strict';

/**
 * Clases que Bri pone A MANO en su Google Calendar (Johan, 22 dic 2026: "aunque ella los agende manualmente, aparezcan…
 * esta es Marta, tiene la mensualidad, hace las validaciones y le envía el link. Siempre a los que estén en el horario").
 *
 * Cada cierto tiempo el bot lee el calendario de Bri de hoy y mañana. Si encuentra una clase suya (un evento de Bri, no
 * del bot) con el nombre de UNA clienta de la lista, la anota en la base del bot como una reserva más. Desde ahí sigue el
 * mismo camino de cualquier clase: cuenta en el cupo y en su paquete, recibe la confirmación de la noche anterior y el
 * enlace de Meet unos minutos antes. Si Bri borra o mueve el evento, la reserva anotada se quita.
 *
 * En fácil: el bot copia a su cuaderno lo que Bri escribió a mano en su agenda, para que nadie se quede sin su aviso.
 * Técnico: sincronización de una vía (Calendar → base), idempotente (id de reserva = cal_<evento>_<fecha>), con baja de
 * lo que desaparece del calendario. Solo toca reservas que él mismo importó.
 *
 * Qué cuenta como clase: evento con hora, que no sea del bot, que tenga enlace de Meet o diga "pilates"/"clase" en el
 * título, y cuyo título o invitados nombren a una sola clienta. Si el nombre coincide con varias, no se adivina: se le
 * avisa a Bri una vez.
 */

const { logger } = require('../utils/logger');

const DOW_KEY = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const PREFIX = 'cal_';

/** "18:00" -> "6:00 p. m." */
function hm12(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    return `${(h % 12) || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

function norm(t) {
    return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
const hasWord = (hay, w) => !!w && new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9 ]/g, '')}([^a-z0-9]|$)`).test(hay);

function realDeps() {
    return {
        calendar: require('./calendarService'),
        store: require('./pilatesStore'),
        roster: require('./pilatesRoster'),
        flow: () => require('../handlers/flows/pilates_clientas.flow')._internal,
        notifyOwner: async () => {},
        now: () => new Date()
    };
}

/** La clienta (fila del roster) que nombra el evento, o { varias } / null. */
function clientFor(ev, rows) {
    const hay = norm(`${ev.summary || ''} ${(ev.attendees || []).map((a) => `${a.displayName || ''} ${a.email || ''}`).join(' ')}`);
    const named = rows.filter((r) => {
        const first = norm(r.nombre).trim().split(/\s+/)[0] || '';
        return first.length >= 3 && hasWord(hay, first);
    });
    if (named.length <= 1) return named[0] ? { row: named[0] } : null;
    const full = named.filter((r) => hasWord(hay, norm(r.nombre).trim().replace(/\s+/g, ' ')));
    if (full.length === 1) return { row: full[0] };
    return { varias: named.map((r) => String(r.nombre).trim()) };
}

function looksLikeClass(cal, ev) {
    if (!ev || ev.status === 'cancelled' || cal.isOurs(ev) || !cal.startHM(ev)) return false;
    return !!cal.meetLinkOf(ev) || /pilates|clase/i.test(norm(ev.summary));
}

function endHM(ev, start) {
    const dt = ev.end && ev.end.dateTime;
    if (dt) {
        const d = new Date(new Date(dt).getTime() - 5 * 3600e3);
        return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    }
    const [h, m] = start.split(':').map(Number);
    return `${String((h + 1) % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Pone al día UN día. Devuelve { importadas, quitadas, sinIdentificar }.
 * `avisados` (Set) evita repetirle a Bri el mismo aviso.
 */
async function syncDay(dateIso, deps = null, avisados = new Set()) {
    const d = deps || realDeps();
    const out = { importadas: [], quitadas: [], sinIdentificar: [] };
    if (!d.calendar.isConfigured()) return out;
    const events = (await d.calendar.listDayEvents(dateIso)).filter((e) => looksLikeClass(d.calendar, e));
    const rows = (await d.roster.getRosterRows()) || [];
    const now = d.now();
    const vivos = new Set();

    for (const ev of events) {
        const start = d.calendar.startHM(ev);
        const id = `${PREFIX}${ev.id}_${dateIso}`;
        vivos.add(id);
        if (new Date(`${dateIso}T${start}:00`) <= now) continue; // ya empezó: no se toca
        const who = clientFor(ev, rows);
        if (!who) continue;
        if (who.varias) {
            out.sinIdentificar.push(ev.summary || '');
            const k = `varias:${id}`;
            if (!avisados.has(k)) {
                avisados.add(k);
                try { await d.notifyOwner(`📅 En tu calendario hay una clase el ${dateIso} a las ${hm12(start)} ("${String(ev.summary || '').slice(0, 60)}") y tengo varias clientas con ese nombre (${who.varias.slice(0, 4).join(', ')}). Ponle el nombre completo al evento para que le mande su confirmación y su enlace 🙏`); } catch (_) { /* best-effort */ }
            }
            continue;
        }
        const row = who.row;
        const nombre = String(row.nombre).trim();
        const jid = row.telefono ? d.roster.phoneToJid(row.telefono) : d.roster.rowJid(row);
        if (!jid) continue;
        const jids = [...new Set([jid, d.roster.rowJid(row)].filter(Boolean))];
        if (d.store.getBookingById(id)) {
            const b = d.store.getBookingById(id);
            if (['pendiente', 'confirmada'].includes(b.status)) continue; // ya estaba
        }
        // ¿Ya la tiene el bot a esa misma hora (agendada por ella o por la asistente)? Entonces no hay nada que copiar.
        const delDia = [].concat(...jids.map((j) => d.store.getBookingsForJidBetween(j, dateIso, dateIso) || []));
        if (delDia.some((b) => b.start_time === start)) continue;

        const dayKey = DOW_KEY[new Date(`${dateIso}T12:00:00`).getDay()];
        const session = d.store.ensureRoom(dayKey, dateIso, start, endHM(ev, start)); // la puso Bri: entra aunque esté llena
        if (!session || !d.store.incrementSessionCount(session.id)) continue;
        d.store.saveBooking({
            id, jid, name: nombre, phone: row.telefono || '', day: dayKey, timeLabel: start,
            status: 'confirmada', sessionId: session.id, calendarSynced: true, calendarEventId: ev.id, isCortesia: false
        });
        try { d.store.recordEvent('importada_calendario', { jid, name: nombre, detail: `${dateIso} ${start}` }); } catch (_) { /* solo registro */ }
        out.importadas.push(`${nombre} ${dateIso} ${start}`);
        logger.info(`pilatesCalendarImport: clase de ${nombre} ${dateIso} ${start} copiada del calendario de Bri`);

        // Validaciones (Johan): ¿tiene paquete con clases? ¿tenía otra clase ese día en el bot (¿era un cambio?)?
        const notas = [];
        try {
            const credit = await d.roster.getClientCredit(jid);
            if (credit && credit.allotment > 0 && credit.usedThisMonth > credit.allotment) notas.push(`ya pasó su paquete (${credit.usedThisMonth} de ${credit.allotment})`);
        } catch (_) { /* sin dato de paquete */ }
        const otras = delDia.filter((b) => b.start_time !== start).map((b) => hm12(b.start_time));
        if (otras.length) notas.push(`en el bot también tiene clase ese día a las ${otras.join(', ')}; si era un cambio, dime "pásale a ${nombre.split(/\s+/)[0]} la clase de las ${otras[0]} para las ${hm12(start)}"`);
        if (notas.length) {
            try { await d.notifyOwner(`📅 Copié de tu calendario la clase de *${nombre}* (${dateIso}, ${hm12(start)}) para mandarle su confirmación y su enlace. Una nota: ${notas.join('; ')}.`); } catch (_) { /* best-effort */ }
        }
    }

    // Lo que el bot copió y Bri ya quitó o movió en su calendario: se da de baja (solo lo importado, nunca otras reservas).
    for (const s of d.store.getSessionsForDate(dateIso) || []) {
        for (const b of d.store.getBookingsForSession(s.id) || []) {
            if (!String(b.id).startsWith(PREFIX) || vivos.has(b.id)) continue;
            if (new Date(`${dateIso}T${s.start_time}:00`) <= now) continue;
            d.store.cancelBooking(b.id);
            try { await d.flow().releaseBooking({ ...b, session_id: s.id }); } catch (e) { logger.warn(`pilatesCalendarImport: liberar ${b.id}: ${e.message}`); }
            out.quitadas.push(`${b.name} ${dateIso} ${s.start_time}`);
        }
    }
    return out;
}

function isoOf(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Hoy y mañana. */
async function syncUpcoming(deps = null, avisados = new Set()) {
    const d = deps || realDeps();
    const now = d.now();
    const res = [];
    for (let i = 0; i < 2; i++) {
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, 12);
        res.push(await syncDay(isoOf(day), d, avisados));
    }
    return res;
}

/** Cada 10 minutos (antes de la confirmación de la noche y del enlace, que van sobre la base). */
function startCalendarImport(notifyOwner) {
    const avisados = new Set();
    const deps = { ...realDeps(), notifyOwner: async (t) => notifyOwner(t) };
    const tick = () => syncUpcoming(deps, avisados).catch((e) => logger.error(`pilatesCalendarImport: ${e.message}`));
    setTimeout(tick, 30 * 1000);
    setInterval(tick, 10 * 60 * 1000);
    logger.info('pilatesCalendarImport: clases puestas a mano en el calendario de Bri → base del bot (cada 10 min)');
}

module.exports = { syncDay, syncUpcoming, startCalendarImport, clientFor, looksLikeClass, PREFIX };
