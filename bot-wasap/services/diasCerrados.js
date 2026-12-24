'use strict';

/**
 * Días en que el negocio CIERRA DEL TODO (23 dic 2026, Johan: "que el bot de Bri no agende el 24, 25, 31 y 1").
 * Sirve para cualquier agente de citas (estudio, consultorio, barbería…), no solo para Bri.
 *
 * En fácil: es la lista de "ese día no abrimos". No es lo mismo que un festivo:
 *  - Festivo (services/festivosColombia.js + pilatesFestivos.js): normalmente no hay clase, pero se abre si se completa
 *    el grupo (aforo). La persona queda anotada.
 *  - Día cerrado (este módulo): no hay nada, ni por aforo. El bot no lo ofrece, no anota a nadie y ofrece otro día.
 *
 * De dónde sale un día cerrado (gana la decisión más reciente de la dueña):
 *  1. La dueña lo dice desde su chat ("el 24 y el 31 no abro", "al final el 31 sí abro"). Se guarda en el registro de
 *     eventos del negocio (tipos dia_cerrado / dia_reabierto), sin tabla nueva.
 *  2. La ficha del negocio (config/fichas/<negocio>.json), bloque "cierres". Llega APAGADO ("activo": false) hasta que
 *     la dueña confirme los días (regla 11 del ecosistema: lo nuevo llega apagado):
 *       "cierres": { "activo": false, "fechas": [ { "fecha": "2026-12-24", "motivo": "Nochebuena", "jornada_cerrada": "tarde" }, "2026-12-31" ] }
 *
 * Cierre de media jornada (23 dic 2026, Bri: "el 24 solo en la mañana, el 25 solo en la noche"): "jornada_cerrada" dice
 * qué parte del día no abre: "manana" (horas antes de las 12:00) o "tarde" (de las 12:00 en adelante). Sin ese campo,
 * cierra todo el día. La parte que sí abre funciona normal, aunque el día sea festivo: la dueña ya decidió ese día.
 *
 * Sin red ni dependencias nuevas.
 */

const festivosCo = require('./festivosColombia');

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = ['dia_cerrado', 'dia_reabierto'];
const FECHAS_CONOCIDAS = { '12-24': 'Nochebuena', '12-31': 'Fin de año' };
const JORNADAS = ['manana', 'tarde'];

const isIso = (f) => ISO.test(String(f || ''));

/** "manana" o "tarde"; null si no es una jornada conocida (= todo el día). Acepta "mañana" y "noche". */
function normJornada(j) {
    const t = String(j || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (t === 'manana') return 'manana';
    if (t === 'tarde' || t === 'noche') return 'tarde';
    return null;
}

/** A qué jornada pertenece una hora "HH:MM": antes de las 12:00 es mañana; de ahí en adelante, tarde. */
function jornadaOf(hhmm) {
    const h = Number(String(hhmm || '').split(':')[0]);
    if (!Number.isFinite(h)) return null;
    return h < 12 ? 'manana' : 'tarde';
}

/** Un nombre amable para el día: el del festivo, Nochebuena / Fin de año, o "cierre". */
function defaultReason(dateIso) {
    if (!isIso(dateIso)) return 'cierre';
    return festivosCo.holidayName(dateIso) || FECHAS_CONOCIDAS[dateIso.slice(5)] || 'cierre';
}

/** Map 'YYYY-MM-DD' -> { motivo, jornada } de la ficha (jornada null = todo el día). Vacío si está apagado. */
function cardClosures(card) {
    const c = card && card.cierres;
    const out = new Map();
    if (!c || c.activo !== true || !Array.isArray(c.fechas)) return out;
    for (const x of c.fechas) {
        const f = typeof x === 'string' ? x : x && x.fecha;
        if (!isIso(f)) continue;
        const obj = x && typeof x === 'object' ? x : {};
        out.set(f, { motivo: String(obj.motivo || '').trim() || defaultReason(f), jornada: normJornada(obj.jornada_cerrada) });
    }
    return out;
}

function addDays(dateIso, n) {
    const d = new Date(`${dateIso}T12:00:00`);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Días cerrados de UN negocio.
 * @param {object} deps
 * @param {{recordEvent: Function, getEventsSince: Function}} deps.store  registro de eventos de ese negocio
 * @param {Function} deps.card  devuelve la ficha de ese negocio (o null)
 */
function create({ store, card }) {
    const safeCard = () => { try { return card ? card() : null; } catch (_) { return null; } };

    /** La última decisión de la dueña por fecha (detail = "YYYY-MM-DD" o "YYYY-MM-DD|tarde"). */
    function ownerDecisions() {
        const out = new Map();
        for (const e of store.getEventsSince(Date.now() - 400 * 86400000) || []) {
            if (!TYPES.includes(e.type)) continue;
            const [fecha, jornada] = String(e.detail || '').split('|');
            if (isIso(fecha)) out.set(fecha, { type: e.type, motivo: e.name, jornada: normJornada(jornada) }); // gana la última
        }
        return out;
    }

    function resolve(dateIso, decisions, fromCard) {
        const dec = decisions.get(dateIso);
        if (dec) return dec.type === 'dia_cerrado' ? { motivo: dec.motivo || defaultReason(dateIso), jornada: dec.jornada } : null;
        return fromCard.get(dateIso) || null;
    }

    /** { motivo, jornada } si ese día cierra (jornada null = todo el día; "manana"/"tarde" = solo esa parte), o null. */
    function closure(dateIso) {
        if (!isIso(dateIso)) return null;
        return resolve(dateIso, ownerDecisions(), cardClosures(safeCard()));
    }

    /** Motivo si ese día el negocio cierra TODO el día ("Nochebuena"); '' si abre, aunque sea media jornada. */
    function closedDay(dateIso) {
        const c = closure(dateIso);
        return c && !c.jornada ? c.motivo : '';
    }

    /** Motivo si a esa hora ("HH:MM") no hay atención: todo el día cerrado o esa jornada cerrada; '' si sí hay. */
    function closedAt(dateIso, hhmm) {
        const c = closure(dateIso);
        if (!c) return '';
        if (!c.jornada) return c.motivo;
        return jornadaOf(hhmm) === c.jornada ? c.motivo : '';
    }

    /** { motivo, jornada } si ese día cierra solo una parte; null si no. */
    function partial(dateIso) {
        const c = closure(dateIso);
        return c && c.jornada ? c : null;
    }

    /** La dueña cierra ese día (todo, o solo la "manana" / "tarde"). Devuelve el motivo con que quedó. */
    function close(dateIso, { by = null, motivo = '', jornada = null } = {}) {
        const m = String(motivo || '').trim() || defaultReason(dateIso);
        const j = normJornada(jornada);
        store.recordEvent('dia_cerrado', { jid: by, name: m, detail: j ? `${dateIso}|${j}` : dateIso });
        return m;
    }

    /** La dueña vuelve a abrir ese día (si era festivo, vuelve a quedar como festivo: por aforo). */
    function reopen(dateIso, { by = null } = {}) {
        store.recordEvent('dia_reabierto', { jid: by, detail: dateIso });
    }

    /** Días con cierre desde `fromIso` y los `days` siguientes: [{ fecha, motivo, jornada }]. */
    function upcoming(fromIso, days = 60) {
        const decisions = ownerDecisions();
        const fromCard = cardClosures(safeCard());
        const out = [];
        for (let i = 0; i <= days; i++) {
            const f = addDays(fromIso, i);
            const c = resolve(f, decisions, fromCard);
            if (c) out.push({ fecha: f, motivo: c.motivo, jornada: c.jornada });
        }
        return out;
    }

    return { closure, closedDay, closedAt, partial, close, reopen, upcoming };
}

/** "en la mañana" / "en la tarde" para los mensajes. */
const jornadaLabel = (j) => (j === 'manana' ? 'en la mañana' : j === 'tarde' ? 'en la tarde' : '');

module.exports = { create, cardClosures, defaultReason, jornadaOf, normJornada, jornadaLabel, JORNADAS };
