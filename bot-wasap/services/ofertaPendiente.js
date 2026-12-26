'use strict';

/**
 * OFERTA PENDIENTE — para cualquier agente de citas (Bri Pilates, consultorio odontológico, peluquería…), 26 dic 2026.
 *
 * Lección (docs/AGENTES_DE_CITAS_LECCIONES.md, 8c): un "sí", "esa", "la primera", "a las 7" o "500" casi siempre responde
 * LO ÚLTIMO QUE EL BOT OFRECIÓ. Si el bot no recuerda qué ofreció, la IA no puede entenderlo y contesta "no te entendí".
 * Johan: "necesitamos que entienda lenguaje natural". Por eso:
 *  - El programa guarda lo que ofrece (día y horas) y se lo muestra a la IA en el siguiente mensaje.
 *  - Si el mensaje parece una hora, se le cuenta a la IA cuál de las ofrecidas parece (ella decide).
 * En fácil: el bot anota en un papelito lo que ofreció, para entender el "sí" que viene después.
 */

/**
 * ¿Qué hora escribió, de las que se le ofrecieron? (26 dic 2026). Caso real: le ofrecieron el lunes de 5:00 a. m. a
 * 6:00 p. m., escribió "500" y el bot le dijo "no te entendí"; con "a las 5 am" sí. La gente escribe la hora como le
 * sale: "500", "5", "5am", "5:30", "17", "1700", "5 de la tarde". Esto solo LEE el número y lo compara con lo ofrecido;
 * quien decide sigue siendo la IA (se le cuenta qué hora parece), y si hay dos posibles (5 a. m. o 5 p. m.) se pregunta.
 * En fácil: como quien lee "500" en un papelito junto a un horario y entiende "las 5:00".
 * Técnico: normaliza la hora (12 h, 24 h, militar) y la intersecta con las horas de la oferta.
 * @returns {string[]} horas 'HH:MM' de `horas` que encajan (0, 1 o 2).
 */
function hourCandidates(text, horas) {
    const t = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const pm = /(\d|\b)(p\.?\s?m\b\.?|de la tarde|de la noche|en la tarde|en la noche)/.test(t);
    const am = /(\d|\b)(a\.?\s?m\b\.?|de la manana|en la manana|madrugada)/.test(t);
    // Todos los números que pueden ser hora; gana el que viene después de "a las"/"las", si no el último que sirva
    // (en "lunes 28 a las 5" el 28 es el día, no la hora).
    const found = [];
    const re = /(las\s+)?(\d{1,4})(?:\s*[:.h]\s*(\d{2}))?(?!\d)/g;
    let mt;
    while ((mt = re.exec(t))) {
        const raw = mt[2];
        let h; let m; let militar = false;
        if (raw.length >= 3 && !mt[3]) { const n = Number(raw); h = Math.floor(n / 100); m = n % 100; militar = true; } else { h = Number(raw); m = mt[3] ? Number(mt[3]) : 0; }
        if (raw.length <= 2 && !mt[3] && /^\s*y media/.test(t.slice(re.lastIndex))) m = 30;
        if (h <= 23 && m <= 59 && raw.length <= 4) found.push({ h, m, militar, las: !!mt[1] });
    }
    const pick = found.find((x) => x.las) || found[found.length - 1];
    if (!pick) return [];
    const { h, militar } = pick;
    const mm = String(pick.m).padStart(2, '0');
    let cands;
    if (pm && h < 12) cands = [h + 12];
    else if (am || militar || h >= 13 || h === 0) cands = [h];
    else cands = [h, h + 12];
    const out = cands.map((x) => `${String(x).padStart(2, '0')}:${mm}`).filter((x) => (horas || []).includes(x));
    return [...new Set(out)];
}

/** Guarda lo ofrecido en `state.oferta` ({ dias: [{ fecha, horas }], at }); lista vacía la borra. */
function remember(state, dias, now = Date.now()) {
    const list = (dias || []).filter((o) => o && o.fecha && Array.isArray(o.horas) && o.horas.length);
    state.oferta = list.length ? { dias: list, at: now } : null;
    return state.oferta;
}

/** La oferta vence (por defecto en un día): un "sí" de mañana ya no es a las horas de hoy. */
function expire(state, now = Date.now(), ttlMs = 24 * 3600e3) {
    if (state && state.oferta && now - (state.oferta.at || 0) > ttlMs) state.oferta = null;
    return state ? state.oferta : null;
}

/** Línea para la IA con lo ofrecido. `labels` = { dateLabel, timeLabel } del agente. */
function describe(oferta, { dateLabel, timeLabel }) {
    if (!oferta || !Array.isArray(oferta.dias) || !oferta.dias.length) return '';
    return oferta.dias.map((o) => `${dateLabel(o.fecha)} (${o.fecha}): ${o.horas.map((h) => `${h} (${timeLabel(h)})`).join(', ')}`).join(' · ');
}

/** Si su mensaje parece una hora de la oferta, una línea para la IA (ella decide). */
function hourHint(oferta, text, { dateLabel, timeLabel }) {
    if (!oferta || !Array.isArray(oferta.dias) || !oferta.dias.length) return '';
    const hits = [];
    for (const o of oferta.dias) for (const h of hourCandidates(text, o.horas)) hits.push({ fecha: o.fecha, h });
    if (!hits.length) return '';
    if (hits.length === 1) return `SU MENSAJE PARECE UNA HORA DE LA OFERTA: ${dateLabel(hits[0].fecha)} (${hits[0].fecha}) a las ${hits[0].h} (${timeLabel(hits[0].h)}). Si es eso, accion "agendar" con esa cita.`;
    return `SU MENSAJE PUEDE SER CUALQUIERA DE ESTAS HORAS DE LA OFERTA: ${hits.map((x) => `${dateLabel(x.fecha)} ${x.h} (${timeLabel(x.h)})`).join(' o ')}. Pregúntale con cariño cuál (por ejemplo si es de la mañana o de la tarde).`;
}

/** Último recurso antes de "no te entendí": la oferta tenía un solo día y su mensaje es una sola hora de ese día. */
function singleHour(oferta, text) {
    const of = oferta && Array.isArray(oferta.dias) && oferta.dias.length === 1 ? oferta.dias[0] : null;
    const hs = of ? hourCandidates(text, of.horas) : [];
    return hs.length === 1 ? { fecha: of.fecha, hora: hs[0] } : null;
}

/** Reglas del prompt para cualquier agente de citas (día sin hora, respuestas cortas). */
const PROMPT_RULES = [
    'DÍA SIN HORA: si elige un día pero no la hora ("el miércoles", "agendo el viernes"), accion "agendar" con cita.fecha de ese día y cita.hora vacía (""). El sistema le muestra las horas libres REALES de ese día. NUNCA escribas tú la lista de horas en "respuesta": en "respuesta" va solo una frase corta.',
    'RESPUESTAS CORTAS: un "sí", "dale", "esa", "la primera", "a las 7" o una hora escrita como número ("500", "5", "5am", "17") casi siempre responde LO ÚLTIMO QUE LE OFRECISTE (mira OFERTA PENDIENTE y la CONVERSACIÓN RECIENTE). Si eligió una hora de la oferta (o la oferta tenía una sola), accion "agendar" con esa cita. Si dijo que sí pero había varias horas y no eligió, accion "agendar" con cita.fecha y hora vacía (el sistema le pregunta cuál). Nunca contestes un "sí" con un saludo ni con "no te entendí".'
];

module.exports = { hourCandidates, remember, expire, describe, hourHint, singleHour, PROMPT_RULES };
