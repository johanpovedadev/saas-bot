'use strict';

/**
 * @fileoverview AGENDA de los negocios de CITAS 1:1 (demo odontología, 20 dic 2026): qué servicios hay, cuánto dura
 * cada uno, con qué profesional, y qué horas quedan libres de verdad.
 *
 * EN FÁCIL: es el cuaderno de citas de la recepción. Sabe que una limpieza dura 45 minutos y la hace la Dra. Laura,
 * que el sábado solo se atiende en la mañana y que el 25 de diciembre es festivo. Con eso dice qué horas están libres
 * para ESE servicio, sin cruzarse con otra cita del mismo profesional.
 *
 * TÉRMINOS: "franja" (slot) = una hora de inicio posible; "duración" = cuánto ocupa la cita; "choque" (overlap) = dos
 * citas del mismo profesional que se pisan. Las citas se guardan en services/bookingStore.js (el mismo de las citas
 * 1:1 del panel) con el id del profesional de la ficha. Truco para recordarlo: la ficha dice CÓMO se atiende, el
 * cuaderno (bookingStore) dice QUIÉN ya tiene hora.
 *
 * Todo sale de la ficha (config/fichas/<negocio>.json, sección "citas"): un consultorio, una barbería o un centro de
 * estética nuevos son una ficha nueva, sin código nuevo.
 */

const festivosColombia = require('../services/festivosColombia');

const DOW_NAME = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const DOW_KEY = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DEFAULT_DURATION_MIN = 30;
const DEFAULT_STEP_MIN = 30;
const DEFAULT_DAYS_AHEAD = 14;

const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

// --- Fechas ----------------------------------------------------------------------------------------------------------

function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "2026-12-22" -> "martes 22 dic" */
function dateLabel(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return `${DOW_NAME[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "14:30" -> "2:30 p. m." */
function timeLabel(hhmm) {
    const [hh, mm] = String(hhmm).split(':').map(Number);
    return `${(hh % 12) || 12}:${String(mm || 0).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}

function normHour(h) {
    const m = String(h || '').match(/(\d{1,2})(?::(\d{2}))?/);
    if (!m || Number(m[1]) > 23) return '';
    return `${String(Number(m[1])).padStart(2, '0')}:${m[2] || '00'}`;
}

const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

// --- La ficha ----------------------------------------------------------------------------------------------------------

function citasOf(card) {
    return (card && card.citas && typeof card.citas === 'object') ? card.citas : null;
}

function professionals(card) {
    const c = citasOf(card) || {};
    return Array.isArray(c.profesionales) ? c.profesionales.filter((p) => p && p.id) : [];
}

function professionalName(card, id) {
    const p = professionals(card).find((x) => x.id === id);
    return p ? p.nombre : '';
}

/** Los servicios que se agendan: { nombre, precio, duracion, profesionalId, profesional, nota }. */
function services(card) {
    const first = (professionals(card)[0] || {}).id || null;
    return (card && Array.isArray(card.productos) ? card.productos : [])
        .filter((p) => p && String(p.nombre || '').trim() && p.disponible !== false)
        .map((p) => {
            const profesionalId = p.profesional || first;
            return {
                nombre: String(p.nombre).trim(),
                precio: p.precio,
                duracion: Number(p.duracion_min) > 0 ? Number(p.duracion_min) : DEFAULT_DURATION_MIN,
                profesionalId,
                profesional: professionalName(card, profesionalId),
                nota: p.nota || ''
            };
        });
}

/** Busca el servicio por nombre (sin tildes; "limpieza" encuentra "Limpieza dental (profilaxis)"). null si no está. */
function findService(card, name) {
    const q = norm(name);
    if (!q) return null;
    const list = services(card);
    return list.find((s) => norm(s.nombre) === q)
        || list.find((s) => norm(s.nombre).includes(q) || q.includes(norm(s.nombre)))
        || null;
}

function defaultService(card) {
    const c = citasOf(card) || {};
    return findService(card, c.servicio_por_defecto) || services(card)[0] || null;
}

/** Los servicios como texto para la IA: nombre | precio | duración | profesional | nota. */
function describeServices(card, cop) {
    return services(card).map((s) => `- ${[
        s.nombre,
        s.precio === null || s.precio === undefined ? 'valor: lo da el profesional' : cop(s.precio),
        `${s.duracion} min`,
        s.profesional,
        s.nota
    ].filter(Boolean).join(' | ')}`).join('\n');
}

// --- Días y festivos ---------------------------------------------------------------------------------------------------

/** Nombre del festivo de Colombia si la fecha lo es y el negocio NO atiende festivos; '' si se atiende normal. */
function closedHoliday(card, iso) {
    const c = citasOf(card) || {};
    if (c.atiende_festivos) return '';
    return festivosColombia.holidayName(iso) || '';
}

/** Rangos de atención de una fecha: [{open, close}] (vacío si ese día no se atiende o es festivo cerrado). */
function dayRanges(card, iso) {
    const c = citasOf(card) || {};
    if (!isIsoDate(iso) || closedHoliday(card, iso)) return [];
    const key = DOW_KEY[new Date(`${iso}T12:00:00`).getDay()];
    const raw = (c.horario_por_dia || {})[key];
    return (Array.isArray(raw) ? raw : [])
        .map((r) => (Array.isArray(r) ? { open: normHour(r[0]), close: normHour(r[1]) } : { open: normHour(r && r.open), close: normHour(r && r.close) }))
        .filter((r) => r.open && r.close && r.open < r.close);
}

// --- Horas libres ------------------------------------------------------------------------------------------------------

/**
 * Horas libres ("HH:MM") de un servicio en una fecha: dentro del horario del día, sin choque con otra cita del mismo
 * profesional (bookingStore) y nunca en el pasado (con `now`, que no se ofrezca una hora que ya pasó hoy).
 */
function freeHours({ store, businessKey, card, service, iso, now }) {
    if (!service) return [];
    const step = Number((citasOf(card) || {}).intervalo_min) > 0 ? Number(citasOf(card).intervalo_min) : DEFAULT_STEP_MIN;
    const out = [];
    for (const r of dayRanges(card, iso)) {
        for (const startsAt of store.getAvailableSlots(businessKey, service.profesionalId, iso, r, step, service.duracion) || []) {
            const hhmm = String(startsAt).slice(11, 16);
            if (now && new Date(`${iso}T${hhmm}:00`) <= now) continue;
            if (!out.includes(hhmm)) out.push(hhmm);
        }
    }
    return out.sort();
}

/** Próximos días con horas libres para el servicio: [{ fecha, etiqueta, horas: ['08:00', ...] }]. */
function availability({ store, businessKey, card, service, now, maxDays = 5 }) {
    const c = citasOf(card) || {};
    const ahead = Number(c.dias_adelante) > 0 ? Number(c.dias_adelante) : DEFAULT_DAYS_AHEAD;
    const out = [];
    for (let i = 0; i < ahead && out.length < maxDays; i++) {
        const iso = isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i));
        const horas = freeHours({ store, businessKey, card, service, iso, now });
        if (horas.length) out.push({ fecha: iso, etiqueta: dateLabel(iso), horas });
    }
    return out;
}

/** Para la IA, corto: por día, las primeras horas libres de la mañana y de la tarde. */
function describeAvailability(av, perDay = 8) {
    if (!av.length) return '(no hay horas libres en los próximos días)';
    return av.map((x) => {
        const am = x.horas.filter((h) => h < '12:00');
        const pm = x.horas.filter((h) => h >= '12:00');
        const pick = [...am.slice(0, Math.ceil(perDay / 2)), ...pm.slice(0, Math.floor(perDay / 2))];
        return `- ${x.fecha} (${x.etiqueta}): ${pick.map((h) => `${h} (${timeLabel(h)})`).join(', ')}${x.horas.length > pick.length ? ` y ${x.horas.length - pick.length} más` : ''}`;
    }).join('\n');
}

/**
 * Los días de la semana pasada y de las dos que vienen, con su nombre y los festivos (lo aprendido con Bri, 20 dic
 * 2026: sin esto la IA no sabe que el 19 es sábado ni que ya pasó).
 */
function describeCalendar(card, today, daysAhead = DEFAULT_DAYS_AHEAD) {
    const out = [];
    for (let i = -7; i < daysAhead; i++) {
        const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
        const iso = isoDate(day);
        const tag = i === 0 ? ' (HOY)' : i === -1 ? ' (ayer, ya pasó)' : i < 0 ? ' (ya pasó)' : i === 1 ? ' (mañana)' : '';
        const fest = i >= 0 ? festivosColombia.holidayName(iso) : '';
        const cerrado = fest && closedHoliday(card, iso) ? ', no hay atención' : '';
        const sinAtencion = !fest && i >= 0 && !dayRanges(card, iso).length ? ' (no se atiende)' : '';
        out.push(`${dateLabel(iso)} = ${iso}${tag}${fest ? ` (FESTIVO: ${fest}${cerrado})` : ''}${sinAtencion}`);
    }
    return out.join(' · ');
}

// --- Citas de una persona ----------------------------------------------------------------------------------------------

/** Citas futuras activas de un número: [{ id, fecha, hora, servicio, profesional, etiqueta, when, appointment }]. */
function upcomingFor({ store, businessKey, card, phone, now }) {
    return (store.listAppointments(businessKey, { phone }) || [])
        .filter((a) => a.status === 'BOOKED')
        .map((a) => {
            const fecha = String(a.startsAt).slice(0, 10);
            const hora = String(a.startsAt).slice(11, 16);
            const when = new Date(`${fecha}T${hora}:00`);
            return {
                id: a.id, fecha, hora, when, appointment: a,
                servicio: a.serviceName || '',
                profesional: professionalName(card, a.professionalId),
                etiqueta: `${dateLabel(fecha)} ${timeLabel(hora)}`
            };
        })
        .filter((x) => x.when >= now)
        .sort((a, b) => a.when - b.when);
}

/** Primeras horas libres en texto ("• *martes 22 dic* a las *8:00 a. m.*"), para ofrecer cuando la pedida no está. */
function suggestionLines(av, limit = 4) {
    const opts = [];
    for (const x of av) {
        for (const h of x.horas.slice(0, 2)) { // variedad: máximo 2 por día
            if (opts.length < limit) opts.push(`• *${x.etiqueta}* a las *${timeLabel(h)}*`);
        }
    }
    return opts.join('\n');
}

module.exports = {
    DOW_NAME, isoDate, dateLabel, timeLabel, normHour, isIsoDate,
    citasOf, professionals, professionalName, services, findService, defaultService, describeServices,
    closedHoliday, dayRanges, freeHours, availability, describeAvailability, describeCalendar,
    upcomingFor, suggestionLines
};
