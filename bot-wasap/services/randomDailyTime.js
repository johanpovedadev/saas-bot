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

/*
 * 20 dic 2026 (informe de Bri llegó 4 veces): el sorteo y la marca de "ya salió hoy" vivían solo en memoria (ctx).
 * Cada reinicio del bot (por ejemplo, la actualización automática después de mezclar un PR) los borraba, y si el
 * reinicio caía dentro de la franja, el mensaje salía otra vez. Ahora también quedan en disco, por negocio
 * (data/horas_al_azar.json -> { negocio: { clave: { day, at, done } } }), y un reinicio retoma el mismo sorteo.
 * En fácil: el portero anota en el cuaderno que ya timbró, no solo se acuerda. Técnico: estado persistente
 * (idempotencia entre reinicios). En las pruebas no se toca el archivo real salvo con DAILY_TIMES_STORE_PATH.
 */
const path = require('path');
const fs = require('fs');

function isTestProcess() {
    const main = (require.main && require.main.filename) || '';
    return process.env.NODE_ENV === 'test' || /(^|[\\/])(test_[^\\/]*|[^\\/]*\.test)\.js$/.test(main) || /tests_sim/.test(main);
}

function storePath() {
    if (process.env.DAILY_TIMES_STORE_PATH) return process.env.DAILY_TIMES_STORE_PATH;
    if (isTestProcess()) return null; // pruebas: solo memoria, nunca el archivo del bot real
    return path.join(__dirname, '..', 'data', 'horas_al_azar.json');
}

function readStore(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) { return {}; }
}

/** Lo guardado de este negocio para `key`, o null. */
function loadSaved(key) {
    const file = storePath();
    if (!file) return null;
    const biz = process.env.BUSINESS_KEY || 'default';
    const all = readStore(file);
    return (all[biz] && all[biz][key]) || null;
}

function persist(key, entry) {
    const file = storePath();
    if (!file) return;
    const biz = process.env.BUSINESS_KEY || 'default';
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Candado entre procesos: todos los bots comparten data/ (cada uno escribe solo la llave de su negocio).
        const shared = require('../utils/sharedJsonFile');
        shared.withFileLock(file, () => {
            const all = readStore(file);
            all[biz] = all[biz] || {};
            all[biz][key] = { day: entry.day, at: entry.at, done: !!entry.done };
            shared.writeJsonAtomic(file, all);
        });
    } catch (_) { /* si no se puede guardar, sigue como antes (solo memoria) */ }
}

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
    // Recién reiniciado: retoma el sorteo (y la marca de enviado) de hoy si quedó en disco.
    const disk = loadSaved(key);
    if (disk && disk.day === day && Number.isFinite(disk.at)) {
        ctx.__dailyTimes[key] = { day, at: disk.at, done: !!disk.done };
        return disk.at;
    }
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const at = midnight + Math.floor(from * MIN + rnd() * (to - from) * MIN);
    ctx.__dailyTimes[key] = { day, at, done: false };
    persist(key, ctx.__dailyTimes[key]);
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
    persist(key, entry);
    return true;
}

module.exports = { isDue, todaysTime, toMinutes };
