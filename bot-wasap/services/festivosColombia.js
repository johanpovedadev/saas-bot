'use strict';

/**
 * Festivos de Colombia, calculados sin internet (20 dic 2026, Johan: "tenemos que enseñarles los festivos de
 * Colombia"). Sirve para cualquier negocio.
 *
 * Cómo se calculan (Ley 51 de 1983, "Ley Emiliani"):
 *  - Fijos, se quedan en su día: 1 ene, 1 may, 20 jul, 7 ago, 8 dic, 25 dic.
 *  - Se corren al lunes siguiente (si no caen en lunes): 6 ene, 19 mar, 29 jun, 15 ago, 12 oct, 1 nov, 11 nov.
 *  - Dependen de la Pascua: Jueves y Viernes Santo (no se corren); Ascensión (+43 días desde el domingo de Pascua),
 *    Corpus Christi (+64) y Sagrado Corazón (+71), que ya quedan en lunes.
 * Sin dependencias ni red: no falla si el servidor no tiene conexión.
 */

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const isoOfDate = (dt) => iso(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());

/** Domingo de Pascua (algoritmo anónimo gregoriano). Devuelve Date a mediodía. */
function easterSunday(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day, 12);
}

function plusDays(dt, n) { return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + n, 12); }
function nextMonday(dt) { const dow = dt.getDay(); return dow === 1 ? dt : plusDays(dt, (8 - dow) % 7); }

const FIJOS = [[1, 1, 'Año Nuevo'], [5, 1, 'Día del Trabajo'], [7, 20, 'Independencia'], [8, 7, 'Batalla de Boyacá'],
    [12, 8, 'Inmaculada Concepción'], [12, 25, 'Navidad']];
const AL_LUNES = [[1, 6, 'Reyes Magos'], [3, 19, 'San José'], [6, 29, 'San Pedro y San Pablo'], [8, 15, 'Asunción de la Virgen'],
    [10, 12, 'Día de la Raza'], [11, 1, 'Todos los Santos'], [11, 11, 'Independencia de Cartagena']];

const cache = new Map();

/** Map 'YYYY-MM-DD' -> nombre, de todos los festivos de ese año. */
function holidaysOfYear(year) {
    if (cache.has(year)) return cache.get(year);
    const out = new Map();
    for (const [m, d, n] of FIJOS) out.set(iso(year, m, d), n);
    for (const [m, d, n] of AL_LUNES) out.set(isoOfDate(nextMonday(new Date(year, m - 1, d, 12))), n);
    const e = easterSunday(year);
    out.set(isoOfDate(plusDays(e, -3)), 'Jueves Santo');
    out.set(isoOfDate(plusDays(e, -2)), 'Viernes Santo');
    out.set(isoOfDate(plusDays(e, 43)), 'Ascensión del Señor');
    out.set(isoOfDate(plusDays(e, 64)), 'Corpus Christi');
    out.set(isoOfDate(plusDays(e, 71)), 'Sagrado Corazón');
    cache.set(year, out);
    return out;
}

/** Nombre del festivo de esa fecha ('YYYY-MM-DD'), o '' si es día normal. */
function holidayName(dateIso) {
    const m = String(dateIso || '').match(/^(\d{4})-\d{2}-\d{2}$/);
    if (!m) return '';
    return holidaysOfYear(Number(m[1])).get(dateIso) || '';
}

const isHoliday = (dateIso) => !!holidayName(dateIso);

module.exports = { holidayName, isHoliday, holidaysOfYear, easterSunday };
