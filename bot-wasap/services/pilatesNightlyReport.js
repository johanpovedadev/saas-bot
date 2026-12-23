'use strict';

/**
 * Informe de la noche para Bri (3 dic 2026: "que sea muy conciso y que me diga, si alguien reprogramó, por qué").
 *
 * En fácil: entre 8:00 y 8:30 p. m., a una hora distinta cada día (PILATES_REPORT_FROM / _TO), le llega a Bri un solo mensaje corto con lo que pasó en el día
 * (cortesías nuevas, quién reprogramó y por qué, temas de salud, cancelaciones) y quién viene mañana, con ✅ a quien
 * ya confirmó. Sale de la tabla pilates_events y de las reservas de mañana (services/pilatesStore.js).
 */

const { logger } = require('../utils/logger');
const pilatesStore = require('./pilatesStore');

const daily = require('./randomDailyTime');
const REPORT_FROM = process.env.PILATES_REPORT_FROM || '20:00';
const REPORT_TO = process.env.PILATES_REPORT_TO || '20:30';
const DOW = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function isoOf(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shortDate(iso) {
    const d = new Date(`${iso}T12:00:00`);
    return `${DOW[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

function shortTime(start) {
    const [hh, mm] = String(start).split(':').map(Number);
    return `${(hh % 12) || 12}:${String(mm || 0).padStart(2, '0')} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
}

function firstName(n) { return String(n || 'Sin nombre').trim().split(/\s+/)[0]; }

/** Arma el texto. `now` = momento del informe (el día que se resume es el de `now`). */
function buildReport(now = new Date()) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const ev = pilatesStore.getEventsSince(start);
    const by = (t) => ev.filter((e) => e.type === t);
    const lines = [`📋 *Resumen de hoy* (${shortDate(isoOf(now))})`];

    const cort = by('cortesia');
    if (cort.length) lines.push(`🎁 ${cort.length} ${cort.length === 1 ? 'inscrita' : 'inscritas'} (cortesía): ${cort.map((e) => `${firstName(e.name)} ${e.detail}`).join(' · ')}`);
    for (const e of by('reprogramo')) lines.push(`🔁 ${firstName(e.name)} reprogramó ${e.detail}`);
    for (const e of by('salud')) lines.push(`🩺 ${firstName(e.name)}: ${e.detail}`);
    const canc = by('cancelo');
    if (canc.length) lines.push(`❌ Cancelaron: ${canc.map((e) => `${firstName(e.name)} (${e.detail})`).join(' · ')}`);
    const agendo = [...by('agendo'), ...by('semana')];
    if (agendo.length) lines.push(`🗓️ Agendaron: ${agendo.map((e) => `${firstName(e.name)} ${e.detail}`).join(' · ')}`);
    if (lines.length === 1) lines.push('Sin novedades en el chat.');

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
    const tb = pilatesStore.getBookingsForDate(isoOf(tomorrow));
    if (tb.length) {
        const slots = {};
        for (const b of tb) (slots[b.start_time] = slots[b.start_time] || []).push(`${firstName(b.name)}${b.attendance_confirmed ? ' ✅' : ''}${b.is_cortesia ? ' 🎁' : ''}`);
        const conf = tb.filter((b) => b.attendance_confirmed).length;
        lines.push(`📅 Mañana (${shortDate(isoOf(tomorrow))}): ${Object.keys(slots).sort().map((h) => `${shortTime(h)} ${slots[h].join(', ')}`).join(' · ')}`);
        lines.push(`✅ ${conf} de ${tb.length} confirmaron.`);
    } else {
        lines.push(`📅 Mañana (${shortDate(isoOf(tomorrow))}): sin clases agendadas.`);
    }
    if (now.getDay() === 6) lines.push(...weekLines(now, ev));
    return lines.join('\n');
}

/**
 * Sábado (Johan, 20 dic 2026: "los sábados debe validar las clases de toda la semana"): la semana que viene completa,
 * día por día con quién viene, y quién todavía no contesta la pregunta "¿te dejo las mismas clases?".
 */
function weekLines(now, ev) {
    const out = [];
    const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ((8 - now.getDay()) % 7 || 7), 12);
    const days = [];
    for (let i = 0; i < 7; i++) days.push(isoOf(new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i, 12)));
    const week = [];
    let total = 0;
    for (const iso of days) {
        const bs = pilatesStore.getBookingsForDate(iso);
        if (!bs.length) continue;
        total += bs.length;
        const slots = {};
        for (const b of bs) (slots[b.start_time] = slots[b.start_time] || []).push(`${firstName(b.name)}${b.is_cortesia ? ' 🎁' : ''}`);
        week.push(`• ${shortDate(iso)}: ${Object.keys(slots).sort().map((h) => `${shortTime(h)} ${slots[h].join(', ')}`).join(' · ')}`);
    }
    out.push(`🗓️ *Semana que viene* (${shortDate(days[0])} a ${shortDate(days[6])}): ${total ? `${total} ${total === 1 ? 'clase' : 'clases'}` : 'todavía sin clases agendadas'}`);
    out.push(...week);
    const asked = ev.filter((e) => e.type === 'semana_pregunta');
    if (asked.length) {
        // Contestó si después de la pregunta hay algo suyo (sí, no, agendó, movió o canceló). Se compara por chat y por
        // nombre, porque WhatsApp a veces la identifica con su código interno (@lid) y no con su número.
        const key = (n) => `n:${String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()}`;
        const answered = new Set();
        for (const e of ev.filter((x) => ['semana', 'semana_no', 'agendo', 'reprogramo', 'cancelo'].includes(x.type))) {
            if (e.jid) answered.add(e.jid);
            if (e.name) answered.add(key(e.name));
        }
        const seen = new Set();
        const pending = asked.filter((e) => !answered.has(e.jid) && !(e.name && answered.has(key(e.name))) && !seen.has(e.jid) && seen.add(e.jid));
        out.push(pending.length
            ? `⏳ Falta que respondan la pregunta de la semana: ${pending.map((e) => firstName(e.name)).join(', ')}`
            : '✅ Todas respondieron la pregunta de la semana.');
    }
    return out;
}

/** Envía el informe una vez por día a la hora configurada. `notify(text)` le escribe a Bri (los admins del bot). */
function startNightlyReport(sock, ctx, notify) {
    // Cada día a una hora distinta dentro de la franja (Johan, 5 dic 2026: "todo es aleatorio").
    setInterval(() => {
        const now = new Date();
        if (!daily.isDue(ctx, 'pilates-informe', now, REPORT_FROM, REPORT_TO)) return;
        Promise.resolve(notify(buildReport(now))).catch((e) => logger.error(`pilatesNightlyReport: no se pudo enviar: ${e.message}`));
    }, 60 * 1000);
    logger.info(`pilatesNightlyReport: informe cada día a una hora al azar entre ${REPORT_FROM} y ${REPORT_TO}`);
}

module.exports = { buildReport, startNightlyReport, weekLines };
