'use strict';

/**
 * REPORTE SEMANAL DE VALOR para Bri (Johan, 20 dic 2026: "mételo bien, pero en cuestión positiva... cuánto tiempo se
 * está ahorrando").
 *
 * En fácil: cada domingo en la mañana le llega a Bri un mensaje corto con lo que su asistente hizo por ella en la semana
 * (domingo a sábado): clases que agendó, confirmaciones de la noche anterior, clases que se movieron de día en vez de
 * perderse, conversaciones que atendió (cuántas de noche o en fin de semana, mientras ella descansaba o estaba con su
 * familia) y cuánto tiempo le ahorró, dicho también como algo que se vive ("es como una tarde completa con tu familia").
 * Todo en positivo: una línea sin nada que contar no sale, y si la semana estuvo quieta no se manda nada.
 *
 * Por qué el domingo entre 10:00 y 10:30 a. m.: el sábado en la mañana sale la pregunta de la semana a las clientas y el
 * sábado en la noche el informe con la semana que viene; el domingo a las 7 p. m. salen las confirmaciones del lunes.
 * El domingo en la mañana la semana ya cerró y no se cruza con otro mensaje.
 *
 * Tiempo ahorrado = ESTIMACIÓN (elección de Claude, para que Johan la confirme): 5 min por clase agendada o movida y
 * 1 min por confirmación. Se cambia con PILATES_MIN_POR_CLASE y PILATES_MIN_POR_CONFIRMACION.
 *
 * Datos (todos reales, de la base del bot): reservas creadas en la semana (pilates_bookings.created_at), eventos
 * 'confirmo', 'reprogramo' y 'chat' (pilates_events). 'chat' se empezó a guardar el 20 dic 2026.
 * Técnico: métrica de valor percibido (en psicología, aversión a la pérdida: lo que ves que ganas, no lo quieres
 * soltar). Para recordarlo: "el recibo de lo que ganaste". Se apaga con PILATES_WEEKLY_VALUE=0.
 * Pruebas: test_bri_reporte_semanal.js.
 */

const { logger } = require('../utils/logger');
const pilatesStore = require('./pilatesStore');
const daily = require('./randomDailyTime');

const FROM = process.env.PILATES_WEEKLY_FROM || '10:00';
const TO = process.env.PILATES_WEEKLY_TO || '10:30';
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function minutosPorClase() { const n = Number(process.env.PILATES_MIN_POR_CLASE); return Number.isFinite(n) && n >= 0 ? n : 5; }
function minutosPorConfirmacion() { const n = Number(process.env.PILATES_MIN_POR_CONFIRMACION); return Number.isFinite(n) && n >= 0 ? n : 1; }

/** Semana que cerró: del domingo anterior (00:00) a este domingo (00:00). `now` es el domingo del reporte. */
function weekRange(now) {
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
    return { start, end };
}

function shortDay(ms) {
    const d = new Date(ms);
    return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** "1 h 28 min", "45 min", "2 h". */
function duracion(min) {
    const m = Math.round(min);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
}

/** Las cifras reales de la semana. */
function weekStats(now = new Date()) {
    const { start, end } = weekRange(now);
    const bookings = pilatesStore.getBookingsCreatedBetween(start, end);
    const ev = pilatesStore.getEventsSince(start).filter((e) => e.at < end);
    const count = (t) => ev.filter((e) => e.type === t).length;
    const chats = ev.filter((e) => e.type === 'chat');
    const stats = {
        start, end,
        agendadas: bookings.length,
        cortesias: bookings.filter((b) => b.is_cortesia).length,
        confirmaron: count('confirmo'),
        movidas: count('reprogramo'),
        conversaciones: chats.length,
        noche: chats.filter((e) => e.detail === 'noche').length,
        // Sábado o domingo (y que no sea de noche, para no contar dos veces): tiempo de descanso y de familia.
        finde: chats.filter((e) => e.detail !== 'noche' && [0, 6].includes(new Date(e.at).getDay())).length
    };
    stats.minutos = (stats.agendadas + stats.movidas) * minutosPorClase() + stats.confirmaron * minutosPorConfirmacion();
    return stats;
}

/**
 * El tiempo ahorrado dicho como algo que se vive (Johan, 20 dic 2026: "que ella vea todo lo que se está ahorrando como
 * paz y tiempo con su familia"). La cifra sigue siendo la misma; esto solo la traduce, sin exagerar.
 */
function comoSeVive(min) {
    if (min < 45) return 'un café tranquilo para ti';
    if (min < 120) return 'una comida en familia sin estar pendiente del celular';
    if (min < 240) return 'una tarde completa con tu familia';
    return 'más de medio día para ti y los tuyos';
}

/** El mensaje para Bri, o null si la semana no tuvo nada que contar (no se manda nada). */
function buildWeeklyReport(now = new Date()) {
    const s = weekStats(now);
    const lines = [];
    if (s.agendadas) lines.push(`📅 Agendé ${s.agendadas} ${s.agendadas === 1 ? 'clase' : 'clases'} por ti${s.cortesias ? `, ${s.cortesias} de cortesía` : ''}.`);
    if (s.confirmaron) lines.push(`✅ ${s.confirmaron} ${s.confirmaron === 1 ? 'clienta confirmó su clase' : 'clientas confirmaron su clase'} la noche anterior.`);
    if (s.movidas) lines.push(`🔁 ${s.movidas} ${s.movidas === 1 ? 'clase se movió' : 'clases se movieron'} de día en vez de perderse.`);
    if (s.conversaciones) lines.push(`💬 Atendí ${s.conversaciones} ${s.conversaciones === 1 ? 'conversación' : 'conversaciones'}.`);
    const fuera = [s.noche ? `${s.noche} ${s.noche === 1 ? 'fue' : 'fueron'} de noche` : '', s.finde ? `${s.finde} en el fin de semana` : ''].filter(Boolean);
    if (fuera.length) lines.push(`🌙 De esas, ${fuera.join(' y ')}: mientras tú descansabas o estabas con tu familia, yo contesté por ti.`);
    if (!lines.length) return null;
    if (s.minutos >= 5) lines.push(`⏱️ Te ahorré cerca de ${duracion(s.minutos)} esta semana: es como ${comoSeVive(s.minutos)}.`);
    const del = shortDay(s.start);
    const al = shortDay(s.end - 1);
    return [`🌟 *Tu semana con tu asistente* (${del} al ${al})`, ...lines, 'Yo me encargo del celular para que tú disfrutes a los tuyos 💛 ¡Que tengas una semana linda!'].join('\n');
}

/** Domingos, una vez, a una hora al azar en la franja (sobrevive reinicios: randomDailyTime guarda la marca en disco). */
function startWeeklyValueReport(sock, ctx, notify) {
    if (process.env.PILATES_WEEKLY_VALUE === '0') return false;
    setInterval(() => {
        const now = new Date();
        if (!daily.isDue(ctx, 'pilates-semana-valor', now, FROM, TO, { days: [0] })) return;
        const text = buildWeeklyReport(now);
        if (!text) { logger.info('pilatesWeeklyValue: semana sin movimiento, no se envía'); return; }
        Promise.resolve(notify(text)).catch((e) => logger.error(`pilatesWeeklyValue: no se pudo enviar: ${e.message}`));
    }, 60 * 1000);
    logger.info(`pilatesWeeklyValue: domingos a una hora al azar entre ${FROM} y ${TO}`);
    return true;
}

module.exports = { buildWeeklyReport, weekStats, weekRange, duracion, comoSeVive, startWeeklyValueReport };
