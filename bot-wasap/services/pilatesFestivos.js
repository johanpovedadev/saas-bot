'use strict';

/**
 * Festivos en Bri Pilates (20 dic 2026, Johan): Bri normalmente no da clase en festivo. Si varias personas lo piden
 * (p. ej. 2 o más), ella decide abrir ese día. Este módulo dice si un festivo está cerrado, cuenta quién lo ha pedido
 * y guarda cuando Bri lo abre o lo vuelve a cerrar desde su chat ("el 25 sí abro").
 *
 * Se guarda en el registro de eventos de pilatesStore (tipos festivo_pedido / festivo_abierto / festivo_cerrado), sin
 * tabla nueva. PILATES_FESTIVOS=0 apaga el manejo de festivos (vuelven a ser días normales).
 */

const festivos = require('./festivosColombia');
const store = require('./pilatesStore');

/**
 * Días que Bri cierra del todo (23 dic 2026, Johan: que el bot no agende el 24, 25, 31 y 1): ni por aforo. Módulo
 * genérico de agentes de citas (services/diasCerrados.js); aquí se conecta con la base y la ficha de Bri. Un día
 * cerrado gana sobre el festivo: no se ofrece, no se anota a nadie y se ofrece otro día.
 */
const cierres = require('./diasCerrados').create({
    store,
    card: () => require('../v2/businessCard').load()
});

const enabled = () => process.env.PILATES_FESTIVOS !== '0';
const REQ_WINDOW_MS = 60 * 86400000; // los pedidos de un festivo se cuentan en los últimos 60 días

function holidayName(dateIso) { return enabled() ? festivos.holidayName(dateIso) : ''; }

function eventsFor(dateIso, types) {
    return (store.getEventsSince(Date.now() - 400 * 86400000) || []).filter((e) => types.includes(e.type) && e.detail === dateIso);
}

/** ¿Bri abrió ese festivo? Cuenta la última decisión (abrir o cerrar). */
function isOpened(dateIso) {
    const evs = eventsFor(dateIso, ['festivo_abierto', 'festivo_cerrado']);
    return !!evs.length && evs[evs.length - 1].type === 'festivo_abierto';
}

/** Nombre del festivo si ese día NO hay clase por festivo (no lo abrió Bri); '' si es día de clase normal. */
function closedHoliday(dateIso) {
    const n = holidayName(dateIso);
    // 23 dic 2026 (Bri: "el 25 no dicto en la mañana, solo en la noche"): si Bri cerró solo una parte de un festivo, ya
    // decidió ese día; la parte que abre va con el horario normal, no por aforo.
    if (n && cierres.partial(dateIso)) return '';
    return n && !isOpened(dateIso) ? n : '';
}

/** Motivo si Bri cierra del todo ese día ("Nochebuena"); '' si no. */
function closedDay(dateIso) { return cierres.closedDay(dateIso); }

/** Motivo si a esa hora ("HH:MM") Bri no da clase: el día entero cerrado o esa jornada cerrada; '' si sí hay. */
function closedAt(dateIso, hhmm) { return cierres.closedAt(dateIso, hhmm); }

/** { motivo, jornada } si ese día Bri cierra solo la mañana o la tarde; null si no. */
function partialClosure(dateIso) { return cierres.partial(dateIso); }

/** ¿Ese día no hay cupos? Por día cerrado o por festivo que Bri no abrió. */
function noClass(dateIso) { return !!(closedDay(dateIso) || closedHoliday(dateIso)); }

function openHoliday(dateIso, by = null) { return store.recordEvent('festivo_abierto', { jid: by, detail: dateIso }); }
function closeHoliday(dateIso, by = null) { return store.recordEvent('festivo_cerrado', { jid: by, detail: dateIso }); }

/** Anota que alguien pidió clase ese festivo y devuelve los nombres de quienes lo han pedido (sin repetir). */
function recordRequest(dateIso, { jid, name } = {}) {
    const ya = eventsFor(dateIso, ['festivo_pedido']).some((e) => e.jid && e.jid === jid);
    if (!ya) store.recordEvent('festivo_pedido', { jid, name: name || null, detail: dateIso });
    return requesters(dateIso);
}

function requesters(dateIso) {
    const since = Date.now() - REQ_WINDOW_MS;
    const seen = new Set();
    const out = [];
    for (const e of eventsFor(dateIso, ['festivo_pedido'])) {
        if (e.at < since) continue;
        const key = e.jid || e.name;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(e.name || String(e.jid || '').split('@')[0]);
    }
    return out;
}

/** Quiénes lo pidieron, con su chat (para avisarles si Bri abre ese día). */
function requesterChats(dateIso) {
    const since = Date.now() - REQ_WINDOW_MS;
    const seen = new Set();
    return eventsFor(dateIso, ['festivo_pedido']).filter((e) => e.at >= since && e.jid && !seen.has(e.jid) && seen.add(e.jid))
        .map((e) => ({ jid: e.jid, name: e.name || '' }));
}

/**
 * Aforo de una clase en festivo (Johan, 22 dic 2026: "solo se trabaja por aforo; si se llena el cupo se dicta la clase").
 * Es el cupo de una clase del horario (hoy 6).
 */
function aforo() {
    try {
        const caps = (store.getScheduleSlots() || []).map((x) => Number(x.capacity)).filter((n) => n > 0);
        return caps.length ? Math.max(...caps) : 6;
    } catch (_) { return 6; }
}

module.exports = {
    holidayName, closedHoliday, isOpened, openHoliday, closeHoliday, recordRequest, requesters, requesterChats, aforo, enabled,
    closedDay, closedAt, partialClosure, noClass, closeDay: cierres.close, reopenDay: cierres.reopen, upcomingClosedDays: cierres.upcoming
};
