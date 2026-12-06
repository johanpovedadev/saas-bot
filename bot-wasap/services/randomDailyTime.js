'use strict';

/**
 * Hora al azar cada día (Johan, 5 dic 2026: "todo es aleatorio... todos los días cambiar").
 *
 * En fácil: los mensajes programados (confirmación de la noche, informe, pregunta del sábado) no salen siempre a la
 * misma hora en punto, como un robot. Cada día se sortea una hora dentro de una franja (por ejemplo, entre 7:00 y
 * 7:30 p. m.), con minutos y segundos distintos, y el mensaje sale una sola vez ese día.
 *
 * Técnico: "jitter" diario. Para recordarlo: jitter = temblor; la hora "tiembla" un poco cada día.
 * El sorteo se guarda en ctx (un proceso por negocio, regla multitenant).
 */

const MIN = 60 * 1000;

/** "20:00" -> 1200 (minutos desde la medianoche). */
function toMinutes(hhmm) {
    const [h, m] = String(hhmm).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

function dayKey(now) {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Momento sorteado de hoy dentro de [from, to) (minutos), con segundos al azar. Igual todo el día. */
function todaysTime(ctx, key, now, from, to, rnd = Math.random) {
    ctx.__dailyTimes = ctx.__dailyTimes || {};
    const day = dayKey(now);
    const saved = ctx.__dailyTimes[key];
    if (saved && saved.day === day) return saved.at;
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const at = midnight + Math.floor(from * MIN + rnd() * (to - from) * MIN);
    ctx.__dailyTimes[key] = { day, at, done: false };
    return at;
}

/**
 * ¿Toca ahora? true UNA vez al día, cuando ya pasó la hora sorteada y todavía estamos en la franja (más un margen
 * por si el bot estaba reiniciándose). `days` limita a ciertos días de la semana (0 = domingo).
 */
function isDue(ctx, key, now, fromHHMM, toHHMM, { rnd = Math.random, graceMin = 60, days = null } = {}) {
    if (days && !days.includes(now.getDay())) return false;
    const from = toMinutes(fromHHMM);
    const to = toMinutes(toHHMM);
    const at = todaysTime(ctx, key, now, from, to, rnd);
    const entry = ctx.__dailyTimes[key];
    if (entry.done) return false;
    const t = now.getTime();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (t < at || t > midnight + (to + graceMin) * MIN) return false;
    entry.done = true;
    return true;
}

module.exports = { isDue, todaysTime, toMinutes };
