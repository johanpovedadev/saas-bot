'use strict';

/**
 * FRENO BOT CONTRA BOT (incidente de Bri Pilates, dic 2026): el bot de Bri se encontró con OTRO bot, se respondieron
 * entre ellos sin parar y WhatsApp le bloqueó el celular a Bri (casi tocó reinstalar WhatsApp).
 *
 * En fácil: una persona no contesta en 2 segundos cada vez, no repite el mismo mensaje una y otra vez, ni escribe 12
 * mensajes en 2 minutos. Un bot sí. Si un chat se ve así, el bot deja de contestarle a ESE chat por 12 horas y le
 * avisa a la dueña una sola vez. Además hay un tope por chat (nunca más de 15 mensajes en 2 minutos) y un tope
 * general (si el bot manda más de 60 mensajes en 1 minuto entre todos los chats, se calla 5 minutos y avisa).
 *
 * Técnico: limitador de frecuencia (rate limiter) + "cortacircuitos" (circuit breaker). Para recordarlo: como el
 * taco de la luz de la casa, si pasa demasiada corriente, se baja solo.
 *
 * Aplica a TODOS los bots (vive en services/bot_core.js#say y en handlers/handler.js). Estado por proceso en ctx,
 * que ya es uno por negocio (regla multitenant). Todo se puede ajustar por .env (LOOP_GUARD_*), y LOOP_GUARD=0 lo apaga.
 */

const { logger } = require('../utils/logger');

const SEC = 1000;
const MIN = 60 * SEC;

function num(name, fallback) {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isTesting() {
    return process.env.NODE_ENV === 'test' || process.env.LION_TEST === '1' || /test|tests_sim/i.test(String(process.argv[1] || ''));
}

function cfg() {
    return {
        // Encendido siempre en producción. En las pruebas automáticas (que mandan decenas de mensajes en milisegundos)
        // solo si la prueba lo pide con LOOP_GUARD=1, igual que la red de seguridad.
        on: process.env.LOOP_GUARD === '1' || (process.env.LOOP_GUARD !== '0' && !isTesting()),
        fastMs: num('LOOP_GUARD_FAST_MS', 2500),          // respuesta "instantánea" a lo que el bot acaba de mandar
        fastStreak: num('LOOP_GUARD_FAST_STREAK', 3),      // ...tantas veces seguidas
        repeatCount: num('LOOP_GUARD_REPEAT', 3),          // el mismo mensaje entrante tantas veces...
        repeatWindowMs: num('LOOP_GUARD_REPEAT_WINDOW_MS', 10 * MIN),
        longFastMs: num('LOOP_GUARD_LONG_FAST_MS', 8000),  // un texto largo (80+ letras) en menos de 8 s: nadie escribe tan rápido
        longChars: num('LOOP_GUARD_LONG_CHARS', 80),
        inBurst: num('LOOP_GUARD_IN_BURST', 15),           // mensajes entrantes en...
        inWindowMs: num('LOOP_GUARD_IN_WINDOW_MS', 2 * MIN),
        outBurst: num('LOOP_GUARD_OUT_BURST', 15),         // mensajes del bot a un mismo chat en... (un pedido rápido de helado manda ~3 por turno)
        outWindowMs: num('LOOP_GUARD_OUT_WINDOW_MS', 2 * MIN),
        globalBurst: num('LOOP_GUARD_GLOBAL_BURST', 60),   // mensajes del bot en total en 1 minuto (hora pico de la heladería: ~10 clientes a la vez)
        globalPauseMs: num('LOOP_GUARD_GLOBAL_PAUSE_MS', 5 * MIN),
        muteMs: num('LOOP_GUARD_MUTE_MS', 12 * 60 * MIN)
    };
}

function store(ctx) {
    if (!ctx.__loopGuard) ctx.__loopGuard = { chats: new Map(), global: [], pausedUntil: 0, alerted: new Set() };
    return ctx.__loopGuard;
}

function chat(ctx, jid) {
    const s = store(ctx);
    const key = String(jid || '').split('@')[0];
    if (!s.chats.has(key)) s.chats.set(key, { out: [], inc: [], texts: [], lastOut: 0, fast: 0, mutedUntil: 0, why: '' });
    return s.chats.get(key);
}

const recent = (arr, now, windowMs) => arr.filter((t) => now - t <= windowMs);
const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

function mute(ctx, jid, c, now, why) {
    c.mutedUntil = now + cfg().muteMs;
    c.why = why;
    logger.warn(`[freno-bots] chat ${jid} silenciado 12 h: ${why}`);
    return { block: true, justMuted: true, reason: why };
}

/** ¿Está silenciado este chat? */
function isMuted(ctx, jid, now = Date.now()) {
    if (!cfg().on) return false;
    return chat(ctx, jid).mutedUntil > now;
}

/**
 * Mensaje entrante. Devuelve { block, justMuted?, reason? }: block=true -> no se procesa (no se responde).
 */
function onIncoming(ctx, jid, text, now = Date.now(), { isAdmin = false } = {}) {
    const c0 = cfg();
    if (!c0.on || !jid || isAdmin) return { block: false };
    const c = chat(ctx, jid);
    if (c.mutedUntil > now) return { block: true, reason: c.why };
    // 1. Contesta casi al instante a lo que el bot acaba de mandar, varias veces seguidas.
    //    Un texto largo escrito en pocos segundos también cuenta: una persona no escribe 80 letras en 8 s.
    const since = c.lastOut ? now - c.lastOut : Infinity;
    const machineFast = since <= c0.fastMs || (since <= c0.longFastMs && String(text || '').length >= c0.longChars);
    if (machineFast) c.fast += 1; else c.fast = 0;
    if (c.fast >= c0.fastStreak) return mute(ctx, jid, c, now, 'contesta al instante cada vez que el bot le escribe (parece otro bot)');
    // 2. Repite el mismo mensaje, cada vez justo después de que el bot le escribió. (Una persona que manda "hola"
    //    3 veces porque el bot se demoró NO cuenta: no lo hace en segundos después de cada respuesta.)
    const n = norm(text);
    c.texts = c.texts.filter((x) => now - x.t <= c0.repeatWindowMs);
    if (n && since <= c0.longFastMs) c.texts.push({ t: now, n });
    if (n && c.texts.filter((x) => x.n === n).length >= c0.repeatCount) return mute(ctx, jid, c, now, `repite el mismo mensaje ${c0.repeatCount} veces`);
    // 3. Demasiados mensajes en poco tiempo.
    c.inc = recent(c.inc, now, c0.inWindowMs);
    c.inc.push(now);
    if (c.inc.length >= c0.inBurst) return mute(ctx, jid, c, now, `${c.inc.length} mensajes en ${Math.round(c0.inWindowMs / MIN)} min`);
    return { block: false };
}

/**
 * Antes de que el bot mande un mensaje. Devuelve { allow, justMuted?, justPaused?, reason? }.
 * Los avisos a la dueña/administración pasan siempre (isAdmin=true) para no quedarse sin avisar.
 */
function beforeSend(ctx, jid, now = Date.now(), { isAdmin = false } = {}) {
    const c0 = cfg();
    if (!c0.on || isAdmin) return { allow: true };
    const s = store(ctx);
    if (s.pausedUntil > now) return { allow: false, reason: 'pausa general' };
    const c = chat(ctx, jid);
    if (c.mutedUntil > now) return { allow: false, reason: c.why };
    s.global = recent(s.global, now, MIN);
    if (s.global.length >= c0.globalBurst) {
        s.pausedUntil = now + c0.globalPauseMs;
        logger.warn(`[freno-bots] PAUSA GENERAL ${Math.round(c0.globalPauseMs / MIN)} min: ${s.global.length} mensajes en 1 min`);
        return { allow: false, justPaused: true, reason: `${s.global.length} mensajes en 1 minuto entre todos los chats` };
    }
    c.out = recent(c.out, now, c0.outWindowMs);
    if (c.out.length >= c0.outBurst) {
        const r = mute(ctx, jid, c, now, `el bot ya le mandó ${c.out.length} mensajes en ${Math.round(c0.outWindowMs / MIN)} min`);
        return { allow: false, justMuted: r.justMuted, reason: r.reason };
    }
    c.out.push(now);
    s.global.push(now);
    c.lastOut = now;
    return { allow: true };
}

/** La dueña decide reactivar el chat (o pasaron las 12 h). */
function unmute(ctx, jid) {
    const c = chat(ctx, jid);
    c.mutedUntil = 0;
    c.fast = 0;
    c.texts = [];
    c.inc = [];
    c.out = [];
}

/** Texto del aviso para la dueña (una vez por chat por silencio). */
function alertText(jid, reason) {
    const num = String(jid || '').split('@')[0];
    return `⚠️ *Freno de seguridad*: dejé de contestarle a https://wa.me/${num} por 12 horas porque ${reason}. ` +
        'Así evitamos que dos bots se respondan sin parar y WhatsApp bloquee el número. Si es una persona, escríbele tú directamente.';
}

function shouldAlertOnce(ctx, key) {
    const s = store(ctx);
    if (s.alerted.has(key)) return false;
    s.alerted.add(key);
    return true;
}

module.exports = { onIncoming, beforeSend, isMuted, unmute, alertText, shouldAlertOnce, _cfg: cfg };
