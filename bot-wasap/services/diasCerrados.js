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
 *       "cierres": { "activo": false, "fechas": [ { "fecha": "2026-12-24", "motivo": "Nochebuena" }, "2026-12-31" ] }
 *
 * Sin red ni dependencias nuevas.
 */

const festivosCo = require('./festivosColombia');

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = ['dia_cerrado', 'dia_reabierto'];
const FECHAS_CONOCIDAS = { '12-24': 'Nochebuena', '12-31': 'Fin de año' };

const isIso = (f) => ISO.test(String(f || ''));

/** Un nombre amable para el día: el del festivo, Nochebuena / Fin de año, o "cierre". */
function defaultReason(dateIso) {
    if (!isIso(dateIso)) return 'cierre';
    return festivosCo.holidayName(dateIso) || FECHAS_CONOCIDAS[dateIso.slice(5)] || 'cierre';
}

/** Map 'YYYY-MM-DD' -> motivo, de la ficha. Vacío si el bloque "cierres" no está o está apagado. */
function cardClosures(card) {
    const c = card && card.cierres;
    const out = new Map();
    if (!c || c.activo !== true || !Array.isArray(c.fechas)) return out;
    for (const x of c.fechas) {
        const f = typeof x === 'string' ? x : x && x.fecha;
        if (!isIso(f)) continue;
        out.set(f, (x && typeof x === 'object' && String(x.motivo || '').trim()) || defaultReason(f));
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

    /** La última decisión de la dueña por fecha: Map 'YYYY-MM-DD' -> evento (una sola lectura del registro). */
    function ownerDecisions() {
        const out = new Map();
        for (const e of store.getEventsSince(Date.now() - 400 * 86400000) || []) {
            if (TYPES.includes(e.type) && isIso(e.detail)) out.set(e.detail, e); // vienen en orden: gana la última
        }
        return out;
    }

    function resolve(dateIso, decisions, fromCard) {
        const dec = decisions.get(dateIso);
        if (dec) return dec.type === 'dia_cerrado' ? (dec.name || defaultReason(dateIso)) : '';
        return fromCard.get(dateIso) || '';
    }

    /** Motivo si ese día el negocio cierra del todo ("Nochebuena"); '' si abre (o puede abrir por aforo). */
    function closedDay(dateIso) {
        if (!isIso(dateIso)) return '';
        return resolve(dateIso, ownerDecisions(), cardClosures(safeCard()));
    }

    /** La dueña cierra ese día. Devuelve el motivo con que quedó. */
    function close(dateIso, { by = null, motivo = '' } = {}) {
        const m = String(motivo || '').trim() || defaultReason(dateIso);
        store.recordEvent('dia_cerrado', { jid: by, name: m, detail: dateIso });
        return m;
    }

    /** La dueña vuelve a abrir ese día (si era festivo, vuelve a quedar como festivo: por aforo). */
    function reopen(dateIso, { by = null } = {}) {
        store.recordEvent('dia_reabierto', { jid: by, detail: dateIso });
    }

    /** Días cerrados desde `fromIso` y los `days` siguientes: [{ fecha, motivo }]. */
    function upcoming(fromIso, days = 60) {
        const decisions = ownerDecisions();
        const fromCard = cardClosures(safeCard());
        const out = [];
        for (let i = 0; i <= days; i++) {
            const f = addDays(fromIso, i);
            const m = resolve(f, decisions, fromCard);
            if (m) out.push({ fecha: f, motivo: m });
        }
        return out;
    }

    return { closedDay, close, reopen, upcoming };
}

module.exports = { create, cardClosures, defaultReason };
